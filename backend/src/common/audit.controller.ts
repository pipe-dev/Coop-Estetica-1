import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { Roles } from './decorators/roles.decorator';
import { RolesGuard } from './guards/roles.guard';
import { assertDateStr, bogotaRange } from './utils/bogota-date';

/** Consulta del registro de auditoría. No existe ninguna ruta para editarlo ni borrarlo. */
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('OWNER')
@Controller('api/admin/audit')
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('search') search?: string,
    @Query('page') pageQuery?: string,
    @Query('limit') limitQuery?: string,
  ) {
    const limit = Math.min(Math.max(Number(limitQuery) || 50, 1), 500);
    const page = Math.max(Number(pageQuery) || 1, 1);
    const term = String(search || '').trim().slice(0, 80);

    const where: Prisma.SecurityAuditLogWhereInput = {};
    if (from || to) {
      const start = from ? bogotaRange(assertDateStr(from, 'La fecha inicial')).gte : undefined;
      const end = to ? bogotaRange(assertDateStr(to, 'La fecha final')).lte : undefined;
      where.timestamp = { ...(start ? { gte: start } : {}), ...(end ? { lte: end } : {}) };
    }
    if (term) {
      where.OR = [
        { details: { contains: term, mode: 'insensitive' } },
        { userName: { contains: term, mode: 'insensitive' } },
        { action: { contains: term.replace(/\s+/g, '_'), mode: 'insensitive' } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.securityAuditLog.findMany({
        where,
        orderBy: { timestamp: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.securityAuditLog.count({ where }),
    ]);

    return { entries: rows.map(readEntry), total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
  }
}

function readEntry(row: Prisma.SecurityAuditLogGetPayload<object>) {
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(row.details) || {};
  } catch {
    data = { resumen: row.details };
  }
  const { resumen, ...details } = data;
  return {
    id: row.id,
    timestamp: row.timestamp,
    action: row.action,
    summary: typeof resumen === 'string' ? resumen : row.action,
    details,
    userName: row.userName || 'Sistema',
    userRole: row.userRole,
    ipAddress: row.ipAddress,
  };
}

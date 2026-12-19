import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TtlCache } from '../common/utils/ttl-cache';
import { sanitizePhone, sanitizeString } from '../common/utils/sanitizer';

@Injectable()
export class TeamService {
  constructor(private prisma: PrismaService) {}

  // Singleflight + stale-on-error cache in RAM (TTL: 60s)
  private readonly cache = new TtlCache(60 * 1000);

  private invalidateCache() {
    this.cache.invalidate();
  }

  async getAllPublic() {
    return this.cache.getOrSet('team:public', () =>
      this.prisma.teamMember.findMany({
        where: { active: true, deletedAt: null },
        select: {
          id: true,
          name: true,
          role: true,
          avatar: true,
          bio: true,
          experience: true,
          color: true,
        },
        orderBy: { name: 'asc' },
      }),
    );
  }

  async getAllAdmin() {
    return this.prisma.teamMember.findMany({
      where: { deletedAt: null },
      include: {
        user: { select: { id: true, email: true, active: true } },
      },
      orderBy: { name: 'asc' },
    });
  }

  async create(data: {
    name: string;
    role: string;
    phone?: string;
    avatar?: string;
    bio?: string;
    experience?: string;
    color?: string;
    commissionRate?: number;
  }) {
    const cleanName = sanitizeString(data.name, 100);
    if (!cleanName) throw new BadRequestException('El nombre de la especialista es obligatorio.');
    const rate = Math.round(data.commissionRate !== undefined && data.commissionRate !== null ? Number(data.commissionRate) : 45);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      throw new BadRequestException('El porcentaje de comisión debe estar entre 0 y 100.');
    }
    const created = await this.prisma.teamMember.create({
      data: {
        name: cleanName,
        role: sanitizeString(data.role || 'Especialista', 80),
        phone: sanitizePhone(data.phone || ''),
        avatar: data.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(cleanName)}&background=D4AF37&color=fff`,
        bio: sanitizeString(data.bio || '', 400),
        experience: sanitizeString(data.experience || '3 años', 50),
        color: data.color || '#D4AF37',
        commissionRate: rate,
        active: true,
      },
    });
    this.invalidateCache();
    return created;
  }

  async update(id: string, data: any) {
    const exists = await this.prisma.teamMember.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Especialista no encontrada.');

    const updateData: any = {};
    if (data.name !== undefined) updateData.name = sanitizeString(data.name, 100);
    if (data.role !== undefined) updateData.role = sanitizeString(data.role, 80);
    if (data.phone !== undefined) updateData.phone = sanitizePhone(data.phone);
    if (data.avatar !== undefined) updateData.avatar = data.avatar;
    if (data.bio !== undefined) updateData.bio = sanitizeString(data.bio, 400);
    if (data.experience !== undefined) updateData.experience = sanitizeString(data.experience, 50);
    if (data.color !== undefined) updateData.color = data.color;
    if (data.active !== undefined) updateData.active = Boolean(data.active);
    if (data.commissionRate !== undefined) {
      const rate = Math.round(Number(data.commissionRate));
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        throw new BadRequestException('El porcentaje de comisión debe estar entre 0 y 100.');
      }
      updateData.commissionRate = rate;
    }

    const updated = await this.prisma.teamMember.update({
      where: { id },
      data: updateData,
    });
    this.invalidateCache();
    return updated;
  }

  async delete(id: string) {
    const deleted = await this.prisma.teamMember.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    this.invalidateCache();
    return deleted;
  }
}

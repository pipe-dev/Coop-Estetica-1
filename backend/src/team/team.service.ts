import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TtlCache } from '../common/utils/ttl-cache';
import { sanitizeEmail, sanitizePhone, sanitizeString } from '../common/utils/sanitizer';
import { OperationsService } from '../common/operations.service';
import { Actor } from '../common/actor';
import { toCOP } from '../common/utils/money';
import { PinService } from '../common/pin.service';
import { assertDateStr, getTodayBogotaStr } from '../common/utils/bogota-date';
import { addDays, loadSchedule, validateWorkDays, validateWorkHours, windowFor } from '../appointments/schedule';

@Injectable()
export class TeamService {
  constructor(private readonly prisma: PrismaService, private readonly ops: OperationsService, private readonly pins: PinService) {}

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
    workDays?: number[];
    workStart?: number | null;
    workEnd?: number | null;
  }, actor?: Actor) {
    const cleanName = sanitizeString(data.name, 100);
    if (!cleanName) throw new BadRequestException('El nombre de la especialista es obligatorio.');
    const rate = Math.round(data.commissionRate !== undefined && data.commissionRate !== null ? Number(data.commissionRate) : 45);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      throw new BadRequestException('El porcentaje de comisión debe estar entre 0 y 100.');
    }
    const schedule: Record<string, unknown> = {};
    if (data.workDays !== undefined) schedule.workDays = validateWorkDays(data.workDays);
    if (data.workStart !== undefined || data.workEnd !== undefined) Object.assign(schedule, validateWorkHours(data.workStart, data.workEnd));
    const created = await this.ops.run(actor || { id: 'sistema', name: 'Sistema', role: 'SYSTEM' }, 'equipo.crear', async (tx) => {
      const member = await tx.teamMember.create({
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
          ...schedule,
        },
      });
      await this.ops.audit(tx, actor, 'ESPECIALISTA_CREADA', `Creó a ${member.name} con comisión del ${rate}%`, {
        especialistaId: member.id,
        comision: rate,
      });
      return member;
    });
    this.invalidateCache();
    return created;
  }

  /** Cambiar el porcentaje de comisión exige el PIN Maestro. Lo demás (nombre, color, activa) no. */
  async update(id: string, data: any, actor: Actor) {
    const exists = await this.prisma.teamMember.findFirst({ where: { id, deletedAt: null } });
    if (!exists) throw new NotFoundException('Especialista no encontrada.');

    const updateData: any = {};
    if (data.name !== undefined) updateData.name = sanitizeString(data.name, 100);
    if (data.role !== undefined) updateData.role = sanitizeString(data.role, 80);
    if (data.phone !== undefined) updateData.phone = sanitizePhone(data.phone);
    if (data.email !== undefined) {
      const email = String(data.email || '').trim();
      updateData.email = email ? sanitizeEmail(email) : null;
      if (email && !updateData.email) throw new BadRequestException('Ese correo no es válido.');
    }
    if (data.avatar !== undefined) updateData.avatar = data.avatar;
    if (data.bio !== undefined) updateData.bio = sanitizeString(data.bio, 400);
    if (data.experience !== undefined) updateData.experience = sanitizeString(data.experience, 50);
    if (data.color !== undefined) updateData.color = data.color;
    if (data.active !== undefined) updateData.active = Boolean(data.active);
    if (data.workDays !== undefined) updateData.workDays = validateWorkDays(data.workDays);
    if (data.workStart !== undefined || data.workEnd !== undefined) {
      Object.assign(
        updateData,
        validateWorkHours(
          data.workStart === undefined ? exists.workStart : data.workStart,
          data.workEnd === undefined ? exists.workEnd : data.workEnd,
        ),
      );
    }
    if (updateData.name !== undefined && updateData.name.length < 2) throw new BadRequestException('Escribe el nombre de la especialista.');

    let newRate: number | null = null;
    if (data.commissionRate !== undefined) {
      const rate = Math.round(Number(data.commissionRate));
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        throw new BadRequestException('El porcentaje de comisión debe estar entre 0 y 100.');
      }
      if (rate !== exists.commissionRate) {
        await this.pins.assertMaster(data.ownerPin, actor, `cambiar la comisión de ${exists.name}`);
        newRate = rate;
        updateData.commissionRate = rate;
      }
    }

    const updated = await this.ops.run(actor, `equipo.editar:${id}`, async (tx) => {
      const member = await tx.teamMember.update({ where: { id }, data: updateData });
      const changes: string[] = [];
      if (newRate !== null) {
        // Las citas aún sin cobrar toman la comisión nueva; las cobradas conservan la que tenían.
        const open = await tx.appointment.findMany({
          where: { specialistId: id, paidAt: null, isBlocked: false, status: { in: ['Reservada', 'En Atención'] }, deletedAt: null },
          select: { id: true, price: true },
        });
        for (const app of open) {
          const commission = Math.round((app.price * newRate) / 100);
          await tx.appointment.update({
            where: { id: app.id },
            data: { commissionRate: newRate, commissionAmount: commission, aestheticAmount: app.price - commission },
          });
        }
        changes.push(`comisión: ${exists.commissionRate}% → ${newRate}% (${open.length} citas por cobrar actualizadas)`);
      }
      if (updateData.name !== undefined && updateData.name !== exists.name) changes.push(`nombre: ${exists.name} → ${updateData.name}`);
      const hoursOf = (m: { workDays: number[]; workStart: number | null; workEnd: number | null }) =>
        `${m.workDays.join(',')}|${m.workStart ?? ''}|${m.workEnd ?? ''}`;
      if (hoursOf(member) !== hoursOf(exists)) changes.push('cambió sus días u horario de atención');
      if (updateData.active !== undefined && updateData.active !== exists.active) changes.push(updateData.active ? 'la activó' : 'la desactivó');
      if (changes.length > 0) {
        await this.ops.audit(tx, actor, newRate !== null ? 'COMISION_ESPECIALISTA_CAMBIADA' : 'ESPECIALISTA_EDITADA',
          `Cambió a ${exists.name}: ${changes.join('; ')}${newRate !== null ? ', autorizado con el PIN Maestro' : ''}`,
          { especialistaId: id, comisionAntes: exists.commissionRate, comisionAhora: newRate });
      }
      return member;
    });
    this.invalidateCache();
    return { ...updated, scheduleConflicts: await this.countScheduleConflicts(updated) };
  }

  /** Citas futuras que quedaron en un día u hora en que la especialista ya no atiende (hay que moverlas). */
  private async countScheduleConflicts(member: { id: string; name: string; workDays: number[]; workStart: number | null; workEnd: number | null }) {
    const cfg = await loadSchedule(this.prisma);
    const rows = await this.prisma.appointment.findMany({
      where: {
        specialistId: member.id,
        date: { gte: getTodayBogotaStr() },
        deletedAt: null,
        isBlocked: false,
        status: { in: ['Reservada', 'En Atención'] },
      },
      select: { date: true, time: true, duration: true },
    });
    return rows.filter((r) => {
      const window = windowFor(member, r.date, cfg, []);
      if (!window) return true;
      const m = /^\s*(\d{1,2}):(\d{2})\s*([AaPp][Mm])?/.exec(r.time);
      if (!m) return false;
      let h = Number(m[1]);
      if (/pm/i.test(m[3] || '') && h < 12) h += 12;
      if (/am/i.test(m[3] || '') && h === 12) h = 0;
      const start = h * 60 + Number(m[2]);
      return start < window.start || start + (r.duration || 60) > window.end;
    }).length;
  }

  // ---------------- Ausencias (vacaciones, incapacidad, permisos de varios días) ----------------
  async listTimeOff() {
    return this.prisma.timeOff.findMany({
      where: { endDate: { gte: addDays(getTodayBogotaStr(), -30) } },
      orderBy: { startDate: 'asc' },
    });
  }

  async createTimeOff(data: { specialistId?: string; startDate?: string; endDate?: string; reason?: string }, actor: Actor) {
    const startDate = assertDateStr(data?.startDate, 'La fecha de inicio');
    const endDate = assertDateStr(data?.endDate || data?.startDate, 'La fecha de regreso');
    if (endDate < startDate) throw new BadRequestException('La fecha final no puede ser antes de la inicial.');
    if (endDate < getTodayBogotaStr()) throw new BadRequestException('Esa ausencia ya pasó por completo.');
    if (endDate > addDays(startDate, 400)) throw new BadRequestException('Una ausencia no puede durar más de 400 días.');
    const reason = sanitizeString(data?.reason, 80) || 'Ausencia';
    const member = await this.prisma.teamMember.findFirst({ where: { id: String(data?.specialistId || ''), deletedAt: null } });
    if (!member) throw new NotFoundException('Especialista no encontrada.');
    const affectedAppointments = await this.prisma.appointment.count({
      where: {
        specialistId: member.id,
        date: { gte: startDate, lte: endDate },
        deletedAt: null,
        isBlocked: false,
        status: { in: ['Reservada', 'En Atención'] },
      },
    });
    const row = await this.ops.run(actor, 'equipo.ausencia', async (tx) => {
      const created = await tx.timeOff.create({ data: { specialistId: member.id, startDate, endDate, reason } });
      await this.ops.audit(tx, actor, 'AUSENCIA_CREADA', `Registró la ausencia de ${member.name} del ${startDate} al ${endDate}: ${reason}`, {
        especialistaId: member.id,
        citasAfectadas: affectedAppointments,
      });
      return created;
    });
    return { ...row, affectedAppointments };
  }

  async deleteTimeOff(id: string, actor: Actor) {
    const row = await this.prisma.timeOff.findUnique({ where: { id }, include: { specialist: { select: { name: true } } } });
    if (!row) throw new NotFoundException('Esa ausencia ya no existe.');
    return this.ops.run(actor, `equipo.quitar-ausencia:${id}`, async (tx) => {
      await tx.timeOff.delete({ where: { id } });
      await this.ops.audit(tx, actor, 'AUSENCIA_QUITADA', `Quitó la ausencia de ${row.specialist.name} (${row.startDate} al ${row.endDate})`, {
        especialistaId: row.specialistId,
      });
      return { id, removed: true };
    });
  }

  /** No se borra: se oculta. Con comisiones o citas pendientes no se permite. */
  async delete(id: string, actor: Actor) {
    const member = await this.prisma.teamMember.findFirst({ where: { id, deletedAt: null } });
    if (!member) throw new NotFoundException('Especialista no encontrada.');
    const deleted = await this.ops.run(actor, `equipo.eliminar:${id}`, async (tx) => {
      const pending = await tx.appointment.count({
        where: { specialistId: id, deletedAt: null, OR: [{ status: { in: ['Reservada', 'En Atención'] }, isBlocked: false }, { status: 'Pagada', payrollRecordId: null }] },
      });
      if (pending > 0) {
        throw new ConflictException(`${member.name} tiene ${pending} citas por atender o comisiones sin pagar. Resuélvelas primero (o solo desactívala).`);
      }
      const result = await tx.teamMember.update({ where: { id }, data: { deletedAt: new Date(), active: false } });
      await this.ops.audit(tx, actor, 'ESPECIALISTA_ELIMINADA', `Eliminó a ${member.name} del equipo`, { especialistaId: id });
      return result;
    });
    this.invalidateCache();
    return deleted;
  }
}
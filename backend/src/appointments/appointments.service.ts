import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Appointment, Prisma, TeamMember } from '@prisma/client';
import { CATEGORY, cleanPaymentMethod, requireOpenSession } from '../cash/ledger';
import { Actor, FINANCIAL_ROLES } from '../common/actor';
import { OperationsService, Tx } from '../common/operations.service';
import { PinService } from '../common/pin.service';
import { assertDateStr, clockToMinutes, getBogotaMinutesNow, getTodayBogotaStr } from '../common/utils/bogota-date';
import { parseAmount, parseCommissionRate, toCOP } from '../common/utils/money';
import { sanitizeEmail, sanitizePhone, sanitizeString } from '../common/utils/sanitizer';
import { PrismaService } from '../prisma/prisma.service';
import { AppointmentMailer } from './appointment-mailer.service';
import { addDays, assertNotOnLeave, loadSchedule, ScheduleConfig, timeOffOn, timeOffOverlapping, windowFor } from './schedule';

interface BookingInput {
  clientName?: string;
  clientPhone?: string;
  clientEmail?: string;
  serviceId?: string;
  serviceIds?: string[];
  specialistId?: string;
  date?: string;
  time?: string;
  notes?: string;
}

interface PaymentInput {
  paymentMethod?: string;
  totalPrice?: unknown;
  commissionRate?: unknown;
  commissionAmount?: unknown;
  supplyCost?: unknown;
  notes?: string;
  ownerPin?: string;
}

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ops: OperationsService,
    private readonly pins: PinService,
    private readonly mailer: AppointmentMailer,
  ) {}

  // ----------------------------------------------------
  // HORAS Y CRUCES
  // ----------------------------------------------------
  private formatMinutes(total: number): string {
    const hours = Math.floor(total / 60);
    const minutes = String(total % 60).padStart(2, '0');
    return `${hours % 12 || 12}:${minutes} ${hours >= 12 ? 'PM' : 'AM'}`;
  }

  private parseTime(value: unknown): { minutes: number; formatted: string } {
    const match = /^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i.exec(typeof value === 'string' ? value.trim() : '');
    if (!match) throw new BadRequestException('La hora no es válida. Usa la forma 2:30 PM.');
    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const half = (match[3] || '').toUpperCase();
    if (minutes > 59 || (half ? hours < 1 || hours > 12 : hours > 23)) {
      throw new BadRequestException('La hora no es válida. Usa la forma 2:30 PM.');
    }
    if (half === 'PM' && hours < 12) hours += 12;
    if (half === 'AM' && hours === 12) hours = 0;
    const total = hours * 60 + minutes;
    return { minutes: total, formatted: this.formatMinutes(total) };
  }

  private parseRange(start: unknown, end: unknown): { start: number; duration: number; formatted: string } {
    const from = this.parseTime(start);
    const to = this.parseTime(end);
    if (to.minutes <= from.minutes) {
      throw new BadRequestException('La hora de fin del bloqueo debe ser posterior a la de inicio.');
    }
    return { start: from.minutes, duration: to.minutes - from.minutes, formatted: `${from.formatted} - ${to.formatted}` };
  }

  private durationOf(app: Pick<Appointment, 'duration' | 'time'>): number {
    if (app.duration && app.duration > 0) return app.duration;
    const [start, end] = app.time.split('-');
    const minutes = end ? clockToMinutes(end) - clockToMinutes(start) : 0;
    return minutes > 0 ? minutes : 60;
  }

  private findClash<T extends Pick<Appointment, 'id' | 'duration' | 'time'>>(
    apps: T[],
    start: number,
    duration: number,
    exceptId?: string,
  ): T | undefined {
    return apps.find((app) => {
      if (app.id === exceptId) return false;
      const appStart = clockToMinutes(app.time);
      return Math.max(start, appStart) < Math.min(start + duration, appStart + this.durationOf(app));
    });
  }

  private bookedOn(db: Tx, date: string, specialistId?: string) {
    return db.appointment.findMany({
      where: { date, status: { not: 'Cancelada' }, deletedAt: null, ...(specialistId ? { specialistId } : {}) },
    });
  }

  private async assertDayOpen(tx: Tx, date: string) {
    const closed = await tx.closedDate.findUnique({ where: { date } });
    if (closed) throw new BadRequestException(`El ${date} está cerrado: ${closed.reason}.`);
  }

  private async findAppointment(db: Tx, id: string): Promise<Appointment> {
    const app = await db.appointment.findFirst({ where: { id, deletedAt: null } });
    if (!app) throw new NotFoundException('Cita no encontrada.');
    return app;
  }

  // ----------------------------------------------------
  // DISPONIBILIDAD
  // ----------------------------------------------------
  async getAvailability(date?: string, durationMinutes = 60, specialistId?: string) {
    const cfg = await loadSchedule(this.prisma);
    const today = getTodayBogotaStr();
    const day = date ? assertDateStr(date) : today;
    const none = (extra: Record<string, unknown> = {}) => ({ availableSlots: [], suggestedSpecialistId: null, slotSuggestions: {}, ...extra });
    if (day < today) return none({ pastDate: true });
    if (day > addDays(today, cfg.maxAdvanceDays)) {
      return none({ tooFar: true, reason: `Solo se puede reservar con hasta ${cfg.maxAdvanceDays} días de anticipación.` });
    }

    const closed = await this.prisma.closedDate.findUnique({ where: { date: day } });
    if (closed) return none({ closed: true, reason: closed.reason });

    const anyone = !specialistId || specialistId === 'any';
    const specialists = await this.prisma.teamMember.findMany({
      where: { active: true, deletedAt: null, ...(anyone ? {} : { id: specialistId }) },
    });
    const off = await timeOffOverlapping(this.prisma, day, day);
    const working = specialists.map((s) => ({ member: s, window: windowFor(s, day, cfg, off) })).filter((x) => x.window !== null) as Array<{
      member: TeamMember;
      window: { start: number; end: number };
    }>;
    if (working.length === 0) {
      const leave = !anyone ? timeOffOn(off, String(specialistId), day) : undefined;
      return none({ off: true, reason: leave ? leave.reason : anyone ? 'Ese día no hay especialistas atendiendo.' : 'La especialista no atiende ese día.' });
    }

    const booked = await this.bookedOn(this.prisma, day);
    const duration = Math.max(15, Number(durationMinutes) || 60);
    const firstMinute = day === today ? getBogotaMinutesNow() + 1 + cfg.minNoticeMinutes : 0;

    // Cuadrícula del negocio, más los rangos "pegados" al borde de la jornada, al fin de otra cita o justo
    // antes de la siguiente: así no quedan minutos sueltos que nadie puede reservar.
    const starts = new Set<number>();
    for (let s = cfg.openMinute; s + duration <= cfg.closeMinute; s += cfg.slotStep) starts.add(s);
    for (const { member, window } of working) {
      starts.add(window.start);
      starts.add(window.end - duration);
      for (const app of booked) {
        if (app.specialistId !== member.id) continue;
        const appStart = clockToMinutes(app.time);
        starts.add(appStart + this.durationOf(app));
        starts.add(appStart - duration);
      }
    }

    const availableSlots: string[] = [];
    const slotSuggestions: Record<string, string> = {};
    for (const start of [...starts].sort((a, b) => a - b)) {
      if (start < firstMinute || start < cfg.openMinute || start + duration > cfg.closeMinute) continue;
      const free = this.leastBusy(
        working.filter((w) => start >= w.window.start && start + duration <= w.window.end).map((w) => w.member),
        booked,
        start,
        duration,
      );
      if (!free) continue;
      const label = this.formatMinutes(start);
      availableSlots.push(label);
      slotSuggestions[label] = free.id;
    }
    return { availableSlots, suggestedSpecialistId: slotSuggestions[availableSlots[0]] || null, slotSuggestions };
  }

  /** La especialista libre en ese rato con menos citas en el día. */
  private leastBusy<T extends { id: string }>(specialists: T[], booked: Appointment[], start: number, duration: number): T | undefined {
    const countOf = (id: string) => booked.filter((app) => app.specialistId === id).length;
    return specialists
      .filter((s) => !this.findClash(booked.filter((app) => app.specialistId === s.id), start, duration))
      .sort((a, b) => countOf(a.id) - countOf(b.id))[0];
  }
  // ----------------------------------------------------
  // RESERVAS
  // ----------------------------------------------------
  /** Reserva desde la página pública. La respuesta no incluye comisiones ni costos internos. */
  async bookPublic(data: BookingInput, actor: Actor) {
    const app = await this.book(data, actor, true);
    return {
      id: app.id,
      clientName: app.clientName,
      clientPhone: app.clientPhone,
      serviceId: app.serviceId,
      serviceIds: app.serviceIds,
      serviceName: app.serviceName,
      specialistId: app.specialistId,
      specialistName: app.specialistName,
      date: app.date,
      time: app.time,
      duration: app.duration,
      price: app.price,
      status: app.status,
    };
  }

  /** Reserva hecha por el personal: permite turnos del mismo día que ya empezaron. */
  async bookByStaff(data: BookingInput, actor: Actor) {
    return this.book(data, actor, false);
  }

  private async book(data: BookingInput, actor: Actor, isPublic: boolean): Promise<Appointment> {
    const clientName = sanitizeString(data.clientName, 100);
    const clientPhone = sanitizePhone(data.clientPhone);
    const clientEmail = data.clientEmail ? sanitizeEmail(data.clientEmail) : null;
    const notes = sanitizeString(data.notes, 500);
    if (clientName.length < 2) throw new BadRequestException('Escribe el nombre de la clienta.');
    if (clientPhone.length < 7) throw new BadRequestException('Escribe un número de teléfono válido.');

    const date = assertDateStr(data.date, 'La fecha de la cita');
    const time = this.parseTime(data.time);
    const serviceIds = [...new Set((data.serviceIds?.length ? data.serviceIds : [data.serviceId]).map((id) => String(id || '').trim()))].filter(Boolean);
    if (serviceIds.length === 0) throw new BadRequestException('Debes seleccionar al menos un servicio.');

    const cfg = await loadSchedule(this.prisma);
    if (isPublic) {
      const today = getTodayBogotaStr();
      if (date < today) throw new BadRequestException('No es posible agendar citas en fechas pasadas.');
      if (date > addDays(today, cfg.maxAdvanceDays)) {
        throw new BadRequestException(`Solo se puede reservar con hasta ${cfg.maxAdvanceDays} días de anticipación.`);
      }
      if (date === today && time.minutes <= getBogotaMinutesNow() + cfg.minNoticeMinutes) {
        throw new BadRequestException(
          cfg.minNoticeMinutes > 0
            ? 'Esa hora ya no se puede reservar: se necesita más anticipación. Selecciona un horario más adelante.'
            : 'Esa hora ya pasó en el día de hoy. Selecciona un horario próximo.',
        );
      }
    }

    let created: Appointment | null = null;
    let specialistEmail: string | null = null;
    const appointment = await this.ops.run(actor, 'citas.agendar', async (tx) => {
      await this.assertDayOpen(tx, date);

      const found = await tx.service.findMany({
        where: { id: { in: serviceIds }, active: true, deletedAt: null, category: { active: true, deletedAt: null } },
      });
      const services = serviceIds.map((id) => found.find((s) => s.id === id)).filter((s) => s !== undefined);
      if (services.length !== serviceIds.length) {
        throw new BadRequestException('Uno de los servicios seleccionados ya no está disponible.');
      }
      const price = services.reduce((total, s) => total + s.price, 0);
      const supplyCost = services.reduce((total, s) => total + (s.supplyCost || 0), 0);
      const duration = services.reduce((total, s) => total + (s.duration || 45), 0);
      if (isPublic && (time.minutes < cfg.openMinute || time.minutes + duration > cfg.closeMinute)) {
        throw new BadRequestException(
          `El horario seleccionado está fuera de la jornada (${this.formatMinutes(cfg.openMinute)} - ${this.formatMinutes(cfg.closeMinute)}).`,
        );
      }

      const specialist = await this.chooseSpecialist(tx, data.specialistId, date, time.minutes, duration, isPublic, cfg);
      const commissionAmount = Math.round((price * specialist.commissionRate) / 100);
      const client = await this.registerClient(tx, { name: clientName, phone: clientPhone, email: clientEmail, notes });

      created = await tx.appointment.create({
        data: {
          clientName,
          clientPhone,
          clientEmail,
          clientId: client.id,
          serviceId: services[0].id,
          serviceIds,
          serviceName: services.map((s) => s.name).join(' + '),
          specialistId: specialist.id,
          specialistName: specialist.name,
          date,
          time: time.formatted,
          duration,
          price,
          supplyCost,
          commissionRate: specialist.commissionRate,
          commissionAmount,
          aestheticAmount: price - commissionAmount,
          status: 'Reservada',
        },
      });
      specialistEmail = specialist.email;
      await this.ops.audit(
        tx,
        actor,
        'CITA_AGENDADA',
        `Agendó a ${clientName} para ${created.serviceName} (${toCOP(price)}) con ${specialist.name} el ${date} a las ${time.formatted}`,
        { citaId: created.id, precio: price, comision: commissionAmount },
      );
      return created;
    });

    // Si la petición llegó repetida, la respuesta es la guardada y los correos ya salieron.
    if (appointment === created) this.mailer.notifyBooking({ ...appointment, specialistEmail });
    return appointment;
  }

  /**
   * Elige a la especialista. Las ausencias se respetan siempre; el horario y los días de la especialista
   * solo se exigen en la página pública (el personal puede agendar un turno extra, nunca un cruce).
   */
  private async chooseSpecialist(
    tx: Tx,
    requestedId: unknown,
    date: string,
    start: number,
    duration: number,
    isPublic: boolean,
    cfg: ScheduleConfig,
  ): Promise<TeamMember> {
    const id = String(requestedId || 'any');
    const booked = await this.bookedOn(tx, date);
    const off = await timeOffOverlapping(tx, date, date);
    const works = (m: TeamMember) => {
      if (timeOffOn(off, m.id, date)) return false;
      if (!isPublic) return true;
      const window = windowFor(m, date, cfg, off);
      return window !== null && start >= window.start && start + duration <= window.end;
    };

    if (id === 'any') {
      const team = await tx.teamMember.findMany({ where: { active: true, deletedAt: null } });
      const free = this.leastBusy(team.filter(works), booked, start, duration);
      if (!free) throw new BadRequestException('Ninguna especialista tiene ese espacio libre. Elige otra hora.');
      return free;
    }

    const specialist = await tx.teamMember.findFirst({ where: { id, active: true, deletedAt: null } });
    if (!specialist) throw new BadRequestException('La especialista seleccionada no se encuentra disponible.');
    const leave = timeOffOn(off, id, date);
    if (leave) throw new BadRequestException(`${specialist.name} no atiende el ${date}: ${leave.reason}.`);
    if (!works(specialist)) throw new BadRequestException(`${specialist.name} no atiende a esa hora ese día. Elige otro horario.`);
    if (this.findClash(booked.filter((app) => app.specialistId === id), start, duration)) {
      throw new BadRequestException(`${specialist.name} no tiene ese espacio libre. Elige otra hora.`);
    }
    return specialist;
  }

  /**
   * Busca a la clienta por su teléfono o la crea. Una reserva nunca reemplaza el nombre ni el correo
   * que ya estaban guardados: cualquiera podría escribir el teléfono de otra persona en la página.
   */
  private async registerClient(tx: Tx, data: { name: string; phone: string; email: string | null; notes: string }) {
    const existing = await tx.client.findUnique({ where: { phone: data.phone } });
    if (!existing) return tx.client.create({ data });
    const note = data.notes ? `${getTodayBogotaStr()}: ${data.notes}` : '';
    return tx.client.update({
      where: { id: existing.id },
      data: {
        deletedAt: null,
        email: existing.email || data.email,
        ...(note ? { notes: [existing.notes, note].filter(Boolean).join('\n').slice(-2000) } : {}),
      },
    });
  }

  // ----------------------------------------------------
  // AGENDA
  // ----------------------------------------------------
  /** Las últimas 500 citas o todas las de un día. Cada especialista ve solo las suyas, sin precios. */
  async getAgenda(actor: Actor, date?: string) {
    const isSpecialist = actor.role === 'SPECIALIST';
    if (isSpecialist && !actor.teamMemberId) return { role: actor.role, appointments: [] };

    const rows = await this.prisma.appointment.findMany({
      where: {
        deletedAt: null,
        ...(date ? { date: assertDateStr(date) } : {}),
        ...(isSpecialist ? { specialistId: actor.teamMemberId as string } : {}),
      },
      include: {
        service: {
          select: {
            id: true,
            name: true,
            duration: true,
            price: true,
            supplyCost: true,
            categoryId: true,
            category: { select: { id: true, name: true } },
          },
        },
        specialist: { select: { id: true, name: true, role: true, color: true } },
      },
      orderBy: { date: 'desc' },
      take: date ? undefined : 500,
    });
    rows.sort((a, b) => a.date.localeCompare(b.date) || clockToMinutes(a.time) - clockToMinutes(b.time));
    if (!isSpecialist) return { role: actor.role, appointments: rows };

    return {
      role: actor.role,
      specialistId: actor.teamMemberId,
      appointments: rows.map((app) => ({
        id: app.id,
        clientName: app.clientName,
        clientPhone: app.clientPhone,
        serviceId: app.serviceId,
        serviceName: app.serviceName,
        specialistId: app.specialistId,
        specialistName: app.specialistName,
        date: app.date,
        time: app.time,
        duration: app.duration,
        isBlocked: app.isBlocked,
        status: app.status,
        paidAt: app.paidAt,
        commissionRate: app.commissionRate,
        commissionAmount: app.commissionAmount,
      })),
    };
  }

  /** Solo pasa entre "Reservada" y "En Atención". Cobrar, anular y bloquear tienen su propia operación. */
  async updateStatus(id: string, status: string, actor: Actor) {
    if (status !== 'Reservada' && status !== 'En Atención') {
      throw new BadRequestException('Para cobrar o anular una cita usa su botón en la Agenda.');
    }
    const isSpecialist = actor.role === 'SPECIALIST';

    return this.ops.run(actor, `citas.estado:${id}:${status}`, async (tx) => {
      const app = await this.findAppointment(tx, id);
      if (isSpecialist && app.specialistId !== actor.teamMemberId) {
        throw new ForbiddenException('Esta cita es de otra especialista.');
      }
      if (isSpecialist && status !== 'En Atención') {
        throw new ForbiddenException('Las especialistas solo pueden iniciar la atención de sus citas.');
      }
      if (app.status === status) return app;
      if (app.paidAt) {
        throw new BadRequestException('Una cita que ya se cobró no cambia de estado. Agenda una nueva.');
      }
      if (app.status === 'Bloqueado') throw new BadRequestException('Este horario está bloqueado.');

      if (app.status === 'Cancelada') {
        if (status !== 'Reservada') throw new BadRequestException('Primero reactiva la cita.');
        await this.assertDayOpen(tx, app.date);
        const specialist = await tx.teamMember.findFirst({ where: { id: app.specialistId, active: true, deletedAt: null } });
        if (!specialist) throw new BadRequestException(`${app.specialistName} ya no está activa. Agenda una cita nueva.`);
        await assertNotOnLeave(tx, specialist, app.date);
        const clash = this.findClash(await this.bookedOn(tx, app.date, app.specialistId), clockToMinutes(app.time), this.durationOf(app), id);
        if (clash) throw new BadRequestException(`Ese espacio ya está ocupado a las ${clash.time}. Agenda una cita nueva.`);
      }

      const updated = await tx.appointment.update({
        where: { id },
        data: { status, cancelReason: null, cancelDetails: null, canceledBy: null, canceledAt: null },
      });
      if (app.status === 'Cancelada') {
        await this.ops.audit(tx, actor, 'CITA_REACTIVADA', `Reactivó la cita de ${app.clientName} del ${app.date} a las ${app.time}`, {
          citaId: id,
          motivoDeLaAnulacion: app.cancelReason,
        });
      }
      return updated;
    });
  }

  // ----------------------------------------------------
  // COBRO
  // ----------------------------------------------------
  /** Comisión pedida al cobrar si es distinta de la acordada en la cita, o null si no cambia. */
  private requestedCommission(app: Appointment, data: PaymentInput): number | null {
    const given = (value: unknown) => value !== undefined && value !== null && value !== '';
    let amount: number;
    if (given(data.commissionAmount)) {
      amount = parseAmount(data.commissionAmount, 'La comisión', { allowZero: true });
    } else if (given(data.commissionRate)) {
      amount = Math.round((app.price * parseCommissionRate(data.commissionRate)) / 100);
    } else {
      return null;
    }
    if (amount > app.price) throw new BadRequestException('La comisión no puede superar el valor cobrado.');
    return amount === app.commissionAmount ? null : amount;
  }

  async payAppointment(id: string, data: PaymentInput, actor: Actor) {
    if (!FINANCIAL_ROLES.includes(actor.role)) {
      throw new ForbiddenException('No tienes autorización para cobrar citas.');
    }
    const paymentMethod = cleanPaymentMethod(data.paymentMethod);
    const notes = sanitizeString(data.notes, 100);

    // El PIN se valida antes de la transacción: es lento a propósito y sus fallos deben quedar registrados.
    const preview = await this.findAppointment(this.prisma, id);
    const newCommission = preview.paidAt ? null : this.requestedCommission(preview, data);
    if (newCommission !== null) {
      await this.pins.assertMaster(data.ownerPin, actor, `cambiar la comisión de ${preview.specialistName}`);
    }

    return this.ops.run(actor, `citas.cobrar:${id}`, async (tx) => {
      const app = await this.findAppointment(tx, id);
      if (app.status === 'Pagada') throw new BadRequestException('Esta cita ya está pagada. No se puede cobrar dos veces.');
      if (app.paidAt || app.status === 'Cancelada') {
        throw new BadRequestException('Esta cita está anulada. Agenda una nueva para cobrarla.');
      }
      if (app.isBlocked || app.status === 'Bloqueado') throw new BadRequestException('Un horario bloqueado no se cobra.');

      // El precio y la comisión salen de la cita guardada. Si cambiaron mientras se cobraba, se revisa de nuevo.
      const shownPrice = data.totalPrice === undefined || data.totalPrice === null ? app.price : Number(data.totalPrice);
      if (shownPrice !== app.price || app.price !== preview.price || app.commissionAmount !== preview.commissionAmount) {
        throw new ConflictException(`La cita cambió mientras la cobrabas: ahora vale ${toCOP(app.price)}. Ábrela de nuevo y confirma.`);
      }
      const session = await requireOpenSession(tx, 'cobrar');

      const commissionAmount = newCommission ?? app.commissionAmount;
      const commissionRate =
        newCommission === null ? app.commissionRate : app.price > 0 ? Math.round((newCommission / app.price) * 100) : 0;
      const supplyCost =
        data.supplyCost === undefined || data.supplyCost === null || data.supplyCost === ''
          ? app.supplyCost || 0
          : parseAmount(data.supplyCost, 'El costo de insumos', { allowZero: true });
      const now = new Date();

      const updated = await tx.appointment.update({
        where: { id },
        data: {
          status: 'Pagada',
          paidAt: now,
          paymentMethod,
          commissionRate,
          commissionAmount,
          supplyCost,
          aestheticAmount: app.price - commissionAmount,
        },
      });
      const transaction = await tx.transaction.create({
        data: {
          sessionId: session.id,
          appointmentId: id,
          type: 'Ingreso',
          category: CATEGORY.service,
          amount: app.price,
          paymentMethod,
          description: sanitizeString(`Cobro: ${app.serviceName} - ${app.clientName}${notes ? ` (${notes})` : ''}`, 250),
          specialistId: app.specialistId,
          specialistName: app.specialistName,
          createdBy: actor.name,
          date: now,
        },
      });

      if (newCommission !== null) {
        await this.ops.audit(
          tx,
          actor,
          'COMISION_CAMBIADA',
          `Cambió la comisión de ${app.specialistName} en la cita de ${app.clientName}: de ${toCOP(app.commissionAmount)} a ${toCOP(newCommission)}, autorizada con el PIN Maestro`,
          { citaId: id, antes: app.commissionAmount, ahora: newCommission },
        );
      }
      await this.ops.audit(
        tx,
        actor,
        'CITA_COBRADA',
        `Cobró ${toCOP(app.price)} en ${paymentMethod}: ${app.serviceName} de ${app.clientName} con ${app.specialistName} (comisión ${toCOP(commissionAmount)})`,
        { citaId: id, movimientoId: transaction.id, precio: app.price, comision: commissionAmount, insumos: supplyCost },
      );
      return { ...updated, appointment: updated, transaction };
    });
  }

  // ----------------------------------------------------
  // ANULACIÓN
  // ----------------------------------------------------
  /**
   * Anula una cita. Si ya se cobró exige el PIN Maestro y registra un contra-asiento con fecha de hoy:
   * el cobro original se conserva y el día en que se hizo no cambia.
   */
  async cancelAppointment(id: string, data: { reason?: string; details?: string; ownerPin?: string }, actor: Actor) {
    const reason = sanitizeString(data.reason, 120);
    const details = sanitizeString(data.details, 300);
    if (!reason) throw new BadRequestException('Escribe por qué se anula la cita.');

    const preview = await this.findAppointment(this.prisma, id);
    if (preview.status === 'Pagada') {
      await this.pins.assertMaster(data.ownerPin, actor, `anular la cita pagada de ${preview.clientName}`);
    }

    return this.ops.run(actor, `citas.anular:${id}`, async (tx) => {
      const app = await this.findAppointment(tx, id);
      if (app.status === 'Cancelada') throw new BadRequestException('Esta cita ya está anulada.');
      if (app.isBlocked || app.status === 'Bloqueado') {
        throw new BadRequestException('Un horario bloqueado no se anula: desbloquéalo.');
      }
      if (app.status !== preview.status) {
        throw new ConflictException('La cita cambió mientras la anulabas. Ábrela de nuevo y confirma.');
      }

      const now = new Date();
      let reversalId: string | null = null;
      if (app.status === 'Pagada') {
        const charge = await tx.transaction.findUnique({ where: { appointmentId: id } });
        if (!charge) throw new ConflictException('No se encontró el cobro de esta cita. No se anuló nada.');
        const session = await requireOpenSession(tx, 'anular una cita pagada');
        const reversal = await tx.transaction.create({
          data: {
            sessionId: session.id,
            reversalOfId: charge.id,
            type: 'Egreso',
            category: CATEGORY.serviceVoid,
            amount: charge.amount,
            paymentMethod: charge.paymentMethod,
            description: sanitizeString(`ANULACIÓN: ${app.serviceName} - ${app.clientName}. Motivo: ${reason}`, 250),
            specialistId: app.specialistId,
            specialistName: app.specialistName,
            createdBy: actor.name,
            date: now,
          },
        });
        reversalId = reversal.id;
      }

      const updated = await tx.appointment.update({
        where: { id },
        data: { status: 'Cancelada', cancelReason: reason, cancelDetails: details, canceledBy: actor.name, canceledAt: now },
      });
      const why = `${reason}${details ? ` (${details})` : ''}`;
      if (reversalId) {
        await this.ops.audit(
          tx,
          actor,
          'CITA_COBRADA_ANULADA',
          `Anuló con el PIN Maestro el cobro de ${toCOP(app.price)} de ${app.clientName} (${app.serviceName} con ${app.specialistName}): ${why}` +
            (app.payrollRecordId ? `. La comisión de ${toCOP(app.commissionAmount)} ya se había pagado y se descontará de la próxima nómina` : ''),
          { citaId: id, contraAsientoId: reversalId, precio: app.price, comision: app.commissionAmount, medio: app.paymentMethod },
        );
      } else {
        await this.ops.audit(
          tx,
          actor,
          'CITA_ANULADA',
          `Anuló la cita sin cobrar de ${app.clientName} (${app.serviceName}, ${toCOP(app.price)}, con ${app.specialistName} el ${app.date} a las ${app.time}): ${why}`,
          { citaId: id, precio: app.price },
        );
      }
      return updated;
    });
  }

  // ----------------------------------------------------
  // BLOQUEOS DE HORARIO
  // ----------------------------------------------------
  async blockSlot(
    data: { specialistId?: string; date?: string; startTime?: string; endTime?: string; reason?: string; notes?: string },
    actor: Actor,
  ) {
    const date = assertDateStr(data.date, 'La fecha del bloqueo');
    const range = this.parseRange(data.startTime, data.endTime);
    const reason = sanitizeString(data.reason, 80) || 'Permiso / Almuerzo';
    const notes = sanitizeString(data.notes, 300) || 'Bloqueo de Horario';

    return this.ops.run(actor, 'citas.bloquear', async (tx) => {
      await this.assertDayOpen(tx, date);
      const specialist = await tx.teamMember.findFirst({ where: { id: String(data.specialistId || ''), deletedAt: null } });
      if (!specialist) throw new NotFoundException('Especialista no encontrada.');
      await assertNotOnLeave(tx, specialist, date);
      const clash = this.findClash(await this.bookedOn(tx, date, specialist.id), range.start, range.duration);
      if (clash) throw new BadRequestException(`${specialist.name} ya tiene una cita o bloqueo a las ${clash.time}.`);

      const created = await tx.appointment.create({
        data: {
          clientName: `🚫 Espacio Bloqueado (${reason})`,
          clientPhone: 'N/A',
          serviceName: `[${reason}] ${notes}`,
          specialistId: specialist.id,
          specialistName: specialist.name,
          date,
          time: range.formatted,
          duration: range.duration,
          isBlocked: true,
          price: 0,
          commissionAmount: 0,
          supplyCost: 0,
          aestheticAmount: 0,
          status: 'Bloqueado',
        },
      });
      await this.ops.audit(tx, actor, 'HORARIO_BLOQUEADO', `Bloqueó a ${specialist.name} el ${date} de ${range.formatted}: ${reason}`, {
        citaId: created.id,
      });
      return created;
    });
  }

  /** Solo se quitan bloqueos. Una cita se anula con su motivo, para que quede el registro. */
  async removeBlock(id: string, actor: Actor) {
    return this.ops.run(actor, `citas.desbloquear:${id}`, async (tx) => {
      const app = await this.findAppointment(tx, id);
      if (!app.isBlocked && app.status !== 'Bloqueado') {
        throw new BadRequestException('Las citas no se eliminan: anúlala indicando el motivo.');
      }
      const removed = await tx.appointment.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.ops.audit(tx, actor, 'HORARIO_DESBLOQUEADO', `Desbloqueó a ${app.specialistName} el ${app.date} de ${app.time}`, {
        citaId: id,
      });
      return removed;
    });
  }

  // ----------------------------------------------------
  // EDICIÓN
  // ----------------------------------------------------
  /**
   * Edita una cita sin cobrar. El precio nunca llega de la pantalla: sale del catálogo si cambia el
   * servicio, y la comisión se recalcula. De una cita cobrada solo se corrigen los datos de contacto.
   */
  async updateAppointment(id: string, data: any, actor: Actor) {
    return this.ops.run(actor, `citas.editar:${id}`, async (tx) => {
      const app = await this.findAppointment(tx, id);
      const changed = (field: string, current: unknown) => data[field] !== undefined && data[field] !== current;
      const update: Prisma.AppointmentUncheckedUpdateInput = {};
      const changes: string[] = [];

      if (changed('clientName', app.clientName)) {
        const name = sanitizeString(data.clientName, 120);
        if (name.length < 2) throw new BadRequestException('Escribe el nombre de la clienta.');
        update.clientName = name;
        changes.push(`nombre: ${app.clientName} → ${name}`);
      }
      if (!app.isBlocked && changed('clientPhone', app.clientPhone)) {
        const phone = sanitizePhone(data.clientPhone);
        if (phone.length < 7) throw new BadRequestException('Escribe un número de teléfono válido.');
        update.clientPhone = phone;
        if (phone !== app.clientPhone) changes.push(`teléfono: ${app.clientPhone} → ${phone}`);
      }
      if (app.isBlocked && changed('serviceName', app.serviceName)) {
        update.serviceName = sanitizeString(data.serviceName, 180);
      }

      // Agenda, servicio y especialista
      const date = changed('date', app.date) ? assertDateStr(data.date, 'La fecha de la cita') : app.date;
      const start = changed('time', app.time) ? this.parseEditedTime(app, data.time) : null;
      const serviceChanged = !app.isBlocked && Boolean(data.serviceId) && data.serviceId !== app.serviceId;
      const specialistChanged = Boolean(data.specialistId) && data.specialistId !== app.specialistId;
      const timeChanged = start !== null && start.formatted !== app.time;
      if (date !== app.date || timeChanged || serviceChanged || specialistChanged) {
        if (app.paidAt) {
          throw new BadRequestException('De una cita cobrada solo se pueden corregir el nombre y el teléfono. Si hubo un error, anúlala.');
        }
        if (app.status === 'Cancelada') throw new BadRequestException('Reactiva la cita antes de cambiarla.');
      }

      let duration = start?.duration ?? this.durationOf(app);
      let price = app.price;
      let commissionRate = app.commissionRate ?? 0;
      let specialistId = app.specialistId;

      if (date !== app.date) {
        await this.assertDayOpen(tx, date);
        update.date = date;
        changes.push(`fecha: ${app.date} → ${date}`);
      }
      if (timeChanged) {
        update.time = start.formatted;
        update.duration = duration;
        changes.push(`hora: ${app.time} → ${start.formatted}`);
      }
      if (serviceChanged) {
        const service = await tx.service.findFirst({ where: { id: String(data.serviceId), active: true, deletedAt: null } });
        if (!service) throw new BadRequestException('El servicio seleccionado no existe o está inactivo.');
        price = service.price;
        duration = service.duration || 60;
        Object.assign(update, {
          serviceId: service.id,
          serviceIds: [service.id],
          serviceName: service.name,
          duration,
          price,
          supplyCost: service.supplyCost || 0,
        });
        changes.push(`servicio: ${app.serviceName} (${toCOP(app.price)}) → ${service.name} (${toCOP(price)})`);
      }
      if (specialistChanged) {
        const specialist = await tx.teamMember.findFirst({ where: { id: String(data.specialistId), active: true, deletedAt: null } });
        if (!specialist) throw new BadRequestException('La especialista seleccionada no existe o está inactiva.');
        specialistId = specialist.id;
        commissionRate = specialist.commissionRate;
        update.specialistId = specialist.id;
        update.specialistName = specialist.name;
        changes.push(`especialista: ${app.specialistName} → ${specialist.name}`);
      }
      if (!app.isBlocked && (serviceChanged || specialistChanged)) {
        const commissionAmount = Math.round((price * commissionRate) / 100);
        Object.assign(update, { commissionRate, commissionAmount, aestheticAmount: price - commissionAmount });
      }

      if (update.date || update.time || serviceChanged || specialistChanged) {
        const startMinute = start?.minutes ?? clockToMinutes(app.time);
        await assertNotOnLeave(tx, { id: specialistId, name: String(update.specialistName ?? app.specialistName) }, date);
        const clash = this.findClash(await this.bookedOn(tx, date, specialistId), startMinute, duration, id);
        if (clash) throw new BadRequestException(`Ya hay una cita o bloqueo a las ${clash.time} en esa fecha.`);
      }

      if (Object.keys(update).length === 0) return app;
      const updated = await tx.appointment.update({ where: { id }, data: update });
      if (changes.length > 0) {
        await this.ops.audit(
          tx,
          actor,
          app.isBlocked ? 'BLOQUEO_EDITADO' : 'CITA_EDITADA',
          `Cambió ${app.isBlocked ? `el bloqueo de ${app.specialistName}` : `la cita de ${app.clientName}`} del ${app.date}: ${changes.join('; ')}`,
          { citaId: id, precioAntes: app.price, precioAhora: price },
        );
      }
      return updated;
    });
  }

  private parseEditedTime(app: Appointment, value: unknown): { minutes: number; duration: number; formatted: string } {
    if (app.isBlocked && typeof value === 'string' && value.includes('-')) {
      const [from, to] = value.split('-');
      const range = this.parseRange(from, to);
      return { minutes: range.start, duration: range.duration, formatted: range.formatted };
    }
    const time = this.parseTime(value);
    return { minutes: time.minutes, duration: this.durationOf(app), formatted: time.formatted };
  }
}

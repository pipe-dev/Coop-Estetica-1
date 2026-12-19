import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import * as nodemailer from 'nodemailer';
import * as bcrypt from 'bcryptjs';
import { sanitizeString, sanitizePhone, sanitizeEmail, escapeHtml } from '../common/utils/sanitizer';
import { getTodayBogotaStr, getBogotaMinutesNow, parseBogotaDateToDate } from '../common/utils/bogota-date';

@Injectable()
export class AppointmentsService {
  private transporter: nodemailer.Transporter | null = null;

  constructor(private prisma: PrismaService) {
    this.initMailTransporter();
  }

  private runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const p = this.prisma as any;
    if (typeof p.$transaction === 'function') {
      return p.$transaction(fn, { isolationLevel: 'Serializable' });
    }
    return fn(p);
  }

  private assertValidDateStr(dateStr: unknown): string {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
      throw new BadRequestException('Formato de fecha inválido. Debe ser YYYY-MM-DD.');
    }
    const clean = dateStr.trim();
    const [y, m, d] = clean.split('-').map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
      throw new BadRequestException('La fecha proporcionada no existe en el calendario.');
    }
    return clean;
  }

  private parseTimeStrict(tStr: unknown): { minutes: number; formatted: string } {
    if (typeof tStr !== 'string') {
      throw new BadRequestException('Formato de hora inválido.');
    }
    const clean = tStr.trim();
    const match = clean.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
    if (!match) {
      throw new BadRequestException('Formato de hora inválido. Usa HH:MM AM/PM.');
    }
    let h = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    const ampm = (match[3] || '').toUpperCase();
    if (m < 0 || m > 59) {
      throw new BadRequestException('Minutos inválidos en la hora.');
    }
    if (ampm) {
      if (h < 1 || h > 12) throw new BadRequestException('Hora 12h inválida.');
      if (ampm === 'PM' && h < 12) h += 12;
      if (ampm === 'AM' && h === 12) h = 0;
    } else {
      if (h < 0 || h > 23) throw new BadRequestException('Hora 24h inválida.');
    }
    const minutes = h * 60 + m;
    return { minutes, formatted: this.formatMinutesTo12h(minutes) };
  }

  private initMailTransporter() {
    const user = process.env.GMAIL_USER || process.env.MAIL_USER;
    const pass = process.env.GMAIL_APP_PASS || process.env.MAIL_PASS;

    if (user && pass) {
      this.transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: { user, pass },
      });
    }
  }

  // ----------------------------------------------------
  // HELPERS DE TIEMPO
  // ----------------------------------------------------
  private parseTimeToMinutes(tStr: string): number {
    const match = tStr.match(/(\d+):(\d+)\s*(AM|PM)?/i);
    if (!match) return 540;
    let h = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    const ampm = (match[3] || '').toUpperCase();
    if (ampm === 'PM' && h < 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    return h * 60 + m;
  }

  private formatMinutesTo12h(totalMins: number): string {
    let h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    const ampm = h >= 12 ? 'PM' : 'AM';
    if (h > 12) h -= 12;
    if (h === 0) h = 12;
    return `${h}:${m.toString().padStart(2, '0')} ${ampm}`;
  }

  private getExistingAppointmentDuration(app: any): number {
    if (app?.duration && Number(app.duration) > 0) {
      return Number(app.duration);
    }
    if (app?.time && typeof app.time === 'string' && app.time.includes('-')) {
      const [startStr, endStr] = app.time.split('-').map((s: string) => s.trim());
      if (startStr && endStr) {
        const startMins = this.parseTimeToMinutes(startStr);
        const endMins = this.parseTimeToMinutes(endStr);
        if (endMins > startMins) return endMins - startMins;
      }
    }
    return 60;
  }

  // ----------------------------------------------------
  // DISPONIBILIDAD EN BLOQUE CONTINUO & AUTO-ASIGNACIÓN
  // ----------------------------------------------------
  async getAvailability(
    date: string,
    durationMinutes = 60,
    specialistId?: string,
    options: { rejectPast?: boolean } = {},
  ) {
    const cleanDate = date ? this.assertValidDateStr(date) : getTodayBogotaStr();
    const todayStr = getTodayBogotaStr();
    const rejectPast = Boolean(options?.rejectPast);

    if (rejectPast && cleanDate < todayStr) {
      return { availableSlots: [], suggestedSpecialistId: null, pastDate: true };
    }

    // Verificar si el día está cerrado (festivo, vacaciones o cierre administrativo)
    if (cleanDate && typeof (this.prisma as any).closedDate?.findUnique === 'function') {
      const closedDay = await this.prisma.closedDate.findUnique({ where: { date: cleanDate } });
      if (closedDay) {
        return { availableSlots: [], suggestedSpecialistId: null, closed: true, reason: closedDay.reason };
      }
    }

    const allSpecialists = await this.prisma.teamMember.findMany({
      where: { active: true },
    });

    const isAny = !specialistId || specialistId === 'any';
    const targetSpecialists = isAny ? allSpecialists : allSpecialists.filter(s => s.id === specialistId);

    if (targetSpecialists.length === 0) {
      return { availableSlots: [], suggestedSpecialistId: null };
    }

    const existingAppointments = await this.prisma.appointment.findMany({
      where: {
        date: cleanDate,
        status: { notIn: ['Cancelada'] },
        specialistId: { in: targetSpecialists.map(s => s.id) },
        deletedAt: null,
      },
    });

    const counts: Record<string, number> = {};
    targetSpecialists.forEach(s => { counts[s.id] = 0; });
    existingAppointments.forEach(a => {
      if (counts[a.specialistId] !== undefined) counts[a.specialistId]++;
    });

    // Horario laboral: 8:00 AM (480 min) a 7:00 PM (1140 min)
    const openTimeMin = 8 * 60;
    const closeTimeMin = 19 * 60;
    const intervalStep = 30; // cada 30 min
    const safeDuration = Math.max(15, Number(durationMinutes) || 60);
    const minAllowedToday = rejectPast && cleanDate === todayStr ? getBogotaMinutesNow() : -1;

    const validSlotsSet = new Set<string>();
    const slotSuggestions: Record<string, string> = {};

    for (let current = openTimeMin; current + safeDuration <= closeTimeMin; current += intervalStep) {
      if (current <= minAllowedToday) continue;
      const slotEnd = current + safeDuration;

      const freeSpecialists = targetSpecialists.filter(spec => {
        const specApps = existingAppointments.filter(a => a.specialistId === spec.id);
        const hasCollision = specApps.some(app => {
          const appStart = this.parseTimeToMinutes(app.time);
          const appEnd = appStart + this.getExistingAppointmentDuration(app);
          return Math.max(current, appStart) < Math.min(slotEnd, appEnd);
        });
        return !hasCollision;
      });

      if (freeSpecialists.length > 0) {
        const label = this.formatMinutesTo12h(current);
        validSlotsSet.add(label);
        const bestForSlot = freeSpecialists.reduce((prev, curr) =>
          (counts[curr.id] || 0) < (counts[prev.id] || 0) ? curr : prev,
        freeSpecialists[0]);
        slotSuggestions[label] = bestForSlot.id;
      }
    }

    let suggestedSpecialistId: string | null = null;
    if (validSlotsSet.size > 0) {
      const firstValidSlot = Array.from(validSlotsSet)[0];
      suggestedSpecialistId = slotSuggestions[firstValidSlot] || targetSpecialists[0]?.id || null;
    }

    return {
      availableSlots: Array.from(validSlotsSet),
      suggestedSpecialistId,
      slotSuggestions,
    };
  }

  // ----------------------------------------------------
  // PUBLIC & ADMIN BOOKING (Atomic write in PostgreSQL)
  // ----------------------------------------------------
  async bookAppointment(
    data: {
      clientName: string;
      clientPhone: string;
      clientEmail?: string;
      serviceId?: string;
      serviceIds?: string[];
      specialistId: string;
      date: string;
      time: string;
      notes?: string;
    },
    options: { rejectPast?: boolean } = {},
  ) {
    // S.H.I.E.L.D. Pillar 4: Input Sanitization
    const cleanName = sanitizeString(data.clientName, 100);
    const cleanPhone = sanitizePhone(data.clientPhone);
    const cleanEmail = data.clientEmail ? sanitizeEmail(data.clientEmail) : null;
    const cleanNotes = data.notes ? sanitizeString(data.notes, 500) : '';

    if (!cleanName || cleanName.length < 2) {
      throw new BadRequestException('Por favor proporciona un nombre válido.');
    }
    if (!cleanPhone || cleanPhone.length < 7) {
      throw new BadRequestException('Por favor proporciona un número de teléfono válido.');
    }

    const cleanDate = this.assertValidDateStr(data.date);
    const parsedTime = this.parseTimeStrict(data.time);
    const rejectPast = Boolean(options?.rejectPast);

    const todayStr = getTodayBogotaStr();
    if (rejectPast && cleanDate < todayStr) {
      throw new BadRequestException('No es posible agendar citas en fechas pasadas.');
    }
    if (rejectPast && cleanDate === todayStr && parsedTime.minutes <= getBogotaMinutesNow()) {
      throw new BadRequestException('Esa hora ya pasó en el día de hoy. Selecciona un horario próximo.');
    }

    // 1. Validate services (Single or Multiple) without silent dropping
    let targetServices: any[] = [];
    if (data.serviceIds && Array.isArray(data.serviceIds) && data.serviceIds.length > 0) {
      const uniqueIds = Array.from(new Set(data.serviceIds.map(id => String(id).trim()).filter(Boolean)));
      targetServices = await this.prisma.service.findMany({
        where: { id: { in: uniqueIds }, active: true },
        include: { category: { select: { id: true, name: true, active: true } } },
      });
      targetServices = targetServices.filter(s => !(s.category && s.category.active === false));
      if (targetServices.length === 0 || targetServices.length !== uniqueIds.length) {
        throw new BadRequestException('Uno o más servicios seleccionados no están disponibles o fueron desactivados.');
      }
    } else if (data.serviceId) {
      const singleService = await this.prisma.service.findUnique({
        where: { id: data.serviceId },
        include: { category: { select: { id: true, name: true, active: true } } },
      });
      if (!singleService || !singleService.active || (singleService.category && singleService.category.active === false)) {
        throw new BadRequestException('El servicio seleccionado no está disponible.');
      }
      targetServices = [singleService];
    } else {
      throw new BadRequestException('Debes seleccionar al menos un servicio.');
    }

    const primaryService = targetServices[0];
    const resolvedServiceIds = targetServices.map(s => s.id);
    const combinedServiceName = targetServices.map(s => s.name).join(' + ');
    const combinedPrice = targetServices.reduce((sum, s) => sum + (Number(s.price) || 0), 0);
    const combinedDuration = targetServices.reduce((sum, s) => sum + (Number(s.duration) || 45), 0);
    const totalSupplyCost = targetServices.reduce((sum, s) => sum + (Number(s.supplyCost) || 0), 0);

    const newStartMins = parsedTime.minutes;
    const newEndMins = newStartMins + combinedDuration;

    if (rejectPast && (newStartMins < 8 * 60 || newEndMins > 19 * 60)) {
      throw new BadRequestException('El horario seleccionado excede la jornada laboral (8:00 AM - 7:00 PM).');
    }

    let resultBundle: { appointment: any; specialist: any; netCommission: number };
    try {
      resultBundle = await this.runTransaction(async (tx) => {
        // Verificar si la fecha está cerrada dentro de la transacción
        if (typeof tx.closedDate?.findUnique === 'function') {
          const closedDay = await tx.closedDate.findUnique({ where: { date: cleanDate } });
          if (closedDay) {
            throw new BadRequestException(`No es posible agendar el ${cleanDate}: ${closedDay.reason}.`);
          }
        }

        const existingDateApps = await tx.appointment.findMany({
          where: {
            date: cleanDate,
            status: { notIn: ['Cancelada'] },
            deletedAt: null,
          },
        });

        let selectedSpecialist: any = null;
        if (!data.specialistId || data.specialistId === 'any') {
          const allActiveSpecs = await tx.teamMember.findMany({ where: { active: true } });
          if (allActiveSpecs.length === 0) {
            throw new BadRequestException('No hay especialistas disponibles en este momento.');
          }

          const freeSpecs = allActiveSpecs.filter((spec: any) => {
            const specApps = existingDateApps.filter((a: any) => a.specialistId === spec.id);
            return !specApps.some((app: any) => {
              const appStart = this.parseTimeToMinutes(app.time);
              const appEnd = appStart + this.getExistingAppointmentDuration(app);
              return Math.max(newStartMins, appStart) < Math.min(newEndMins, appEnd);
            });
          });

          if (freeSpecs.length === 0) {
            throw new BadRequestException('Lo sentimos, ninguna especialista tiene espacio continuo disponible en ese horario.');
          }

          const counts: Record<string, number> = {};
          freeSpecs.forEach((s: any) => { counts[s.id] = 0; });
          existingDateApps.forEach((a: any) => {
            if (counts[a.specialistId] !== undefined) counts[a.specialistId]++;
          });

          selectedSpecialist = freeSpecs.reduce((minSpec: any, currSpec: any) =>
            (counts[currSpec.id] || 0) < (counts[minSpec.id] || 0) ? currSpec : minSpec,
          freeSpecs[0]);
        } else {
          selectedSpecialist = await tx.teamMember.findUnique({
            where: { id: data.specialistId },
          });
          if (!selectedSpecialist || !selectedSpecialist.active) {
            throw new BadRequestException('La especialista seleccionada no se encuentra disponible.');
          }
          const specApps = existingDateApps.filter((a: any) => a.specialistId === selectedSpecialist.id);
          const hasCollision = specApps.some((app: any) => {
            const appStart = this.parseTimeToMinutes(app.time);
            const appEnd = appStart + this.getExistingAppointmentDuration(app);
            return Math.max(newStartMins, appStart) < Math.min(newEndMins, appEnd);
          });
          if (hasCollision) {
            throw new BadRequestException('Este horario ya no cuenta con el tiempo continuo suficiente para estos tratamientos con esta especialista.');
          }
        }

        const commissionPercent =
          selectedSpecialist.commissionRate !== undefined && selectedSpecialist.commissionRate !== null
            ? Number(selectedSpecialist.commissionRate)
            : 45;
        const netCommission = Math.round((combinedPrice * commissionPercent) / 100);

        const clientRecord = await tx.client.upsert({
          where: { phone: cleanPhone },
          update: {
            name: cleanName,
            email: cleanEmail || undefined,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
          },
          create: {
            name: cleanName,
            phone: cleanPhone,
            email: cleanEmail || null,
            notes: cleanNotes,
          },
        });

        const appointment = await tx.appointment.create({
          data: {
            clientName: cleanName,
            clientPhone: cleanPhone,
            clientEmail: cleanEmail || null,
            clientId: clientRecord.id,
            serviceId: primaryService.id,
            serviceIds: resolvedServiceIds,
            serviceName: combinedServiceName,
            specialistId: selectedSpecialist.id,
            specialistName: selectedSpecialist.name,
            date: cleanDate,
            time: parsedTime.formatted,
            duration: combinedDuration,
            isBlocked: false,
            price: combinedPrice,
            supplyCost: totalSupplyCost,
            commissionRate: commissionPercent,
            commissionAmount: netCommission,
            aestheticAmount: combinedPrice - netCommission,
            status: 'Reservada',
          },
        });

        return { appointment, specialist: selectedSpecialist, netCommission };
      });
    } catch (err: any) {
      if (err?.code === 'P2034') {
        throw new BadRequestException('Este horario acaba de ser reservado por otra clienta. Por favor selecciona otro turno.');
      }
      throw err;
    }

    const { appointment, specialist, netCommission } = resultBundle;

    // 6. Despacho Asíncrono de Correos a las 4 Partes:
    this.dispatchAllAppointmentNotifications({
      clientName: cleanName,
      clientPhone: cleanPhone,
      clientEmail: cleanEmail || undefined,
      serviceName: combinedServiceName,
      specialistId: specialist.id,
      specialistName: specialist.name,
      specialistEmail: specialist.email || undefined,
      date: cleanDate,
      time: parsedTime.formatted,
      price: combinedPrice,
      commissionAmount: netCommission,
    }).catch(err => console.warn('Aviso: Envío de correos omitido en desarrollo:', err.message));

    // Retorno sanitizado: Omitir comisiones internas en la respuesta al cliente
    const { commissionAmount, ...clientSafeAppointment } = appointment;
    void commissionAmount;
    return clientSafeAppointment;
  }

  // ----------------------------------------------------
  // DESPACHADOR A LAS 4 PARTES (Clienta, Dueña, Admin, Especialista)
  // ----------------------------------------------------
  private async dispatchAllAppointmentNotifications(details: {
    clientName: string;
    clientPhone: string;
    clientEmail?: string;
    serviceName: string;
    specialistId: string;
    specialistName: string;
    specialistEmail?: string;
    date: string;
    time: string;
    price: number;
    commissionAmount: number;
  }) {
    if (!this.transporter) return;

    // Obtener configuración oficial de la estética
    const config = await this.prisma.businessConfig.findUnique({
      where: { id: 'singleton' },
    });

    const ownerEmail = config?.ownerEmail?.trim() || '';
    const adminEmail = config?.adminEmail?.trim() || '';
    const businessAddress = config?.address?.trim() || '';
    const businessPhone = config?.whatsappNumber?.trim() || '';

    // Obtener correo de la especialista si no venía en el objeto
    let specialistEmail = details.specialistEmail;
    if (!specialistEmail) {
      const specUser = await this.prisma.user.findFirst({
        where: { teamMemberId: details.specialistId },
      });
      specialistEmail = specUser?.email || undefined;
    }

    const mailPromises: Promise<any>[] = [];

    // 1. CORREO A LA CLIENTA (Comprobante de Reserva de Lujo)
    if (details.clientEmail) {
      mailPromises.push(
        this.sendClientConfirmationEmail(details.clientEmail, {
          ...details,
          address: businessAddress,
          phone: businessPhone,
        })
      );
    }

    // 2. CORREO A LA DUEÑA (Notificación Ejecutiva de Ingresos)
    if (ownerEmail && ownerEmail.includes('@')) {
      mailPromises.push(
        this.sendOwnerNotificationEmail(ownerEmail, details)
      );
    }

    // 3. CORREO A LA ADMINISTRADORA (Control Operativo de Agenda)
    if (adminEmail && adminEmail.includes('@') && adminEmail !== ownerEmail) {
      mailPromises.push(
        this.sendAdminNotificationEmail(adminEmail, details)
      );
    }

    // 4. CORREO A LA ESPECIALISTA ASIGNADA (Alerta de Turno & Monto Neto)
    if (specialistEmail) {
      mailPromises.push(
        this.sendSpecialistNotificationEmail(specialistEmail, details)
      );
    }

    await Promise.allSettled(mailPromises);
  }

  // 1. PLANTILLA: CLIENTA
  private async sendClientConfirmationEmail(
    to: string,
    details: {
      clientName: string;
      serviceName: string;
      specialistName: string;
      date: string;
      time: string;
      price: number;
      address: string;
      phone: string;
    }
  ) {
    const htmlContent = `
      <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background-color: #0D0D0D; color: #FFFFFF; padding: 32px; border-radius: 16px; max-width: 560px; margin: 0 auto; border: 1px solid #D4AF37;">
        <div style="text-align: center; margin-bottom: 24px;">
          <h1 style="color: #D4AF37; font-size: 22px; letter-spacing: 1.5px; margin: 0;">CATHERYNE RÍOS ESTÉTICA</h1>
          <p style="color: #A3A3A3; font-size: 13px; margin: 6px 0 0;">Comprobante Oficial de Reserva</p>
        </div>

        <p style="font-size: 15px; color: #E5E5E5;">Hola <strong>${escapeHtml(details.clientName)}</strong>,</p>
        <p style="font-size: 14px; color: #A3A3A3; line-height: 1.6;">
          Tu experiencia de belleza y bienestar ha sido reservada exitosamente. A continuación encuentras los detalles de tu cita:
        </p>

        <div style="background-color: #161616; border-radius: 12px; padding: 20px; margin: 20px 0; border: 1px solid #262626;">
          <table style="width: 100%; font-size: 14px; color: #FFFFFF; border-collapse: collapse;">
            <tr>
              <td style="padding: 9px 0; color: #888888;">Tratamiento:</td>
              <td style="padding: 9px 0; font-weight: bold; text-align: right; color: #FFFFFF;">${escapeHtml(details.serviceName)}</td>
            </tr>
            <tr>
              <td style="padding: 9px 0; color: #888888;">Especialista Asignada:</td>
              <td style="padding: 9px 0; font-weight: bold; text-align: right; color: #FFFFFF;">${escapeHtml(details.specialistName)}</td>
            </tr>
            <tr>
              <td style="padding: 9px 0; color: #888888;">Fecha y Hora:</td>
              <td style="padding: 9px 0; font-weight: bold; text-align: right; color: #D4AF37;">${escapeHtml(details.date)} a las ${escapeHtml(details.time)}</td>
            </tr>
            <tr>
              <td style="padding: 9px 0; color: #888888;">Ubicación de la Sede:</td>
              <td style="padding: 9px 0; text-align: right; color: #D4D4D4;">${escapeHtml(details.address)}</td>
            </tr>
            <tr>
              <td style="padding: 12px 0 6px; color: #888888; border-top: 1px solid #333333;">Inversión Total:</td>
              <td style="padding: 12px 0 6px; font-weight: bold; text-align: right; font-size: 17px; color: #D4AF37; border-top: 1px solid #333333;">
                $${Number(details.price || 0).toLocaleString()} COP
              </td>
            </tr>
          </table>
        </div>

        <p style="font-size: 13px; color: #888888; line-height: 1.5; text-align: center; margin-top: 24px;">
          Te recomendamos llegar 5 minutos antes de tu cita. Si deseas reagendar o comunicarte con recepción, escríbenos a WhatsApp al <strong>${escapeHtml(details.phone)}</strong>.
        </p>
      </div>
    `;

    await this.transporter.sendMail({
      from: `"Catheryne Ríos Estética" <${process.env.GMAIL_USER || process.env.MAIL_USER}>`,
      to,
      subject: `Confirmación de Cita: ${details.serviceName} - Catheryne Ríos Estética`,
      html: htmlContent,
    });
  }

  // 2. PLANTILLA: DUEÑA (Catheryne Ríos)
  private async sendOwnerNotificationEmail(
    to: string,
    details: {
      clientName: string;
      clientPhone: string;
      serviceName: string;
      specialistName: string;
      date: string;
      time: string;
      price: number;
      commissionAmount: number;
    }
  ) {
    const htmlContent = `
      <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background-color: #0E0E0E; color: #FFFFFF; padding: 30px; border-radius: 16px; max-width: 560px; margin: 0 auto; border: 1px solid #D4AF37;">
        <div style="border-bottom: 1px solid #2A2A2A; padding-bottom: 16px; margin-bottom: 20px;">
          <span style="background: rgba(212, 175, 55, 0.2); color: #D4AF37; font-size: 11px; font-weight: bold; padding: 4px 10px; border-radius: 9999px; text-transform: uppercase;">
            Panel de la Propietaria
          </span>
          <h2 style="color: #FFFFFF; font-size: 20px; margin: 10px 0 4px;">Nueva Cita Agendada en la Web</h2>
          <p style="color: #888888; font-size: 13px; margin: 0;">Registro automático en la base de datos PostgreSQL.</p>
        </div>

        <table style="width: 100%; font-size: 14px; color: #E5E5E5; border-collapse: collapse; margin-bottom: 20px;">
          <tr>
            <td style="padding: 8px 0; color: #888888;">Clienta:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${escapeHtml(details.clientName)} (${escapeHtml(details.clientPhone)})</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Tratamiento:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${escapeHtml(details.serviceName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Especialista:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${escapeHtml(details.specialistName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Fecha y Hora:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right; color: #D4AF37;">${escapeHtml(details.date)} - ${escapeHtml(details.time)}</td>
          </tr>
          <tr>
            <td style="padding: 10px 0; color: #888888; border-top: 1px solid #222;">Ingreso Bruto:</td>
            <td style="padding: 10px 0; font-weight: bold; text-align: right; color: #10B981; font-size: 16px; border-top: 1px solid #222;">
              +$${Number(details.price || 0).toLocaleString()} COP
            </td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #888888;">Comisión Especialista:</td>
            <td style="padding: 6px 0; font-weight: bold; text-align: right; color: #F59E0B;">
              $${Number(details.commissionAmount || 0).toLocaleString()} COP
            </td>
          </tr>
        </table>

        <div style="background: #181818; padding: 12px; border-radius: 8px; font-size: 12px; color: #888888; text-align: center;">
          Puedes gestionar o autorizar cambios desde el panel con tu <strong>PIN Maestro</strong>.
        </div>
      </div>
    `;

    await this.transporter.sendMail({
      from: `"Catheryne Ríos Estética" <${process.env.GMAIL_USER || process.env.MAIL_USER}>`,
      to,
      subject: `[Nueva Reserva] ${details.clientName} - ${details.serviceName} ($${Number(details.price || 0).toLocaleString()} COP)`,
      html: htmlContent,
    });
  }

  // 3. PLANTILLA: ADMINISTRADORA (Recepción & Operaciones)
  private async sendAdminNotificationEmail(
    to: string,
    details: {
      clientName: string;
      clientPhone: string;
      serviceName: string;
      specialistName: string;
      date: string;
      time: string;
      price: number;
    }
  ) {
    const htmlContent = `
      <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background-color: #0E0E0E; color: #FFFFFF; padding: 30px; border-radius: 16px; max-width: 560px; margin: 0 auto; border: 1px solid #3B82F6;">
        <div style="border-bottom: 1px solid #2A2A2A; padding-bottom: 16px; margin-bottom: 20px;">
          <span style="background: rgba(59, 130, 246, 0.2); color: #60A5FA; font-size: 11px; font-weight: bold; padding: 4px 10px; border-radius: 9999px; text-transform: uppercase;">
            Recepción y Agenda
          </span>
          <h2 style="color: #FFFFFF; font-size: 20px; margin: 10px 0 4px;">Nueva Cita para Preparación</h2>
          <p style="color: #888888; font-size: 13px; margin: 0;">Revisa la disponibilidad de cabina e insumos para el turno.</p>
        </div>

        <table style="width: 100%; font-size: 14px; color: #E5E5E5; border-collapse: collapse; margin-bottom: 20px;">
          <tr>
            <td style="padding: 8px 0; color: #888888;">Clienta:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${escapeHtml(details.clientName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">WhatsApp / Contacto:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right; color: #60A5FA;">${escapeHtml(details.clientPhone)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Servicio:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${escapeHtml(details.serviceName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Especialista:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${escapeHtml(details.specialistName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Fecha y Hora:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right; color: #D4AF37;">${escapeHtml(details.date)} - ${escapeHtml(details.time)}</td>
          </tr>
          <tr>
            <td style="padding: 10px 0; color: #888888; border-top: 1px solid #222;">Cobro en Recepción:</td>
            <td style="padding: 10px 0; font-weight: bold; text-align: right; color: #10B981; font-size: 15px; border-top: 1px solid #222;">
              $${Number(details.price || 0).toLocaleString()} COP
            </td>
          </tr>
        </table>
      </div>
    `;

    await this.transporter.sendMail({
      from: `"Catheryne Ríos Estética" <${process.env.GMAIL_USER || process.env.MAIL_USER}>`,
      to,
      subject: `[Control Agenda] Nueva Cita: ${details.clientName} con ${details.specialistName}`,
      html: htmlContent,
    });
  }

  // 4. PLANTILLA: ESPECIALISTA ASIGNADA (Alerta de Turno & Monto Neto)
  private async sendSpecialistNotificationEmail(
    to: string,
    details: {
      clientName: string;
      serviceName: string;
      specialistName: string;
      date: string;
      time: string;
      commissionAmount: number;
    }
  ) {
    const htmlContent = `
      <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background-color: #0E0E0E; color: #FFFFFF; padding: 30px; border-radius: 16px; max-width: 560px; margin: 0 auto; border: 1px solid #EC4899;">
        <div style="border-bottom: 1px solid #2A2A2A; padding-bottom: 16px; margin-bottom: 20px;">
          <span style="background: rgba(236, 72, 153, 0.2); color: #F472B6; font-size: 11px; font-weight: bold; padding: 4px 10px; border-radius: 9999px; text-transform: uppercase;">
            Tu Agenda de Trabajo
          </span>
          <h2 style="color: #FFFFFF; font-size: 20px; margin: 10px 0 4px;">Hola ${escapeHtml(details.specialistName)}, tienes una nueva cita</h2>
          <p style="color: #888888; font-size: 13px; margin: 0;">Se ha programado una clienta en tu horario disponible.</p>
        </div>

        <table style="width: 100%; font-size: 14px; color: #E5E5E5; border-collapse: collapse; margin-bottom: 20px;">
          <tr>
            <td style="padding: 8px 0; color: #888888;">Clienta:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${escapeHtml(details.clientName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Tratamiento a Realizar:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${escapeHtml(details.serviceName)}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Fecha y Hora:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right; color: #D4AF37;">${escapeHtml(details.date)} a las ${escapeHtml(details.time)}</td>
          </tr>
          <tr>
            <td style="padding: 12px 0 6px; color: #888888; border-top: 1px solid #222;">Tu Ganancia NETA:</td>
            <td style="padding: 12px 0 6px; font-weight: bold; text-align: right; font-size: 17px; color: #F472B6; border-top: 1px solid #222;">
              +$${Number(details.commissionAmount || 0).toLocaleString()} COP
            </td>
          </tr>
        </table>

        <div style="background: #181818; padding: 12px; border-radius: 8px; font-size: 12px; color: #888888; text-align: center;">
          Recuerda tener tu estación y herramientas esterilizadas listas antes de la hora indicada.
        </div>
      </div>
    `;

    await this.transporter.sendMail({
      from: `"Catheryne Ríos Estética" <${process.env.GMAIL_USER || process.env.MAIL_USER}>`,
      to,
      subject: `[Tu Turno] Nueva Cita: ${details.clientName} - ${details.serviceName}`,
      html: htmlContent,
    });
  }

  // ----------------------------------------------------
  // ADMIN & SPECIALIST AGENDA QUERY
  // ----------------------------------------------------
  async getAgendaForUser(user: { id: string; role: string; teamMemberId?: string }, dateQuery?: string) {
    const isSpecialist = user.role === 'SPECIALIST';

    const whereClause: any = {};
    if (dateQuery) {
      whereClause.date = dateQuery;
    }

    // Si es Especialista, ve EXCLUSIVAMENTE sus propias citas
    if (isSpecialist) {
      if (!user.teamMemberId) {
        return { appointments: [], dailySummary: { totalServices: 0, netCommissionTotal: 0 } };
      }
      whereClause.specialistId = user.teamMemberId;
    }

    const rawAppointments = await this.prisma.appointment.findMany({
      where: { ...whereClause, deletedAt: null },
      take: dateQuery ? undefined : 500,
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
      orderBy: dateQuery
        ? [{ date: 'asc' }, { time: 'asc' }]
        : [{ date: 'desc' }, { time: 'desc' }],
    });

    const appointments = dateQuery ? rawAppointments : [...rawAppointments].reverse();

    // Si es especialista, calcular su acumulado NETO del día
    if (isSpecialist) {
      const paidOrCompleted = appointments.filter(a => a.status === 'Pagada' || a.status === 'En Atención' || a.status === 'Reservada');
      const netCommissionTotal = paidOrCompleted.reduce((acc, a) => acc + (a.commissionAmount || 0), 0);

      return {
        role: 'SPECIALIST',
        specialistId: user.teamMemberId,
        dailySummary: {
          totalServices: appointments.length,
          netCommissionTotal, // Monto NETO que le corresponde a la especialista
        },
        appointments: appointments.map(a => ({
          id: a.id,
          clientName: a.clientName,
          clientPhone: a.clientPhone,
          serviceName: a.serviceName,
          date: a.date,
          time: a.time,
          status: a.status,
          netEarned: a.commissionAmount, // Solo ve su monto neto
        })),
      };
    }

    // Si es Dueña o Administradora, ve el listado completo con métricas
    return {
      role: user.role,
      appointments,
    };
  }

  private findOverlappingAppointment(
    apps: any[],
    newStartMins: number,
    newEndMins: number,
    excludeId?: string,
  ) {
    return apps.find((app: any) => {
      if (excludeId && app.id === excludeId) return false;
      const appStart = this.parseTimeToMinutes(app.time);
      const appEnd = appStart + this.getExistingAppointmentDuration(app);
      return Math.max(newStartMins, appStart) < Math.min(newEndMins, appEnd);
    });
  }

  async updateStatus(
    id: string,
    newStatus: string,
    user?: any,
    extraData?: {
      commissionAmount?: number;
      commissionRate?: number;
      supplyCost?: number;
      aestheticAmount?: number;
      paymentMethod?: string;
    }
  ) {
    // updateStatus solo permite pasar a Reservada o En Atención.
    // Pagada solo por payAppointment. Cancelada solo por cancelAppointment.
    // Bloqueado solo por blockSlot.
    const allowedStatuses = ['Reservada', 'En Atención'];
    if (!allowedStatuses.includes(newStatus)) {
      throw new BadRequestException('Este endpoint solo permite pasar la cita a "Reservada" o "En Atención". Usa Cobrar o Anular para otros cambios de estado.');
    }

    return this.runTransaction(async (tx) => {
      const app = await tx.appointment.findUnique({ where: { id } });
      if (!app) throw new NotFoundException('Cita no encontrada.');

      if (user?.role === 'SPECIALIST') {
        if (!user.teamMemberId || app.specialistId !== user.teamMemberId) {
          throw new ForbiddenException('Acceso denegado: No estás autorizada para modificar citas de otra especialista.');
        }
        if (newStatus !== 'En Atención') {
          throw new ForbiddenException('Las especialistas solo pueden iniciar atención en su turno; los cobros los registra administración.');
        }
        if (app.status !== 'Reservada') {
          throw new BadRequestException(`No es posible iniciar atención sobre una cita en estado "${app.status}".`);
        }
        return tx.appointment.update({
          where: { id },
          data: { status: 'En Atención' },
        });
      }

      if (app.status === 'Pagada' || app.status === 'Cancelada' || app.status === 'Bloqueado') {
        throw new BadRequestException(`No es posible cambiar el estado de una cita que ya está "${app.status}".`);
      }

      // Cambio de estado atómico: condición sobre el estado actual evita carreras concurrentes.
      const updated = await tx.appointment.updateMany({
        where: { id, status: app.status },
        data: { status: newStatus },
      });
      if (updated.count === 0) {
        throw new BadRequestException('La cita cambió de estado en otro proceso. Intenta de nuevo.');
      }

      return tx.appointment.findUnique({ where: { id } });
    });
  }

  async payAppointment(
    id: string,
    data: {
      paymentMethod?: string;
      totalPrice?: number;
      commissionRate?: number;
      commissionAmount?: number;
      supplyCost?: number;
      aestheticAmount?: number;
      notes?: string;
      ownerPin?: string;
      owner_pin?: string;
    },
    user?: any,
  ) {
    if (user?.role && !['OWNER', 'ADMIN', 'ADMIN_SERVICIOS'].includes(user.role)) {
      throw new ForbiddenException('No tienes autorización para registrar cobros de citas.');
    }

    try {
      return await this.runTransaction(async (tx) => {
        const app = await tx.appointment.findUnique({ where: { id } });
        if (!app) throw new NotFoundException('Cita no encontrada.');

        if (app.status === 'Pagada') {
          throw new BadRequestException('Esta cita ya se encuentra Pagada. No se puede cobrar dos veces.');
        }
        if (app.status === 'Cancelada' || app.status === 'Bloqueado' || app.isBlocked) {
          throw new BadRequestException(`No es posible cobrar una cita en estado "${app.status}".`);
        }

        if (typeof tx.transaction?.findUnique === 'function') {
          const existingTx = await tx.transaction.findUnique({ where: { appointmentId: id } });
          if (existingTx) {
            throw new BadRequestException('Ya existe un movimiento en caja vinculado a esta cita.');
          }
        }

        // Exigir caja abierta para que el ingreso quede dentro de un arqueo.
        let activeSession: any = null;
        if (typeof tx.cashSession?.findFirst === 'function') {
          activeSession = await tx.cashSession.findFirst({
            where: { status: 'Abierta' },
            orderBy: { openedAt: 'desc' },
          });
        }
        if (!activeSession) {
          throw new BadRequestException('Abre caja antes de cobrar. No hay un turno de caja abierto.');
        }

        // El precio a cobrar es el congelado en la cita. El cliente no puede inventar un total distinto.
        const totalPrice = Number(app.price || 0);
        if (!Number.isFinite(totalPrice) || totalPrice < 0) {
          throw new BadRequestException('El valor de la cita no es válido.');
        }

        // Costo de insumos: del dato enviado si es válido, si no del appointment. Siempre entero.
        const supplyCost = Math.round(
          data.supplyCost !== undefined && data.supplyCost !== null
            ? Number(data.supplyCost)
            : Number(app.supplyCost || 0),
        );
        if (!Number.isFinite(supplyCost) || supplyCost < 0) {
          throw new BadRequestException('El costo de insumos no puede ser negativo.');
        }

        // Comisión: se calcula en el servidor con la tasa congelada.
        // Solo la Propietaria (OWNER) puede hacer override manual de comisión (exige PIN, validado en el guard).
        const commissionRate = Math.round(
          data.commissionRate !== undefined && data.commissionRate !== null
            ? Number(data.commissionRate)
            : Number(app.commissionRate || 0),
        );
        if (!Number.isFinite(commissionRate) || commissionRate < 0 || commissionRate > 100) {
          throw new BadRequestException('El porcentaje de comisión debe estar entre 0 y 100.');
        }

        let commissionAmount: number;
        const isOwnerOverride = user?.role === 'OWNER' && data.commissionAmount !== undefined && data.commissionAmount !== null;
        if (isOwnerOverride) {
          // El override manual de comisión exige el PIN Maestro de la Propietaria.
          const ownerPin = data.ownerPin || data.owner_pin;
          if (!ownerPin) {
            throw new BadRequestException('Se requiere el PIN Maestro de la Propietaria para modificar la comisión manualmente.');
          }
          const config = await tx.businessConfig.findUnique({ where: { id: 'singleton' } });
          const masterPinHash = config?.masterPinHash;
          const masterPinPlain = config?.masterPin;
          let pinOk = false;
          if (masterPinHash) {
            pinOk = await bcrypt.compare(String(ownerPin).trim(), masterPinHash);
          } else if (masterPinPlain) {
            pinOk = String(ownerPin).trim() === masterPinPlain;
          }
          if (!pinOk) {
            throw new ForbiddenException('El PIN Maestro suministrado es incorrecto.');
          }

          commissionAmount = Math.round(Number(data.commissionAmount));
          if (!Number.isFinite(commissionAmount) || commissionAmount < 0 || commissionAmount > totalPrice) {
            throw new BadRequestException('La comisión manual no puede ser negativa ni superar el valor cobrado.');
          }
        } else {
          commissionAmount = Math.round((totalPrice * commissionRate) / 100);
        }

        const aestheticAmount = Math.max(0, totalPrice - commissionAmount);

        const paymentMethod = sanitizeString(data.paymentMethod || 'Efectivo', 60) || 'Efectivo';

        const updatedAppointment = await tx.appointment.update({
          where: { id },
          data: {
            status: 'Pagada',
            price: totalPrice,
            commissionRate,
            commissionAmount,
            supplyCost,
            aestheticAmount,
            paymentMethod,
          },
        });

        const baseDesc = data.notes
          ? `${app.serviceName} - ${app.clientName} (${data.notes})`
          : `Cobro Servicio: ${app.serviceName} - ${app.clientName}`;

        const transaction = await tx.transaction.create({
          data: {
            sessionId: activeSession.id,
            appointmentId: id,
            type: 'Ingreso',
            category: 'Servicio Estético',
            amount: totalPrice,
            paymentMethod,
            description: sanitizeString(baseDesc, 250),
            specialistId: app.specialistId || null,
            specialistName: app.specialistName || null,
            date: new Date(),
          },
        });

        return {
          ...updatedAppointment,
          appointment: updatedAppointment,
          transaction,
        };
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new BadRequestException('Esta cita ya fue cobrada en otro proceso simultáneo.');
      }
      if (err?.code === 'P2034') {
        throw new BadRequestException('Conflicto de concurrencia al cobrar la cita. Intenta de nuevo.');
      }
      throw err;
    }
  }

  async blockSlot(data: {
    specialistId: string;
    date: string;
    startTime: string;
    endTime: string;
    reason?: string;
    notes?: string;
  }) {
    const cleanDate = this.assertValidDateStr(data.date);
    const startParsed = this.parseTimeStrict(data.startTime);
    const endParsed = this.parseTimeStrict(data.endTime);

    if (endParsed.minutes <= startParsed.minutes) {
      throw new BadRequestException('La hora de fin del bloqueo debe ser posterior a la hora de inicio.');
    }

    const duration = endParsed.minutes - startParsed.minutes;
    const finalReason = sanitizeString(data.reason || 'Permiso / Almuerzo', 80);
    const cleanNotes = data.notes ? sanitizeString(data.notes, 300) : 'Bloqueo de Horario';

    return this.runTransaction(async (tx) => {
      if (typeof tx.closedDate?.findUnique === 'function') {
        const closedDay = await tx.closedDate.findUnique({ where: { date: cleanDate } });
        if (closedDay) {
          throw new BadRequestException(`El día ${cleanDate} ya figura cerrado (${closedDay.reason}).`);
        }
      }

      const specialist = await tx.teamMember.findUnique({
        where: { id: data.specialistId },
      });
      if (!specialist) {
        throw new NotFoundException('Especialista no encontrada.');
      }

      const existingApps = await tx.appointment.findMany({
        where: {
          date: cleanDate,
          specialistId: specialist.id,
          status: { notIn: ['Cancelada'] },
          deletedAt: null,
        },
      });

      const clash = this.findOverlappingAppointment(existingApps, startParsed.minutes, endParsed.minutes);
      if (clash) {
        throw new BadRequestException(`Conflicto de horario: ${specialist.name} ya tiene una reserva/bloqueo a las ${clash.time}.`);
      }

      return tx.appointment.create({
        data: {
          clientName: `🚫 Espacio Bloqueado (${finalReason})`,
          clientPhone: 'N/A',
          serviceId: null,
          serviceName: `[${finalReason}] ${cleanNotes}`,
          specialistId: specialist.id,
          specialistName: specialist.name,
          date: cleanDate,
          time: `${startParsed.formatted} - ${endParsed.formatted}`,
          duration,
          isBlocked: true,
          price: 0,
          commissionAmount: 0,
          supplyCost: 0,
          aestheticAmount: 0,
          status: 'Bloqueado',
        },
      });
    });
  }

  async updateAppointment(id: string, data: any) {
    return this.runTransaction(async (tx) => {
      const exists = await tx.appointment.findUnique({ where: { id } });
      if (!exists) throw new NotFoundException('Cita no encontrada.');

      if (data.status === 'Pagada' && exists.status !== 'Pagada') {
        throw new BadRequestException('Usa el botón "Cobrar Venta" en Caja/Agenda para cobrar y marcar la cita como Pagada.');
      }

      // Una cita pagada no permite cambiar ninguno de sus campos contables ni de agenda.
      if (exists.status === 'Pagada') {
        const forbiddenFields = ['price', 'specialistId', 'serviceId', 'serviceIds', 'date', 'time', 'duration', 'commissionAmount', 'commissionRate', 'supplyCost', 'aestheticAmount', 'paymentMethod'];
        const touched = forbiddenFields.filter((f) => data[f] !== undefined);
        if (touched.length > 0) {
          throw new BadRequestException(`No se pueden modificar ${touched.join(', ')} de una cita ya cobrada.`);
        }
      }

      const cleanDate = data.date !== undefined ? this.assertValidDateStr(data.date) : exists.date;
      if (data.date !== undefined && cleanDate !== exists.date && typeof tx.closedDate?.findUnique === 'function') {
        const closedDay = await tx.closedDate.findUnique({ where: { date: cleanDate } });
        if (closedDay) {
          throw new BadRequestException(`El día ${cleanDate} está cerrado en el calendario (${closedDay.reason}).`);
        }
      }

      const updatePayload: any = {};
      if (data.clientName !== undefined) {
        const name = sanitizeString(data.clientName, 120);
        if (!name || name.length < 2) throw new BadRequestException('Nombre de clienta inválido.');
        updatePayload.clientName = name;
      }
      if (data.clientPhone !== undefined) {
        updatePayload.clientPhone = exists.isBlocked ? 'N/A' : sanitizePhone(String(data.clientPhone));
      }
      if (data.date !== undefined) updatePayload.date = cleanDate;

      let targetDuration = this.getExistingAppointmentDuration(exists);
      let targetSpecialistId = exists.specialistId;

      if (data.specialistId !== undefined && data.specialistId !== exists.specialistId) {
        const spec = await tx.teamMember.findUnique({ where: { id: data.specialistId } });
        if (!spec || !spec.active) {
          throw new BadRequestException('La especialista seleccionada no existe o está inactiva.');
        }
        targetSpecialistId = spec.id;
        updatePayload.specialistId = spec.id;
        updatePayload.specialistName = spec.name;
        if (!exists.isBlocked && exists.status !== 'Pagada') {
          const basePrice = data.price !== undefined ? Number(data.price) : exists.price;
          const rate = Number(spec.commissionRate) || 0;
          const comm = Math.round((basePrice * rate) / 100);
          updatePayload.commissionRate = rate;
          updatePayload.commissionAmount = comm;
          updatePayload.aestheticAmount = Math.max(0, basePrice - comm);
        }
      } else if (data.specialistName !== undefined) {
        updatePayload.specialistName = sanitizeString(data.specialistName, 100);
      }

      if (data.serviceId !== undefined && data.serviceId !== exists.serviceId && data.serviceId) {
        const srv = await tx.service.findUnique({ where: { id: data.serviceId } });
        if (!srv || !srv.active) {
          throw new BadRequestException('El servicio seleccionado no existe o está inactivo.');
        }
        updatePayload.serviceId = srv.id;
        updatePayload.serviceIds = [srv.id];
        updatePayload.serviceName = srv.name;
        targetDuration = Number(srv.duration) || 60;
        updatePayload.duration = targetDuration;
        if (data.price === undefined && exists.status !== 'Pagada') {
          updatePayload.price = Number(srv.price) || 0;
          updatePayload.supplyCost = Number(srv.supplyCost) || 0;
        }
      } else {
        if (data.serviceId !== undefined) updatePayload.serviceId = data.serviceId || null;
        if (data.serviceName !== undefined) updatePayload.serviceName = sanitizeString(data.serviceName, 180);
      }

      if (data.price !== undefined) {
        const numPrice = Number(data.price);
        if (!Number.isFinite(numPrice) || numPrice < 0) {
          throw new BadRequestException('El precio no puede ser negativo.');
        }
        updatePayload.price = numPrice;
      }

      let startMins = this.parseTimeToMinutes(exists.time);
      if (data.time !== undefined) {
        if (exists.isBlocked && typeof data.time === 'string' && data.time.includes('-')) {
          const [s, e] = data.time.split('-').map((x: string) => x.trim());
          const sp = this.parseTimeStrict(s);
          const ep = this.parseTimeStrict(e);
          if (ep.minutes <= sp.minutes) {
            throw new BadRequestException('La hora de fin del bloqueo debe ser posterior al inicio.');
          }
          startMins = sp.minutes;
          targetDuration = ep.minutes - sp.minutes;
          updatePayload.time = `${sp.formatted} - ${ep.formatted}`;
          updatePayload.duration = targetDuration;
        } else {
          const parsed = this.parseTimeStrict(data.time);
          startMins = parsed.minutes;
          updatePayload.time = parsed.formatted;
        }
      }

      if (data.status !== undefined) {
        if (['Pagada', 'Reservada', 'En Atención', 'Cancelada', 'Bloqueado'].includes(data.status)) {
          updatePayload.status = data.status;
        }
      }

      // Check schedule overlap whenever date, time, specialist, or service duration changes on active slots
      const scheduleChanged = data.date !== undefined || data.time !== undefined || data.specialistId !== undefined || data.serviceId !== undefined;
      if (scheduleChanged && exists.status !== 'Cancelada') {
        const sameDayApps = await tx.appointment.findMany({
          where: {
            date: cleanDate,
            specialistId: targetSpecialistId,
            status: { notIn: ['Cancelada'] },
            deletedAt: null,
          },
        });
        const clash = this.findOverlappingAppointment(sameDayApps, startMins, startMins + targetDuration, id);
        if (clash) {
          throw new BadRequestException(`Conflicto de horario: Ya existe una cita o bloqueo a las ${clash.time} en esa fecha.`);
        }
      }

      return tx.appointment.update({
        where: { id },
        data: updatePayload,
      });
    });
  }

  async deleteAppointment(id: string) {
    return this.runTransaction(async (tx) => {
      const exists = await tx.appointment.findUnique({ where: { id } });
      if (!exists) throw new NotFoundException('Cita no encontrada.');
      if (exists.status === 'Pagada' && typeof tx.transaction?.findUnique === 'function') {
        const linkedTx = await tx.transaction.findUnique({ where: { appointmentId: id } });
        if (linkedTx) {
          throw new BadRequestException('No se puede eliminar físicamente una cita ya cobrada. Anúlala con autorización de Propietaria para conservar auditoría.');
        }
      }
      return tx.appointment.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
    });
  }

  async cancelAppointment(id: string, cancelData: { reason?: string; details?: string; canceledBy?: string; ownerPin?: string; owner_pin?: string }, user?: any) {
    return this.runTransaction(async (tx) => {
      const app = await tx.appointment.findUnique({ where: { id } });
      if (!app) throw new NotFoundException('Cita no encontrada.');

      if (user?.role === 'SPECIALIST' && (!user.teamMemberId || app.specialistId !== user.teamMemberId)) {
        throw new ForbiddenException('Acceso denegado: No estás autorizada para cancelar citas de otra especialista.');
      }

      if (app.status === 'Cancelada') {
        throw new BadRequestException('Esta cita ya se encuentra cancelada.');
      }

      // Anular cita pagada requiere OWNER + PIN Maestro y crea un contra-asiento (no se borra el cobro).
      if (app.status === 'Pagada') {
        if (user?.role !== 'OWNER') {
          throw new ForbiddenException('Solo la Propietaria (OWNER) puede anular una cita ya cobrada.');
        }

        const ownerPin = cancelData.ownerPin || cancelData.owner_pin;
        if (!ownerPin) {
          throw new BadRequestException('Se requiere el PIN Maestro de la Propietaria para anular una cita ya cobrada.');
        }
        const config = await tx.businessConfig.findUnique({ where: { id: 'singleton' } });
        const masterPinHash = config?.masterPinHash;
        const masterPinPlain = config?.masterPin;
        let pinOk = false;
        if (masterPinHash) {
          pinOk = await bcrypt.compare(String(ownerPin).trim(), masterPinHash);
        } else if (masterPinPlain) {
          pinOk = String(ownerPin).trim() === masterPinPlain;
        }
        if (!pinOk) {
          throw new ForbiddenException('El PIN Maestro suministrado es incorrecto.');
        }

        // No permitir anular si la sesión de caja ya cerró (el arqueo quedaría descuadrado sin rastro).
        const activeSession = await tx.cashSession.findFirst({
          where: { status: 'Abierta' },
          orderBy: { openedAt: 'desc' },
        });
        const linkedTx = await tx.transaction.findUnique({ where: { appointmentId: id } });
        if (linkedTx && linkedTx.sessionId) {
          const session = await tx.cashSession.findUnique({ where: { id: linkedTx.sessionId } });
          if (session && session.status === 'Cerrada') {
            throw new BadRequestException('No se puede anular esta cita: el turno de caja donde se cobró ya está cerrado. Contacta a la Propietaria para un ajuste manual.');
          }
        }

        const updated = await tx.appointment.update({
          where: { id },
          data: {
            status: 'Cancelada',
            cancelReason: sanitizeString(cancelData.reason || 'Anulación de Cita Pagada', 120),
            cancelDetails: sanitizeString(cancelData.details || '', 300),
            canceledBy: sanitizeString(cancelData.canceledBy || user?.name || 'Propietaria', 100),
            canceledAt: new Date(),
          },
        });

        // Contra-asiento: movimiento de Egreso que referencia al cobro original.
        if (linkedTx && typeof tx.transaction?.create === 'function' && activeSession) {
          await tx.transaction.create({
            data: {
              sessionId: activeSession.id,
              type: 'Egreso',
              category: 'Anulación de Servicio',
              amount: Number(linkedTx.amount || app.price || 0),
              paymentMethod: linkedTx.paymentMethod || 'Efectivo',
              description: sanitizeString(
                `ANULACIÓN contra-asiento de cita ${app.id}: ${app.serviceName} - ${app.clientName}. Motivo: ${cancelData.reason || 'Sin motivo'}`,
                250,
              ),
              specialistId: app.specialistId || null,
              specialistName: app.specialistName || null,
              appointmentId: id,
              date: new Date(),
            },
          });
        }

        if (typeof tx.securityAuditLog?.create === 'function') {
          await tx.securityAuditLog.create({
            data: {
              userId: user?.id || null,
              userRole: user?.role || null,
              action: 'APPOINTMENT_VOIDED',
              details: JSON.stringify({
                appointmentId: app.id,
                clientName: app.clientName,
                serviceName: app.serviceName,
                price: app.price,
                reversedTransactionId: linkedTx?.id || null,
                reason: cancelData.reason || 'Anulación Administrativa',
                canceledBy: cancelData.canceledBy || user?.name || 'OWNER',
              }),
              ipAddress: undefined,
            },
          });
        }

        return updated;
      }

      const updated = await tx.appointment.update({
        where: { id },
        data: {
          status: 'Cancelada',
          cancelReason: sanitizeString(cancelData.reason || 'Cancelación de Cita', 120),
          cancelDetails: sanitizeString(cancelData.details || '', 300),
          canceledBy: sanitizeString(cancelData.canceledBy || user?.name || 'Administración', 100),
          canceledAt: new Date(),
        },
      });

      if (typeof tx.securityAuditLog?.create === 'function') {
        await tx.securityAuditLog.create({
          data: {
            userId: user?.id || null,
            userRole: user?.role || null,
            action: 'APPOINTMENT_CANCELLED',
            details: JSON.stringify({
              appointmentId: app.id,
              clientName: app.clientName,
              serviceName: app.serviceName,
              price: app.price,
              reason: cancelData.reason || 'Cancelación',
              canceledBy: cancelData.canceledBy || user?.name || 'Administración',
            }),
          },
        });
      }

      return updated;
    });
  }
}

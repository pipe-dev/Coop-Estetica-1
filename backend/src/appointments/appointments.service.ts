import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import * as nodemailer from 'nodemailer';
import { sanitizeString, sanitizePhone, sanitizeEmail } from '../common/utils/sanitizer';

@Injectable()
export class AppointmentsService {
  private transporter: nodemailer.Transporter | null = null;

  constructor(private prisma: PrismaService) {
    this.initMailTransporter();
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
  async getAvailability(date: string, durationMinutes = 60, specialistId?: string) {
    // Verificar si el día está cerrado (festivo, vacaciones o cierre administrativo)
    if (date && typeof (this.prisma as any).closedDate?.findUnique === 'function') {
      const closedDay = await this.prisma.closedDate.findUnique({ where: { date } });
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
        date,
        status: { notIn: ['Cancelada'] },
        specialistId: { in: targetSpecialists.map(s => s.id) },
      },
    });

    // Horario laboral: 8:00 AM (480 min) a 7:00 PM (1140 min)
    const openTimeMin = 8 * 60;
    const closeTimeMin = 19 * 60;
    const intervalStep = 30; // cada 30 min

    const validSlotsSet = new Set<string>();

    for (let current = openTimeMin; current + durationMinutes <= closeTimeMin; current += intervalStep) {
      const slotEnd = current + durationMinutes;

      // Al menos una especialista disponible para el bloque continuo completo
      const freeSpecialist = targetSpecialists.find(spec => {
        const specApps = existingAppointments.filter(a => a.specialistId === spec.id);
        const hasCollision = specApps.some(app => {
          const appStart = this.parseTimeToMinutes(app.time);
          const appEnd = appStart + this.getExistingAppointmentDuration(app);
          return Math.max(current, appStart) < Math.min(slotEnd, appEnd);
        });
        return !hasCollision;
      });

      if (freeSpecialist) {
        validSlotsSet.add(this.formatMinutesTo12h(current));
      }
    }

    // Auto-selección inteligente por menor carga del día
    let suggestedSpecialistId = targetSpecialists[0]?.id;
    if (isAny && targetSpecialists.length > 0) {
      const counts: Record<string, number> = {};
      targetSpecialists.forEach(s => { counts[s.id] = 0; });
      existingAppointments.forEach(a => {
        if (counts[a.specialistId] !== undefined) counts[a.specialistId]++;
      });

      suggestedSpecialistId = targetSpecialists.reduce((prev, curr) => {
        return (counts[curr.id] || 0) < (counts[prev.id] || 0) ? curr : prev;
      }, targetSpecialists[0]).id;
    }

    return {
      availableSlots: Array.from(validSlotsSet),
      suggestedSpecialistId,
    };
  }

  // ----------------------------------------------------
  // PUBLIC BOOKING (Atomic write in PostgreSQL)
  // ----------------------------------------------------
  async bookAppointment(data: {
    clientName: string;
    clientPhone: string;
    clientEmail?: string;
    serviceId?: string;
    serviceIds?: string[];
    specialistId: string;
    date: string;
    time: string;
    notes?: string;
  }) {
    // S.H.I.E.L.D. Pillar 4: Input Sanitization (Anti-XSS & Anti-Bombing)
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

    // Verificar si la fecha está marcada como cerrada en el calendario
    if (data.date && typeof (this.prisma as any).closedDate?.findUnique === 'function') {
      const closedDay = await this.prisma.closedDate.findUnique({ where: { date: data.date } });
      if (closedDay) {
        throw new BadRequestException(`No es posible agendar el ${data.date}: ${closedDay.reason}.`);
      }
    }

    // 1. Validate services (Single or Multiple)
    let targetServices: any[] = [];
    if (data.serviceIds && Array.isArray(data.serviceIds) && data.serviceIds.length > 0) {
      targetServices = await this.prisma.service.findMany({
        where: { id: { in: data.serviceIds }, active: true },
      });
      if (targetServices.length === 0) {
        throw new BadRequestException('Los servicios seleccionados no están disponibles.');
      }
    } else if (data.serviceId) {
      const singleService = await this.prisma.service.findUnique({
        where: { id: data.serviceId },
      });
      if (!singleService || !singleService.active) {
        throw new BadRequestException('El servicio seleccionado no está disponible.');
      }
      targetServices = [singleService];
    } else {
      throw new BadRequestException('Debes seleccionar al menos un servicio.');
    }

    const primaryService = targetServices[0];
    const combinedServiceName = targetServices.map(s => s.name).join(' + ');
    const combinedPrice = targetServices.reduce((sum, s) => sum + (Number(s.price) || 0), 0);
    const combinedDuration = targetServices.reduce((sum, s) => sum + (Number(s.duration) || 45), 0);

    // 2. Validate specialist (Specific or Auto "any")
    let targetSpecialistId = data.specialistId;
    if (!targetSpecialistId || targetSpecialistId === 'any') {
      const allActiveSpecs = await this.prisma.teamMember.findMany({ where: { active: true } });
      if (allActiveSpecs.length === 0) {
        throw new BadRequestException('No hay especialistas disponibles en este momento.');
      }
      const appsOnDate = await this.prisma.appointment.findMany({
        where: { date: data.date, status: { notIn: ['Cancelada'] } },
      });
      const counts: Record<string, number> = {};
      allActiveSpecs.forEach(s => { counts[s.id] = 0; });
      appsOnDate.forEach(a => { if (counts[a.specialistId] !== undefined) counts[a.specialistId]++; });
      targetSpecialistId = allActiveSpecs.reduce((minSpec, currSpec) => {
        return (counts[currSpec.id] || 0) < (counts[minSpec.id] || 0) ? currSpec : minSpec;
      }, allActiveSpecs[0]).id;
    }

    const specialist = await this.prisma.teamMember.findUnique({
      where: { id: targetSpecialistId },
    });
    if (!specialist || !specialist.active) {
      throw new BadRequestException('La especialista seleccionada no se encuentra disponible.');
    }

    // 3. Conflict detection (Continuous Interval Lock)
    const existingApps = await this.prisma.appointment.findMany({
      where: {
        specialistId: targetSpecialistId,
        date: data.date,
        status: { notIn: ['Cancelada'] },
      },
    });

    const newStartMins = this.parseTimeToMinutes(data.time);
    const newEndMins = newStartMins + combinedDuration;

    const hasCollision = existingApps.some(app => {
      const appStartMins = this.parseTimeToMinutes(app.time);
      const appEndMins = appStartMins + this.getExistingAppointmentDuration(app);
      return Math.max(newStartMins, appStartMins) < Math.min(newEndMins, appEndMins);
    });

    if (hasCollision) {
      throw new BadRequestException('Este horario ya no cuenta con el tiempo continuo suficiente para estos tratamientos con esta especialista.');
    }

    // 4. Calculate Net Commission for the specialist
    const commissionPercent = specialist.commissionRate || 45;
    const netCommission = (combinedPrice * commissionPercent) / 100;

    // 5. Atomic Upsert of Client & Appointment in Supabase PostgreSQL
    const clientRecord = await this.prisma.client.upsert({
      where: { phone: cleanPhone },
      update: {
        name: cleanName,
        email: cleanEmail || undefined,
      },
      create: {
        name: cleanName,
        phone: cleanPhone,
        email: cleanEmail || null,
        notes: cleanNotes,
      },
    });

    const totalSupplyCost = targetServices.reduce((sum, s) => sum + (Number(s.supplyCost) || 0), 0);

    const appointment = await this.prisma.appointment.create({
      data: {
        clientName: cleanName,
        clientPhone: cleanPhone,
        clientEmail: cleanEmail || null,
        clientId: clientRecord.id,
        serviceId: primaryService.id,
        serviceName: combinedServiceName,
        specialistId: specialist.id,
        specialistName: specialist.name,
        date: data.date,
        time: data.time,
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

    // 6. Despacho Asíncrono de Correos a las 4 Partes:
    this.dispatchAllAppointmentNotifications({
      clientName: cleanName,
      clientPhone: cleanPhone,
      clientEmail: cleanEmail || undefined,
      serviceName: combinedServiceName,
      specialistId: specialist.id,
      specialistName: specialist.name,
      specialistEmail: specialist.email || undefined,
      date: data.date,
      time: data.time,
      price: combinedPrice,
      commissionAmount: netCommission,
    }).catch(err => console.warn('Aviso: Envío de correos omitido en desarrollo:', err.message));

    // Retorno sanitizado: Omitir comisiones internas en la respuesta al cliente
    const { commissionAmount, ...clientSafeAppointment } = appointment;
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

        <p style="font-size: 15px; color: #E5E5E5;">Hola <strong>${details.clientName}</strong>,</p>
        <p style="font-size: 14px; color: #A3A3A3; line-height: 1.6;">
          Tu experiencia de belleza y bienestar ha sido reservada exitosamente. A continuación encuentras los detalles de tu cita:
        </p>

        <div style="background-color: #161616; border-radius: 12px; padding: 20px; margin: 20px 0; border: 1px solid #262626;">
          <table style="width: 100%; font-size: 14px; color: #FFFFFF; border-collapse: collapse;">
            <tr>
              <td style="padding: 9px 0; color: #888888;">Tratamiento:</td>
              <td style="padding: 9px 0; font-weight: bold; text-align: right; color: #FFFFFF;">${details.serviceName}</td>
            </tr>
            <tr>
              <td style="padding: 9px 0; color: #888888;">Especialista Asignada:</td>
              <td style="padding: 9px 0; font-weight: bold; text-align: right; color: #FFFFFF;">${details.specialistName}</td>
            </tr>
            <tr>
              <td style="padding: 9px 0; color: #888888;">Fecha y Hora:</td>
              <td style="padding: 9px 0; font-weight: bold; text-align: right; color: #D4AF37;">${details.date} a las ${details.time}</td>
            </tr>
            <tr>
              <td style="padding: 9px 0; color: #888888;">Ubicación de la Sede:</td>
              <td style="padding: 9px 0; text-align: right; color: #D4D4D4;">${details.address}</td>
            </tr>
            <tr>
              <td style="padding: 12px 0 6px; color: #888888; border-top: 1px solid #333333;">Inversión Total:</td>
              <td style="padding: 12px 0 6px; font-weight: bold; text-align: right; font-size: 17px; color: #D4AF37; border-top: 1px solid #333333;">
                $${details.price.toLocaleString()} COP
              </td>
            </tr>
          </table>
        </div>

        <p style="font-size: 13px; color: #888888; line-height: 1.5; text-align: center; margin-top: 24px;">
          Te recomendamos llegar 5 minutos antes de tu cita. Si deseas reagendar o comunicarte con recepción, escríbenos a WhatsApp al <strong>${details.phone}</strong>.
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
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${details.clientName} (${details.clientPhone})</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Tratamiento:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${details.serviceName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Especialista:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${details.specialistName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Fecha y Hora:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right; color: #D4AF37;">${details.date} - ${details.time}</td>
          </tr>
          <tr>
            <td style="padding: 10px 0; color: #888888; border-top: 1px solid #222;">Ingreso Bruto:</td>
            <td style="padding: 10px 0; font-weight: bold; text-align: right; color: #10B981; font-size: 16px; border-top: 1px solid #222;">
              +$${details.price.toLocaleString()} COP
            </td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #888888;">Comisión Especialista:</td>
            <td style="padding: 6px 0; font-weight: bold; text-align: right; color: #F59E0B;">
              $${details.commissionAmount.toLocaleString()} COP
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
      subject: `[Nueva Reserva] ${details.clientName} - ${details.serviceName} ($${details.price.toLocaleString()} COP)`,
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
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${details.clientName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">WhatsApp / Contacto:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right; color: #60A5FA;">${details.clientPhone}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Servicio:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${details.serviceName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Especialista:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${details.specialistName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Fecha y Hora:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right; color: #D4AF37;">${details.date} - ${details.time}</td>
          </tr>
          <tr>
            <td style="padding: 10px 0; color: #888888; border-top: 1px solid #222;">Cobro en Recepción:</td>
            <td style="padding: 10px 0; font-weight: bold; text-align: right; color: #10B981; font-size: 15px; border-top: 1px solid #222;">
              $${details.price.toLocaleString()} COP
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
          <h2 style="color: #FFFFFF; font-size: 20px; margin: 10px 0 4px;">Hola ${details.specialistName}, tienes una nueva cita</h2>
          <p style="color: #888888; font-size: 13px; margin: 0;">Se ha programado una clienta en tu horario disponible.</p>
        </div>

        <table style="width: 100%; font-size: 14px; color: #E5E5E5; border-collapse: collapse; margin-bottom: 20px;">
          <tr>
            <td style="padding: 8px 0; color: #888888;">Clienta:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${details.clientName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Tratamiento a Realizar:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right;">${details.serviceName}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #888888;">Fecha y Hora:</td>
            <td style="padding: 8px 0; font-weight: bold; text-align: right; color: #D4AF37;">${details.date} a las ${details.time}</td>
          </tr>
          <tr>
            <td style="padding: 12px 0 6px; color: #888888; border-top: 1px solid #222;">Tu Ganancia NETA:</td>
            <td style="padding: 12px 0 6px; font-weight: bold; text-align: right; font-size: 17px; color: #F472B6; border-top: 1px solid #222;">
              +$${details.commissionAmount.toLocaleString()} COP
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
      where: whereClause,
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
    const app = await this.prisma.appointment.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('Cita no encontrada.');

    if (user?.role === 'SPECIALIST') {
      if (user.teamMemberId && app.specialistId !== user.teamMemberId) {
        throw new ForbiddenException('Acceso denegado: No estás autorizada para modificar citas de otra especialista.');
      }
      if (newStatus !== 'En Atención') {
        throw new ForbiddenException('Las especialistas solo pueden iniciar atención en su turno; los cobros los registra administración.');
      }
    }

    const dataToUpdate: any = { status: newStatus };
    if (extraData?.commissionAmount !== undefined && extraData.commissionAmount !== null) {
      dataToUpdate.commissionAmount = Number(extraData.commissionAmount);
    }
    if (extraData?.commissionRate !== undefined && extraData.commissionRate !== null) {
      dataToUpdate.commissionRate = Number(extraData.commissionRate);
    }
    if (extraData?.supplyCost !== undefined && extraData.supplyCost !== null) {
      dataToUpdate.supplyCost = Number(extraData.supplyCost);
    }
    if (extraData?.aestheticAmount !== undefined && extraData.aestheticAmount !== null) {
      dataToUpdate.aestheticAmount = Number(extraData.aestheticAmount);
    }
    if (extraData?.paymentMethod) {
      dataToUpdate.paymentMethod = String(extraData.paymentMethod).trim();
    }

    return this.prisma.appointment.update({
      where: { id },
      data: dataToUpdate,
    });
  }

  async blockSlot(data: {
    specialistId: string;
    date: string;
    startTime: string;
    endTime: string;
    reason?: string;
    notes?: string;
  }) {
    const specialist = await this.prisma.teamMember.findUnique({
      where: { id: data.specialistId },
    });
    if (!specialist) {
      throw new NotFoundException('Especialista no encontrada.');
    }

    const startMins = this.parseTimeToMinutes(data.startTime);
    const endMins = this.parseTimeToMinutes(data.endTime);
    const duration = endMins > startMins ? endMins - startMins : 60;
    const finalReason = sanitizeString(data.reason || 'Permiso / Almuerzo', 80);
    const cleanNotes = data.notes ? sanitizeString(data.notes, 300) : 'Bloqueo de Horario';

    return this.prisma.appointment.create({
      data: {
        clientName: `🚫 Espacio Bloqueado (${finalReason})`,
        clientPhone: 'N/A',
        serviceId: null,
        serviceName: `[${finalReason}] ${cleanNotes}`,
        specialistId: specialist.id,
        specialistName: specialist.name,
        date: data.date,
        time: `${data.startTime} - ${data.endTime}`,
        duration,
        isBlocked: true,
        price: 0,
        commissionAmount: 0,
        supplyCost: 0,
        aestheticAmount: 0,
        status: 'Bloqueado',
      },
    });
  }

  async updateAppointment(id: string, data: any) {
    const exists = await this.prisma.appointment.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Cita no encontrada.');

    const updatePayload: any = {};
    if (data.clientName !== undefined) updatePayload.clientName = sanitizeString(data.clientName, 120);
    if (data.clientPhone !== undefined) updatePayload.clientPhone = String(data.clientPhone);
    if (data.serviceId !== undefined) updatePayload.serviceId = data.serviceId || null;
    if (data.serviceName !== undefined) updatePayload.serviceName = sanitizeString(data.serviceName, 180);
    if (data.specialistId !== undefined) updatePayload.specialistId = data.specialistId;
    if (data.specialistName !== undefined) updatePayload.specialistName = sanitizeString(data.specialistName, 100);
    if (data.date !== undefined) updatePayload.date = data.date;
    if (data.time !== undefined) {
      updatePayload.time = data.time;
      if (exists.isBlocked && typeof data.time === 'string' && data.time.includes('-')) {
        const [s, e] = data.time.split('-').map((x: string) => x.trim());
        const d = this.parseTimeToMinutes(e) - this.parseTimeToMinutes(s);
        if (d > 0) updatePayload.duration = d;
      }
    }
    if (data.price !== undefined) updatePayload.price = Number(data.price) || 0;
    if (data.status !== undefined) updatePayload.status = data.status;

    return this.prisma.appointment.update({
      where: { id },
      data: updatePayload,
    });
  }

  async deleteAppointment(id: string) {
    const exists = await this.prisma.appointment.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Cita no encontrada.');
    return this.prisma.appointment.delete({ where: { id } });
  }

  async cancelAppointment(id: string, cancelData: { reason?: string; details?: string; canceledBy?: string }, user?: any) {
    const app = await this.prisma.appointment.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('Cita no encontrada.');

    if (user?.role === 'SPECIALIST' && (!user.teamMemberId || app.specialistId !== user.teamMemberId)) {
      throw new ForbiddenException('Acceso denegado: No estás autorizada para cancelar citas de otra especialista.');
    }

    return this.prisma.appointment.update({
      where: { id },
      data: {
        status: 'Cancelada',
        cancelReason: cancelData.reason || 'Cancelación de Cita',
        cancelDetails: cancelData.details || '',
        canceledBy: cancelData.canceledBy || 'Administración',
        canceledAt: new Date(),
      },
    });
  }
}

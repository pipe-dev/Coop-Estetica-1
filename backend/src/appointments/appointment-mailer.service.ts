import { Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { escapeHtml } from '../common/utils/sanitizer';
import { PrismaService } from '../prisma/prisma.service';

export interface BookingDetails {
  clientName: string;
  clientPhone: string;
  clientEmail?: string | null;
  serviceName: string;
  specialistId: string;
  specialistName: string;
  specialistEmail?: string | null;
  date: string;
  time: string;
  price: number;
  commissionAmount: number;
}

/** Correos de una cita nueva. Solo salen si Gmail está configurado y nunca frenan la reserva. */
@Injectable()
export class AppointmentMailer {
  private readonly logger = new Logger(AppointmentMailer.name);
  private readonly transporter: nodemailer.Transporter | null;

  constructor(private readonly prisma: PrismaService) {
    const user = process.env.GMAIL_USER || process.env.MAIL_USER;
    const pass = process.env.GMAIL_APP_PASS || process.env.MAIL_PASS;
    this.transporter = user && pass ? nodemailer.createTransport({ service: 'gmail', auth: { user, pass } }) : null;
  }

  notifyBooking(details: BookingDetails): void {
    if (!this.transporter) return;
    this.sendAll(details).catch((err) => this.logger.warn(`No se enviaron los correos de la cita: ${err?.message || err}`));
  }

  /** Clienta, dueña, administradora y especialista asignada. */
  private async sendAll(details: BookingDetails) {
    const [config, specialistUser] = await Promise.all([
      this.prisma.businessConfig.findUnique({ where: { id: 'singleton' } }),
      details.specialistEmail
        ? null
        : this.prisma.user.findFirst({ where: { teamMemberId: details.specialistId }, select: { email: true } }),
    ]);
    const ownerEmail = config?.ownerEmail?.trim() || '';
    const adminEmail = config?.adminEmail?.trim() || '';
    const specialistEmail = details.specialistEmail || specialistUser?.email;

    const mails: Promise<unknown>[] = [];
    if (details.clientEmail) {
      mails.push(
        this.sendClientConfirmationEmail(details.clientEmail, {
          ...details,
          address: config?.address?.trim() || '',
          phone: config?.whatsappNumber?.trim() || '',
        }),
      );
    }
    if (ownerEmail.includes('@')) mails.push(this.sendOwnerNotificationEmail(ownerEmail, details));
    if (adminEmail.includes('@') && adminEmail !== ownerEmail) mails.push(this.sendAdminNotificationEmail(adminEmail, details));
    if (specialistEmail) mails.push(this.sendSpecialistNotificationEmail(specialistEmail, details));

    const results = await Promise.allSettled(mails);
    for (const result of results) {
      if (result.status === 'rejected') this.logger.warn(`Correo de cita no enviado: ${result.reason?.message || result.reason}`);
    }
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
}

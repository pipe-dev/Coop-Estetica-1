import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TtlCache } from '../common/utils/ttl-cache';
import { OperationsService, Tx } from '../common/operations.service';
import { PinService } from '../common/pin.service';
import { Actor } from '../common/actor';
import { sanitizeString } from '../common/utils/sanitizer';
import { addDays, loadSchedule, validateSchedule } from '../appointments/schedule';
import { getTodayBogotaStr, assertDateStr } from '../common/utils/bogota-date';

const PIN_FIELDS: Array<{
  field: 'masterPin' | 'servicesAdminPin' | 'productsAdminPin' | 'specialistPin';
  hashField: 'masterPinHash' | 'servicesAdminPinHash' | 'productsAdminPinHash' | 'specialistPinHash';
  label: string;
}> = [
  { field: 'masterPin', hashField: 'masterPinHash', label: 'PIN Maestro' },
  { field: 'servicesAdminPin', hashField: 'servicesAdminPinHash', label: 'PIN de administración de servicios' },
  { field: 'productsAdminPin', hashField: 'productsAdminPinHash', label: 'PIN de administración de productos' },
  { field: 'specialistPin', hashField: 'specialistPinHash', label: 'PIN de especialistas' },
];

const TEXT_FIELDS = [
  'businessName',
  'whatsappNumber',
  'sponsorWhatsapp',
  'phone',
  'ownerEmail',
  'adminEmail',
  'address',
  'openingHours',
  'instagramUrl',
  'tiktokUrl',
  'facebookUrl',
  'promoBanner',
];

@Injectable()
export class ConfigNegocioService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ops: OperationsService,
    private readonly pins: PinService,
  ) {}

  // Singleflight + stale-on-error cache in RAM (TTL: 60s)
  private readonly cache = new TtlCache(60 * 1000);
  private invalidateCache() {
    this.cache.invalidate();
  }

  // ----------------------------------------------------
  // CONFIGURACIÓN GENERAL DEL NEGOCIO (PÚBLICA - CERO FUGA DE CLAVES)
  // ----------------------------------------------------
  async getPublicConfig() {
    return this.cache.getOrSet('config:public', async () => {
      let config = await this.prisma.businessConfig.findUnique({
        where: { id: 'singleton' },
      });

      if (!config) {
        config = await this.prisma.businessConfig.create({
          data: { id: 'singleton' },
        });
      }

      // Exponer ÚNICAMENTE datos comerciales públicos. Cero PINs, cero hashes, cero correos privados.
      return {
        id: config.id,
        businessName: config.businessName,
        whatsappNumber: config.whatsappNumber,
        sponsorWhatsapp: config.sponsorWhatsapp || '',
        phone: config.phone,
        address: config.address,
        openingHours: config.openingHours,
        instagramUrl: config.instagramUrl,
        tiktokUrl: config.tiktokUrl,
        facebookUrl: config.facebookUrl,
        promoBanner: config.promoBanner,
        openMinute: config.openMinute,
        closeMinute: config.closeMinute,
        updatedAt: config.updatedAt,
      };
    });
  }

  // ----------------------------------------------------
  // CONFIGURACIÓN ADMINISTRATIVA (PROTEGIDA)
  // ----------------------------------------------------
  async getAdminConfig() {
    const config = await this.prisma.businessConfig.findUnique({
      where: { id: 'singleton' },
    });
    if (!config) throw new NotFoundException('Configuración del negocio no encontrada.');

    // CERO FUGA DE CLAVES: omitir todos los PINs y hashes. Solo decir si cada uno está asignado.
    return {
      id: config.id,
      businessName: config.businessName,
      whatsappNumber: config.whatsappNumber,
      sponsorWhatsapp: config.sponsorWhatsapp || '',
      phone: config.phone,
      ownerEmail: config.ownerEmail,
      adminEmail: config.adminEmail,
      address: config.address,
      openingHours: config.openingHours,
      instagramUrl: config.instagramUrl,
      tiktokUrl: config.tiktokUrl,
      facebookUrl: config.facebookUrl,
      promoBanner: config.promoBanner,
      openMinute: config.openMinute,
      closeMinute: config.closeMinute,
      slotStep: config.slotStep,
      minNoticeMinutes: config.minNoticeMinutes,
      maxAdvanceDays: config.maxAdvanceDays,
      updatedAt: config.updatedAt,
      // Estado de cada PIN: true si ya hay uno asignado, false si nadie lo abre hasta que la Propietaria lo ponga.
      pinStatus: {
        master: Boolean(config.masterPinHash),
        services: Boolean(config.servicesAdminPinHash),
        products: Boolean(config.productsAdminPinHash),
        specialist: Boolean(config.specialistPinHash),
        telemetry: Boolean(config.telemetryPinHash),
      },
    };
  }

  /** Cambia cualquier campo de configuración. Solo OWNER. Los PINs cambian con el PIN Maestro actual (salvo recuperación). */
  async updateConfig(data: any, actor: Actor) {
    this.invalidateCache();
    const rawData = data || {};

    const cleanData: Record<string, any> = {};
    for (const key of TEXT_FIELDS) {
      if (rawData[key] !== undefined && rawData[key] !== null) {
        cleanData[key] = key === 'sponsorWhatsapp'
          ? String(rawData[key]).replace(/\D/g, '').slice(0, 15)
          : String(rawData[key]).trim();
      }
    }

    // Horario de reservas: se valida junto y se guarda solo lo que cambia.
    const scheduleKeys = ['openMinute', 'closeMinute', 'slotStep', 'minNoticeMinutes', 'maxAdvanceDays'] as const;
    const scheduleTouched = scheduleKeys.filter((k) => rawData[k] !== undefined && rawData[k] !== null && rawData[k] !== '');
    if (scheduleTouched.length > 0) {
      const next = validateSchedule(rawData, await loadSchedule(this.prisma));
      for (const k of scheduleTouched) cleanData[k] = next[k];
    }

    // Telemetry PIN no requiere el PIN Maestro: es un acceso de solo lectura separado.
    const telemetryPin = rawData.telemetryPin;
    if (telemetryPin !== undefined && telemetryPin !== null && String(telemetryPin).trim() !== '') {
      const cleanTelPin = String(telemetryPin).trim();
      if (!/^\d{4,8}$/.test(cleanTelPin)) {
        throw new BadRequestException('El PIN de telemetría debe tener entre 4 y 8 dígitos numéricos.');
      }
      cleanData.telemetryPinHash = await this.pins.hash(cleanTelPin);
    }

    // Cambio de PIN compartido (maestro o de rol): exige el PIN Maestro actual.
    const sharedPins = PIN_FIELDS.filter(({ field }) => rawData[field] !== undefined && rawData[field] !== null);
    for (const { field, hashField, label } of sharedPins) {
      const cleanPin = String(rawData[field]).trim();
      if (!/^\d{6}$/.test(cleanPin)) {
        throw new BadRequestException(`El ${label} debe tener exactamente 6 dígitos numéricos.`);
      }
      const problem = this.pins.weakness(cleanPin);
      if (problem) {
        throw new BadRequestException(`Elige otro número para el ${label}: ese ${problem}.`);
      }
      await this.pins.assertUnused(cleanPin, { field: hashField as any });
      cleanData[hashField] = await this.pins.hash(cleanPin);
    }

    const update: Record<string, any> = { ...cleanData };
    const pinChanges = sharedPins.map(({ field, label }) => ({ field, label, pin: String(rawData[field]).trim() }));

    const result = await this.prisma.businessConfig.upsert({
      where: { id: 'singleton' },
      update,
      create: { id: 'singleton', ...cleanData },
    });

    // Auditoría del cambio de configuración y de PINs (sin el valor del PIN, solo que cambió).
    const details: Record<string, unknown> = {};
    if (Object.keys(cleanData).some((k) => TEXT_FIELDS.includes(k))) {
      details.campos = Object.keys(cleanData).filter((k) => TEXT_FIELDS.includes(k));
    }
    for (const k of scheduleTouched) details[k] = cleanData[k];
    for (const { field, label } of pinChanges) {
      details[field] = `PIN cambiado`;
    }
    await this.ops.audit(
      this.prisma,
      actor,
      'CONFIGURACION_CAMBIADA',
      `Actualizó la configuración del negocio${pinChanges.length ? `, incluyendo ${pinChanges.map((p) => p.label).join(', ')}` : ''}`,
      details,
    );

    return result;
  }

  // ----------------------------------------------------
  // PLANES DE MEMBRESÍA VIP
  // ----------------------------------------------------
  async getAllMemberships(onlyActive = true) {
    const cacheKey = onlyActive ? 'memberships:active' : 'memberships:all';
    return this.cache.getOrSet(cacheKey, () =>
      this.prisma.membership.findMany({
        where: onlyActive ? { active: true } : {},
        orderBy: { price: 'asc' },
      }),
    );
  }

  async createMembership(data: { name: string; price: number; popular?: boolean; color?: string; features: string[] }) {
    this.invalidateCache();
    return this.prisma.membership.create({
      data: {
        name: data.name,
        price: data.price,
        popular: data.popular ?? false,
        color: data.color ?? '#D4AF37',
        features: data.features || [],
      },
    });
  }

  async updateMembership(id: string, data: any) {
    this.invalidateCache();
    return this.prisma.membership.update({ where: { id }, data });
  }

  async deleteMembership(id: string) {
    this.invalidateCache();
    return this.prisma.membership.delete({ where: { id } });
  }

  // ----------------------------------------------------
  // DÍAS DE CIERRE, FESTIVOS & VACACIONES
  // ----------------------------------------------------
  async getAllClosedDates() {
    return this.cache.getOrSet('closedDates:all', () =>
      this.prisma.closedDate.findMany({ orderBy: { date: 'asc' } }),
    );
  }

  // ----------------------------------------------------
  // HORARIO DE RESERVAS (dueña y administración de servicios)
  // ----------------------------------------------------
  async getSchedule() {
    return loadSchedule(this.prisma);
  }

  async updateSchedule(data: any, actor: Actor) {
    const current = await loadSchedule(this.prisma);
    const next = validateSchedule(data || {}, current);
    const changed = (Object.keys(next) as Array<keyof typeof next>).filter((k) => next[k] !== current[k]);
    if (changed.length === 0) return next;
    await this.ops.run(actor, 'config.horario', async (tx) => {
      await tx.businessConfig.upsert({ where: { id: 'singleton' }, update: next, create: { id: 'singleton', ...next } });
      await this.ops.audit(
        tx,
        actor,
        'HORARIO_RESERVAS_CAMBIADO',
        `Cambió el horario de reservas: ${changed.map((k) => `${k} ${current[k]} → ${next[k]}`).join('; ')}`,
        { antes: current, ahora: next },
      );
    });
    this.invalidateCache();
    return next;
  }

  /** Cuántas citas (sin cancelar) ya hay en un rango de fechas: se avisa para que se muevan o se anulen. */
  private countBookings(from: string, to: string) {
    return this.prisma.appointment.count({
      where: { date: { gte: from, lte: to }, deletedAt: null, isBlocked: false, status: { in: ['Reservada', 'En Atención'] } },
    });
  }

  async createClosedDate(data: { date: string; reason: string; type?: string }, actor?: Actor) {
    const date = assertDateStr(data?.date, 'La fecha de cierre');
    if (date < getTodayBogotaStr()) throw new BadRequestException('No se puede cerrar una fecha que ya pasó.');
    if (date > addDays(getTodayBogotaStr(), 800)) throw new BadRequestException('Esa fecha está demasiado lejos.');
    const reason = sanitizeString(data?.reason, 120) || 'Cierre';
    const type = sanitizeString(data?.type, 40) || 'Festivo';
    const affectedAppointments = await this.countBookings(date, date);
    const saved = await this.ops.run(actor || { id: 'sistema', name: 'Sistema', role: 'SYSTEM' }, 'config.cerrar-fecha', async (tx) => {
      const row = await tx.closedDate.upsert({ where: { date }, update: { reason, type }, create: { date, reason, type } });
      await this.ops.audit(tx, actor || null, 'FECHA_CERRADA', `Cerró el ${date} para reservas: ${reason}`, { fecha: date, citasAfectadas: affectedAppointments });
      return row;
    });
    this.invalidateCache();
    return { ...saved, affectedAppointments };
  }

  async deleteClosedDate(id: string, actor?: Actor) {
    const row = await this.prisma.closedDate.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Esa fecha cerrada ya no existe.');
    const removed = await this.ops.run(actor || { id: 'sistema', name: 'Sistema', role: 'SYSTEM' }, `config.abrir-fecha:${id}`, async (tx) => {
      const gone = await tx.closedDate.delete({ where: { id } });
      await this.ops.audit(tx, actor || null, 'FECHA_ABIERTA', `Volvió a abrir el ${row.date} para reservas`, { fecha: row.date });
      return gone;
    });
    this.invalidateCache();
    return removed;
  }
  // ----------------------------------------------------
  // ANUNCIOS & PROMOCIONES WEB (ADMIN PRODUCTOS / DUEÑA)
  // ----------------------------------------------------
  async getAllAnnouncements(onlyActive = true) {
    const fetchAnnouncements = () =>
      this.prisma.announcement.findMany({
        where: onlyActive ? { active: true } : {},
        orderBy: { createdAt: 'desc' },
      });
    if (!onlyActive) return fetchAnnouncements();
    return this.cache.getOrSet('announcements:active', fetchAnnouncements);
  }

  async createAnnouncement(data: { title: string; description: string; image?: string; linkUrl?: string; date?: string }) {
    this.invalidateCache();
    return this.prisma.announcement.create({
      data: {
        title: String(data.title || '').trim(),
        description: String(data.description || '').trim(),
        image: data.image || null,
        linkUrl: data.linkUrl || null,
        date: data.date || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }),
        active: true,
      },
    });
  }

  async toggleAnnouncement(id: string) {
    this.invalidateCache();
    const current = await this.prisma.announcement.findUnique({ where: { id } });
    if (!current) return null;
    return this.prisma.announcement.update({ where: { id }, data: { active: !current.active } });
  }

  async deleteAnnouncement(id: string) {
    this.invalidateCache();
    return this.prisma.announcement.delete({ where: { id } });
  }
}

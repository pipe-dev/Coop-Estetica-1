import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import * as bcrypt from 'bcryptjs';
import { TtlCache } from '../common/utils/ttl-cache';

@Injectable()
export class ConfigNegocioService {
  constructor(private prisma: PrismaService) {}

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
        updatedAt: config.updatedAt,
      };
    });
  }

  // ----------------------------------------------------
  // CONFIGURACIÓN GENERAL DEL NEGOCIO (ADMINISTRATIVA - PROTEGIDA)
  // ----------------------------------------------------
  async getAdminConfig() {
    let config = await this.prisma.businessConfig.findUnique({
      where: { id: 'singleton' },
    });

    if (!config) {
      config = await this.prisma.businessConfig.create({
        data: { id: 'singleton' },
      });
    }

    // CERO FUGA DE CLAVES: omitir todos los PINs y hashes incluso en respuesta admin
    const {
      masterPin,
      masterPinHash,
      adminPin,
      adminPinHash,
      servicesAdminPin,
      servicesAdminPinHash,
      productsAdminPin,
      productsAdminPinHash,
      specialistPin,
      specialistPinHash,
      telemetryPin,
      telemetryPinHash,
      ...adminData
    } = config;
    void masterPin;
    void masterPinHash;
    void adminPin;
    void adminPinHash;
    void servicesAdminPin;
    void servicesAdminPinHash;
    void productsAdminPin;
    void productsAdminPinHash;
    void specialistPin;
    void specialistPinHash;
    void telemetryPin;
    void telemetryPinHash;
    return adminData;
  }

  async updateConfig(data: any) {
    this.invalidateCache();
    // Sanitización: prevenir inyección o manipulación directa de hash / campos desconocidos
    const {
      id,
      masterPinHash,
      createdAt,
      updatedAt,
      ...rawData
    } = data || {};
    void id;
    void masterPinHash;
    void createdAt;
    void updatedAt;

    const cleanData: Record<string, any> = {};
    const allowedTextFields = [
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
    for (const key of allowedTextFields) {
      if (rawData[key] !== undefined && rawData[key] !== null) {
        cleanData[key] = key === 'sponsorWhatsapp'
          ? String(rawData[key]).replace(/\D/g, '').slice(0, 15)
          : String(rawData[key]).trim();
      }
    }

    const pinFields = [
      { field: 'masterPin', hashField: 'masterPinHash' },
      { field: 'adminPin', hashField: 'adminPinHash' },
      { field: 'servicesAdminPin', hashField: 'servicesAdminPinHash' },
      { field: 'productsAdminPin', hashField: 'productsAdminPinHash' },
      { field: 'specialistPin', hashField: 'specialistPinHash' },
    ];
    for (const { field, hashField } of pinFields) {
      if (rawData[field] !== undefined && rawData[field] !== null && String(rawData[field]).trim() !== '') {
        const cleanPin = String(rawData[field]).trim();
        if (!/^\d{6}$/.test(cleanPin)) {
          throw new Error(`El campo ${field} debe tener exactamente 6 dígitos numéricos.`);
        }
        // Solo se guarda el hash Bcrypt; nunca el texto plano.
        cleanData[hashField] = await bcrypt.hash(cleanPin, 10);
      }
    }
    if (rawData.telemetryPin !== undefined && rawData.telemetryPin !== null && String(rawData.telemetryPin).trim() !== '') {
      const cleanTelPin = String(rawData.telemetryPin).trim();
      if (!/^\d{4,8}$/.test(cleanTelPin)) {
        throw new Error('El PIN de telemetría debe tener entre 4 y 8 dígitos numéricos.');
      }
      cleanData.telemetryPinHash = await bcrypt.hash(cleanTelPin, 10);
    }

    return this.prisma.businessConfig.upsert({
      where: { id: 'singleton' },
      update: cleanData,
      create: { id: 'singleton', ...cleanData },
    });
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

  async createMembership(data: {
    name: string;
    price: number;
    popular?: boolean;
    color?: string;
    features: string[];
  }) {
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
    return this.prisma.membership.update({
      where: { id },
      data,
    });
  }

  async deleteMembership(id: string) {
    this.invalidateCache();
    return this.prisma.membership.delete({
      where: { id },
    });
  }

  // ----------------------------------------------------
  // DÍAS DE CIERRE, FESTIVOS & VACACIONES
  // ----------------------------------------------------
  async getAllClosedDates() {
    return this.cache.getOrSet('closedDates:all', () =>
      this.prisma.closedDate.findMany({
        orderBy: { date: 'asc' },
      }),
    );
  }

  async createClosedDate(data: { date: string; reason: string; type?: string }) {
    this.invalidateCache();
    return this.prisma.closedDate.upsert({
      where: { date: data.date },
      update: {
        reason: data.reason,
        type: data.type || 'Festivo',
      },
      create: {
        date: data.date,
        reason: data.reason,
        type: data.type || 'Festivo',
      },
    });
  }

  async deleteClosedDate(id: string) {
    this.invalidateCache();
    return this.prisma.closedDate.delete({
      where: { id },
    });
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

    if (!onlyActive) {
      return fetchAnnouncements();
    }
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
    return this.prisma.announcement.update({
      where: { id },
      data: { active: !current.active },
    });
  }

  async deleteAnnouncement(id: string) {
    this.invalidateCache();
    return this.prisma.announcement.delete({ where: { id } });
  }
}

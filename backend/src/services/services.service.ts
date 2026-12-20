import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TtlCache } from '../common/utils/ttl-cache';
import { sanitizeString } from '../common/utils/sanitizer';
import { toCOP } from '../common/utils/money';
import { OperationsService } from '../common/operations.service';
import { Actor } from '../common/actor';

const sys = (a?: Actor): Actor => a || { id: 'sistema', name: 'Sistema', role: 'SYSTEM' } as any;

@Injectable()
export class ServicesService {
  constructor(private readonly prisma: PrismaService, private readonly ops: OperationsService) {}

  // Singleflight + stale-on-error cache in RAM (TTL: 60s)
  private readonly cache = new TtlCache(60 * 1000);

  private invalidateCache() {
    this.cache.invalidate();
  }

  private parseDurationMinutes(raw: unknown): number {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.min(Math.max(Math.round(raw), 5), 600);
    }
    if (typeof raw === 'string') {
      const parsed = parseInt(raw.replace(/[^\d]/g, ''), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.min(Math.max(parsed, 5), 600);
      }
    }
    return 60;
  }

  // ----------------------------------------------------
  // CATEGORÍAS
  // ----------------------------------------------------
  async getAllCategories(includeInactive = false) {
    const fetchCategories = () =>
      this.prisma.serviceCategory.findMany({
        where: includeInactive ? { deletedAt: null } : { active: true, deletedAt: null },
        include: {
          services: {
            where: includeInactive ? { deletedAt: null } : { active: true, deletedAt: null },
            orderBy: { name: 'asc' },
          },
        },
        orderBy: { order: 'asc' },
      });

    if (includeInactive) {
      return fetchCategories();
    }
    return this.cache.getOrSet('services:categories:public', fetchCategories);
  }

  async createCategory(data: { name: string; description?: string; image?: string; order?: number }) {
    const cleanName = sanitizeString(data?.name, 100);
    if (!cleanName) throw new BadRequestException('Nombre de categoría requerido.');
    const created = await this.prisma.serviceCategory.create({
      data: {
        name: cleanName,
        description: sanitizeString(data.description || '', 400),
        image: data.image || '',
        order: Number(data.order) || 0,
        active: true,
      },
    });
    this.invalidateCache();
    return created;
  }

  async updateCategory(id: string, data: { name?: string; description?: string; image?: string; order?: number; active?: boolean }) {
    const exists = await this.prisma.serviceCategory.findUnique({ where: { id } });
    if (!exists) throw new NotFoundException('Categoría no encontrada.');

    const updateData: any = {};
    if (data.name !== undefined) updateData.name = sanitizeString(data.name, 100);
    if (data.description !== undefined) updateData.description = sanitizeString(data.description, 400);
    if (data.image !== undefined) updateData.image = data.image;
    if (data.order !== undefined) updateData.order = Number(data.order) || 0;
    if (data.active !== undefined) updateData.active = Boolean(data.active);

    const updated = await this.prisma.serviceCategory.update({
      where: { id },
      data: updateData,
    });
    this.invalidateCache();
    return updated;
  }

  async deleteCategory(id: string, actor?: Actor) {
    const cat = await this.prisma.serviceCategory.findFirst({ where: { id, deletedAt: null } });
    if (!cat) throw new NotFoundException('Categoría no encontrada.');
    const deleted = await this.ops.run(sys(actor), `categorias.eliminar:${id}`, async (tx) => {
      const now = new Date();
      await tx.service.updateMany({ where: { categoryId: id, deletedAt: null }, data: { deletedAt: now, active: false } });
      const c = await tx.serviceCategory.update({ where: { id }, data: { deletedAt: now, active: false } });
      await this.ops.audit(tx, actor, 'CATEGORIA_ELIMINADA', `Eliminó la categoría ${cat.name} y sus servicios`, { categoriaId: id });
      return c;
    });
    this.invalidateCache();
    return deleted;
  }

  // ----------------------------------------------------
  // SERVICIOS
  // ----------------------------------------------------
  async getAllServices(includeInactive = false) {
    const fetchServices = () =>
      this.prisma.service.findMany({
        where: includeInactive ? { deletedAt: null } : { active: true, deletedAt: null },
        include: {
          category: {
            select: { id: true, name: true },
          },
        },
        orderBy: { name: 'asc' },
      });

    if (includeInactive) {
      return fetchServices();
    }
    return this.cache.getOrSet('services:list:public', fetchServices);
  }

  async getServiceById(id: string) {
    const service = await this.prisma.service.findUnique({
      where: { id },
      include: { category: true },
    });
    if (!service) throw new NotFoundException('Servicio no encontrado.');
    return service;
  }

  async createService(data: {
    name: string;
    categoryId: string;
    price: number;
    duration: number | string;
    description?: string;
    includes?: string;
    image?: string;
    supplyCost?: number;
  }, actor?: Actor) {
    const parsedPrice = Number(data.price);
    const parsedSupply = data.supplyCost !== undefined ? Number(data.supplyCost) : 0;
    if (!data.name || !Number.isFinite(parsedPrice) || parsedPrice < 0 || !Number.isFinite(parsedSupply) || parsedSupply < 0) {
      throw new BadRequestException('Nombre válido, precio (>=0) e insumos (>=0) son obligatorios.');
    }
    const created = await this.ops.run(actor || { id: 'sistema', name: 'Sistema', role: 'SYSTEM' }, 'servicios.crear', async (tx) => {
      const svc = await tx.service.create({
        data: {
          name: sanitizeString(data.name, 120),
          categoryId: data.categoryId,
          price: Math.round(parsedPrice),
          duration: this.parseDurationMinutes(data.duration),
          description: sanitizeString(data.description || '', 500),
          includes: sanitizeString(data.includes || '', 400),
          image: data.image || '',
          supplyCost: Math.round(parsedSupply),
          active: true,
        },
      });
      await this.ops.audit(tx, actor, 'SERVICIO_CREADO', `Creó el servicio ${svc.name} por ${toCOP(parsedPrice)}`, {
        servicioId: svc.id,
        precio: parsedPrice,
        categoriaId: data.categoryId,
      });
      return svc;
    });
    this.invalidateCache();
    return created;
  }

  async updateService(
    id: string,
    data: {
      name?: string;
      categoryId?: string;
      price?: number;
      duration?: number | string;
      description?: string;
      includes?: string;
      image?: string;
      supplyCost?: number;
      active?: boolean;
    },
    actor?: Actor,
  ) {
    const exists = await this.prisma.service.findFirst({ where: { id, deletedAt: null } });
    if (!exists) throw new NotFoundException('Servicio no encontrado.');

    const updateData: any = {};
    if (data.name !== undefined) updateData.name = sanitizeString(data.name, 120);
    if (data.categoryId !== undefined) updateData.categoryId = data.categoryId;
    if (data.price !== undefined) {
      const p = Number(data.price);
      if (!Number.isFinite(p) || p < 0) throw new BadRequestException('Precio de servicio inválido.');
      updateData.price = Math.round(p);
    }
    if (data.duration !== undefined) {
      updateData.duration = this.parseDurationMinutes(data.duration);
    }
    if (data.supplyCost !== undefined) {
      const sc = Number(data.supplyCost);
      if (!Number.isFinite(sc) || sc < 0) throw new BadRequestException('Costo de insumos inválido.');
      updateData.supplyCost = Math.round(sc);
    }
    if (data.description !== undefined) updateData.description = sanitizeString(data.description, 500);
    if (data.includes !== undefined) updateData.includes = sanitizeString(data.includes, 400);
    if (data.image !== undefined) updateData.image = data.image;
    if (data.active !== undefined) updateData.active = Boolean(data.active);

    const updated = await this.ops.run(sys(actor), `servicios.editar:${id}`, async (tx) => {
      const svc = await tx.service.update({ where: { id }, data: updateData });
      const ch: string[] = [];
      if (updateData.price !== undefined && updateData.price !== exists.price) ch.push(`precio: ${toCOP(exists.price)} → ${toCOP(updateData.price)}`);
      if (updateData.supplyCost !== undefined && updateData.supplyCost !== exists.supplyCost) ch.push(`insumos: ${toCOP(exists.supplyCost)} → ${toCOP(updateData.supplyCost)}`);
      if (updateData.name !== undefined && updateData.name !== exists.name) ch.push(`nombre: ${exists.name} → ${updateData.name}`);
      if (updateData.active !== undefined && updateData.active !== exists.active) ch.push(updateData.active ? 'activado' : 'desactivado');
      await this.ops.audit(tx, actor, 'SERVICIO_EDITADO', `Editó el servicio ${exists.name}${ch.length ? ': ' + ch.join('; ') : ''}`, { servicioId: id });
      return svc;
    });
    this.invalidateCache();
    return updated;
  }

  async toggleServiceActive(id: string, actor?: Actor) {
    const service = await this.getServiceById(id);
    const updated = await this.ops.run(sys(actor), `servicios.activar:${id}`, async (tx) => {
      const svc = await tx.service.update({ where: { id }, data: { active: !service.active } });
      await this.ops.audit(tx, actor, 'SERVICIO_EDITADO', `{service.active ? 'Desactivó' : 'Activó'} el servicio ${service.name}`, { servicioId: id });
      return svc;
    });
    this.invalidateCache();
    return updated;
  }

  async deleteService(id: string, actor?: Actor) {
    const svc0 = await this.getServiceById(id);
    const deleted = await this.ops.run(sys(actor), `servicios.eliminar:${id}`, async (tx) => {
      const svc = await tx.service.update({ where: { id }, data: { deletedAt: new Date(), active: false } });
      await this.ops.audit(tx, actor, 'SERVICIO_ELIMINADO', `Eliminó el servicio ${svc0.name}`, { servicioId: id });
      return svc;
    });
    this.invalidateCache();
    return deleted;
  }
}

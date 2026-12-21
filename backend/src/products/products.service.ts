import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TtlCache } from '../common/utils/ttl-cache';
import { sanitizeString } from '../common/utils/sanitizer';
import { CashService } from '../cash/cash.service';
import { CATEGORY } from '../cash/ledger';
import { OperationsService } from '../common/operations.service';
import { Actor } from '../common/actor';
import { toCOP } from '../common/utils/money';

const SYS: any = { id: 'sistema', name: 'Sistema', role: 'SYSTEM' };

@Injectable()
export class ProductsService {
  constructor(private prisma: PrismaService, private readonly cash: CashService, private readonly ops: OperationsService) {}

  // Singleflight + stale-on-error cache in RAM (TTL: 60s)
  private readonly cache = new TtlCache(60 * 1000);

  private invalidateCache() {
    this.cache.invalidate();
  }

  private runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const p = this.prisma as any;
    if (typeof p.$transaction === 'function') {
      return p.$transaction(fn, { isolationLevel: 'Serializable' });
    }
    return fn(p);
  }

  private assertNonNegativeNumber(val: unknown, label: string): number {
    const num = Math.round(Number(val));
    if (!Number.isFinite(num) || num < 0) {
      throw new BadRequestException(`${label} debe ser un número válido mayor o igual a 0.`);
    }
    return num;
  }

  normalizeProductImageUrl(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';

    if (/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\//i.test(trimmed)) {
      throw new BadRequestException(
        'Pegaste un enlace de carpeta de Google Drive. Usa enlaces individuales de cada imagen (/file/d/...) o descarga las fotos para subirlas por lote.',
      );
    }

    const driveMatch = trimmed.match(
      /https?:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/|open\?[^#]*\bid=|uc\?[^#]*\bid=|thumbnail\?[^#]*\bid=)([-\w]{20,})/i,
    );
    if (driveMatch?.[1]) {
      return `https://drive.google.com/thumbnail?id=${driveMatch[1]}&sz=w1000`;
    }

    return trimmed.slice(0, 2000);
  }

  async getAllPublic() {
    return this.cache.getOrSet('products:public', () =>
      this.prisma.product.findMany({
        where: { active: true, deletedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  async getAllAdmin() {
    return this.prisma.product.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getById(id: string) {
    const product = await this.prisma.product.findUnique({ where: { id } });
    if (!product) throw new NotFoundException('Producto no encontrado.');
    return product;
  }

  async create(data: {
    name: string;
    brand?: string;
    category: string;
    price: number;
    salePrice?: number;
    stock: number;
    description?: string;
    image?: string;
    featured?: boolean;
  }, actor?: Actor) {
    const name = sanitizeString(data.name || '', 120);
    if (name.length < 2) {
      throw new BadRequestException('El nombre del producto debe tener al menos 2 caracteres.');
    }
    const category = sanitizeString(data.category || '', 80);
    if (!category) {
      throw new BadRequestException('La categoría del producto es obligatoria.');
    }
    const price = this.assertNonNegativeNumber(data.price, 'El precio');
    let salePrice: number | null = null;
    if (data.salePrice !== undefined && data.salePrice !== null && data.salePrice !== ('' as any)) {
      salePrice = this.assertNonNegativeNumber(data.salePrice, 'El precio de oferta');
      if (salePrice > price) {
        throw new BadRequestException('El precio de oferta no puede superar al precio regular.');
      }
    }
    const stock = Math.floor(this.assertNonNegativeNumber(data.stock ?? 0, 'El inventario'));
    const image = this.normalizeProductImageUrl(data.image);
    const requestedActive = (data as any).active !== undefined ? Boolean((data as any).active) : true;
    const isActive = requestedActive && price > 0;

    const created = await this.ops.run(actor || SYS, 'productos.crear', async (tx) => {
      const p = await tx.product.create({ data: {
        name,
        brand: sanitizeString(data.brand || 'Catheryne Ríos Luxury', 80),
        category,
        price,
        salePrice,
        stock,
        description: sanitizeString(data.description || '', 800),
        image,
        featured: Boolean(data.featured),
        status: stock > 0 ? 'Disponible' : 'Agotado',
        active: isActive,
      } });
      await this.ops.audit(tx, actor, 'PRODUCTO_CREADO', `Creo el producto ${p.name} (${toCOP(p.price)}, inventario ${p.stock})`, { productoId: p.id });
      return p;
    });
    this.invalidateCache();
    return created;
  }

  async bulkCreateDrafts(data: {
    items: Array<{
      name?: string;
      brand?: string;
      category?: string;
      price?: number;
      stock?: number;
      description?: string;
      image: string;
      active?: boolean;
    }>;
  }) {
    const items = Array.isArray(data?.items) ? data.items : [];
    if (items.length === 0) {
      throw new BadRequestException('Debes enviar al menos un producto o imagen para crear borradores.');
    }
    if (items.length > 60) {
      throw new BadRequestException('Máximo 60 productos por lote para mantener la carga rápida y segura.');
    }

    const prepared = items.map((item, idx) => {
      const image = this.normalizeProductImageUrl(item?.image);
      if (!image) {
        throw new BadRequestException(`El elemento #${idx + 1} no tiene una imagen o enlace válido.`);
      }

      const cleanName = sanitizeString(item?.name || '', 120);
      const name = cleanName.length >= 2 ? cleanName : `Borrador por nombrar #${idx + 1}`;
      const category = sanitizeString(item?.category || 'facial', 80) || 'facial';
      const brand = sanitizeString(item?.brand || 'Catheryne Ríos Luxury', 80) || 'Catheryne Ríos Luxury';
      const price =
        item?.price !== undefined && item?.price !== null && item?.price !== ('' as any)
          ? this.assertNonNegativeNumber(item.price, `El precio del elemento #${idx + 1}`)
          : 0;
      const stock =
        item?.stock !== undefined && item?.stock !== null && item?.stock !== ('' as any)
          ? Math.floor(this.assertNonNegativeNumber(item.stock, `El inventario del elemento #${idx + 1}`))
          : 0;
      const active = Boolean(item?.active) && price > 0;

      return {
        name,
        brand,
        category,
        price,
        salePrice: null,
        stock,
        description: sanitizeString(item?.description || '', 800),
        image,
        featured: false,
        status: stock > 0 ? 'Disponible' : 'Agotado',
        active,
      };
    });

    // Una sola consulta (atómica por naturaleza) en vez de 60 inserts en serie
    const created = await this.prisma.product.createManyAndReturn({ data: prepared });

    this.invalidateCache();
    return { createdCount: created.length, products: created };
  }

  async update(id: string, data: any, actor?: Actor) {
    const exists = await this.prisma.product.findFirst({ where: { id, deletedAt: null } });
    if (!exists) throw new NotFoundException('Producto no encontrado.');

    const payload: any = {};
    if (data.name !== undefined) {
      const cleanName = sanitizeString(data.name, 120);
      if (cleanName.length < 2) throw new BadRequestException('El nombre del producto es muy corto.');
      payload.name = cleanName;
    }
    if (data.brand !== undefined) payload.brand = sanitizeString(data.brand, 80);
    if (data.category !== undefined) payload.category = sanitizeString(data.category, 80);
    if (data.description !== undefined) payload.description = sanitizeString(data.description, 800);
    if (data.image !== undefined) payload.image = this.normalizeProductImageUrl(data.image);
    if (data.featured !== undefined) payload.featured = Boolean(data.featured);
    if (data.active !== undefined) payload.active = Boolean(data.active);

    const effectivePrice = data.price !== undefined
      ? this.assertNonNegativeNumber(data.price, 'El precio')
      : exists.price;
    if (data.price !== undefined) payload.price = effectivePrice;
    if (payload.active === true && Number(effectivePrice) <= 0) {
      throw new BadRequestException('Asigna un precio mayor a $0 antes de activar este producto en la tienda.');
    }

    if (data.salePrice !== undefined) {
      if (data.salePrice === null || data.salePrice === '') {
        payload.salePrice = null;
      } else {
        const sp = this.assertNonNegativeNumber(data.salePrice, 'El precio de oferta');
        if (sp > effectivePrice) {
          throw new BadRequestException('El precio de oferta no puede superar al precio regular.');
        }
        payload.salePrice = sp;
      }
    }

    const newStock = data.stock !== undefined
      ? Math.floor(this.assertNonNegativeNumber(data.stock, 'El inventario'))
      : exists.stock;
    payload.stock = newStock;
    payload.status = newStock > 0
      ? (data.status === 'Agotado' ? 'Agotado' : 'Disponible')
      : 'Agotado';

    const updated = await this.ops.run(actor || SYS, `productos.editar:${id}`, async (tx) => {
      const p = await tx.product.update({ where: { id }, data: payload });
      const ch: string[] = [];
      if (payload.price !== undefined && payload.price !== exists.price) ch.push(`precio ${toCOP(exists.price)} -> ${toCOP(payload.price)}`);
      if (payload.stock !== exists.stock) ch.push(`inventario ${exists.stock} -> ${payload.stock}`);
      if (payload.active !== undefined && payload.active !== exists.active) ch.push(payload.active ? 'activado' : 'desactivado');
      if (ch.length) await this.ops.audit(tx, actor, 'PRODUCTO_EDITADO', `Edito ${exists.name}: ${ch.join('; ')}`, { productoId: id });
      return p;
    });
    this.invalidateCache();
    return updated;
  }

  async toggleAvailability(id: string) {
    const prod = await this.getById(id);
    const nextActive = !prod.active;
    if (nextActive && Number(prod.price) <= 0) {
      throw new BadRequestException('Asigna un precio mayor a $0 antes de activar este producto en la tienda.');
    }
    const updated = await this.prisma.product.update({
      where: { id },
      data: {
        active: nextActive,
        status: prod.stock > 0 ? 'Disponible' : 'Agotado',
      },
    });
    this.invalidateCache();
    return updated;
  }

  /** Ventas de productos recientes (las últimas 60), con la marca de si ya fueron anuladas. */
  async listSales() {
    const rows = await this.prisma.transaction.findMany({
      where: { category: CATEGORY.productSale, reversalOfId: null },
      orderBy: { date: 'desc' },
      take: 60,
      include: { reversedBy: { select: { id: true } } },
    });
    return rows.map((t) => ({
      id: t.id,
      date: t.date,
      description: t.description,
      amount: t.amount,
      quantity: t.quantity,
      productId: t.productId,
      paymentMethod: t.paymentMethod,
      createdBy: t.createdBy,
      voided: Boolean(t.reversedBy),
    }));
  }

  /** Anula una venta de producto: contra-asiento en caja y el producto vuelve al inventario. Solo ventas de productos. */
  async voidSale(id: string, reason: unknown, actor: Actor) {
    const sale = await this.prisma.transaction.findUnique({ where: { id } });
    if (!sale || sale.category !== CATEGORY.productSale || sale.reversalOfId) {
      throw new NotFoundException('Esa venta de producto no existe.');
    }
    return this.cash.voidTransaction(id, reason, actor);
  }

  async sellProduct(id: string, data: { qty?: number; paymentMethod?: string; clientName?: string; notes?: string }, actor: Actor) {
    const result = await this.cash.sellProduct(id, data, actor);
    this.invalidateCache();
    return result;
  }

  async delete(id: string, actor?: Actor) {
    const prod = await this.getById(id);
    const deleted = await this.ops.run(actor || SYS, `productos.eliminar:${id}`, async (tx) => {
      const p = await tx.product.update({ where: { id }, data: { deletedAt: new Date(), active: false } });
      await this.ops.audit(tx, actor, 'PRODUCTO_ELIMINADO', `Elimino el producto ${prod.name}`, { productoId: id });
      return p;
    });
    this.invalidateCache();
    return deleted;
  }
}

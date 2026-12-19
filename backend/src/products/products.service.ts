import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TtlCache } from '../common/utils/ttl-cache';
import { sanitizeString } from '../common/utils/sanitizer';

@Injectable()
export class ProductsService {
  constructor(private prisma: PrismaService) {}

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
  }) {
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

    const created = await this.prisma.product.create({
      data: {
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
      },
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

  async update(id: string, data: any) {
    const exists = await this.prisma.product.findUnique({ where: { id } });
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

    const updated = await this.prisma.product.update({
      where: { id },
      data: payload,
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

  async sellProduct(
    id: string,
    data: { qty?: number; paymentMethod?: string; clientName?: string; notes?: string },
  ) {
    const qty = Number(data.qty ?? 1);
    if (!Number.isInteger(qty) || qty <= 0) {
      throw new BadRequestException('La cantidad a vender debe ser un número entero mayor a 0.');
    }

    const paymentMethod = sanitizeString(data.paymentMethod || 'Efectivo', 60) || 'Efectivo';
    const clientPart = data.clientName ? ` - ${sanitizeString(data.clientName, 80)}` : '';
    const notesPart = data.notes ? ` (${sanitizeString(data.notes, 100)})` : '';

    try {
      const result = await this.runTransaction(async (tx) => {
        const product = await tx.product.findUnique({ where: { id } });
        if (!product) throw new NotFoundException('Producto no encontrado.');
        if (product.active === false) {
          throw new BadRequestException(`El producto "${product.name}" se encuentra desactivado en catálogo.`);
        }
        if (product.stock < qty) {
          throw new BadRequestException(
            `Stock insuficiente para "${product.name}". Disponible: ${product.stock}, solicitado: ${qty}.`,
          );
        }

        const newStock = product.stock - qty;
        const updatedProduct = await tx.product.update({
          where: { id },
          data: {
            stock: newStock,
            status: newStock > 0 ? 'Disponible' : 'Agotado',
          },
        });

        const unitPrice =
          product.salePrice !== null &&
          product.salePrice !== undefined &&
          Number(product.salePrice) > 0 &&
          Number(product.salePrice) < Number(product.price)
            ? Number(product.salePrice)
            : Number(product.price);
        const totalAmount = unitPrice * qty;

        let activeSession: any = null;
        if (typeof tx.cashSession?.findFirst === 'function') {
          activeSession = await tx.cashSession.findFirst({
            where: { status: 'Abierta' },
            orderBy: { openedAt: 'desc' },
          });
        }

        let transaction: any = null;
        if (typeof tx.transaction?.create === 'function') {
          transaction = await tx.transaction.create({
            data: {
              sessionId: activeSession?.id || null,
              type: 'Ingreso',
              category: 'Venta de Productos',
              amount: totalAmount,
              paymentMethod,
              description: sanitizeString(
                `Venta Tienda: ${qty}x ${product.name}${clientPart}${notesPart}`,
                250,
              ),
              date: new Date(),
            },
          });
        }

        return { product: updatedProduct, transaction, totalAmount };
      });

      this.invalidateCache();
      return result;
    } catch (err: any) {
      if (err?.code === 'P2034') {
        throw new BadRequestException('Conflicto de inventario por venta simultánea. Intenta nuevamente.');
      }
      throw err;
    }
  }

  async delete(id: string) {
    const deleted = await this.prisma.product.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    this.invalidateCache();
    return deleted;
  }
}

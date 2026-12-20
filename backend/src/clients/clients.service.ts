import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { sanitizeString, sanitizePhone, sanitizeEmail } from '../common/utils/sanitizer';
import { OperationsService } from '../common/operations.service';
import { Actor } from '../common/actor';

@Injectable()
export class ClientsService {
  constructor(private prisma: PrismaService, private readonly ops: OperationsService) {}

  async getAllClients(search?: string, limit = 300) {
    const safeLimit = Math.min(Math.max(Number(limit) || 300, 1), 1000);
    const trimmed = search?.trim();
    return this.prisma.client.findMany({
      where: trimmed
        ? {
            AND: [{ deletedAt: null }, {
              OR: [
                { name: { contains: trimmed, mode: 'insensitive' } },
                { phone: { contains: trimmed } },
              ],
            }],
          }
        : { deletedAt: null },
      take: safeLimit,
      include: {
        appointments: {
          take: 20,
          select: {
            id: true,
            serviceName: true,
            specialistName: true,
            date: true,
            time: true,
            price: true,
            status: true,
          },
          orderBy: { date: 'desc' },
        },
      },
      orderBy: { registeredAt: 'desc' },
    });
  }

  async getClientById(id: string) {
    const client = await this.prisma.client.findUnique({
      where: { id },
      include: {
        appointments: {
          orderBy: { date: 'desc' },
        },
      },
    });
    if (!client) throw new NotFoundException('Cliente no encontrado');
    return client;
  }

  async createClient(data: { name: string; phone: string; email?: string; notes?: string }) {
    const cleanPhone = sanitizePhone(data.phone);
    const cleanName = sanitizeString(data.name, 100);
    if (cleanName.length < 2) {
      throw new BadRequestException('El nombre de la clienta debe tener al menos 2 caracteres.');
    }
    if (cleanPhone.length < 7) {
      throw new BadRequestException('El teléfono / WhatsApp es obligatorio y debe tener al menos 7 dígitos.');
    }
    const cleanEmail = data.email ? sanitizeEmail(data.email) : null;
    const cleanNotes = data.notes ? sanitizeString(data.notes, 500) : '';

    return this.prisma.client.upsert({
      where: { phone: cleanPhone },
      update: {
        deletedAt: null,
        name: cleanName,
        email: cleanEmail || undefined,
        notes: cleanNotes || undefined,
      },
      create: {
        name: cleanName,
        phone: cleanPhone,
        email: cleanEmail,
        notes: cleanNotes,
      },
    });
  }

  async updateClient(id: string, data: { name?: string; phone?: string; email?: string; notes?: string; loyaltyPoints?: number }) {
    const updateData: any = {};
    if (data.name !== undefined) {
      const cleanName = sanitizeString(data.name, 100);
      if (cleanName.length < 2) throw new BadRequestException('El nombre de la clienta debe tener al menos 2 caracteres.');
      updateData.name = cleanName;
    }
    if (data.phone !== undefined) {
      const cleanPhone = sanitizePhone(data.phone);
      if (cleanPhone.length < 7) throw new BadRequestException('El teléfono debe tener al menos 7 dígitos válidos.');
      updateData.phone = cleanPhone;
    }
    if (data.email !== undefined) {
      updateData.email = data.email ? sanitizeEmail(data.email) : null;
    }
    if (data.notes !== undefined) updateData.notes = sanitizeString(data.notes, 500);
    if (data.loyaltyPoints !== undefined) {
      const pts = Number(data.loyaltyPoints);
      if (!Number.isFinite(pts) || pts < 0) throw new BadRequestException('Los puntos de fidelidad no pueden ser negativos.');
      updateData.loyaltyPoints = Math.floor(pts);
    }

    return this.prisma.client.update({
      where: { id },
      data: updateData,
    });
  }

  async deleteClient(id: string, actor?: Actor) {
    const client = await this.prisma.client.findFirst({ where: { id, deletedAt: null } });
    if (!client) throw new NotFoundException('Cliente no encontrado');
    return this.ops.run(actor || ({ id: 'sistema', name: 'Sistema', role: 'SYSTEM' } as any), `clientes.eliminar:${id}`, async (tx) => {
      const c = await tx.client.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.ops.audit(tx, actor, 'CLIENTE_ELIMINADO', `Elimino a la clienta ${client.name}`, { clienteId: id });
      return c;
    });
  }
}

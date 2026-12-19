import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Servicio de Idempotency Keys.
 *
 * Evita que operaciones de dinero (cobros, anulaciones, cierres de caja,
 * gastos, nómina) se ejecuten dos veces si el cliente reintenta la petición
 * por un problema de red o doble clic.
 *
 * Flujo:
 * 1. Cliente envía cabecera Idempotency-Key (o body.idempotencyKey)
 * 2. Servicio verifica si esa clave ya fue procesada para ese endpoint
 * 3. Si sí -> devuelve la respuesta guardada sin ejecutar la operación
 * 4. Si no -> reserva la clave, ejecuta la operación y guarda el resultado
 *
 * Las claves expiran tras 24 horas.
 */
@Injectable()
export class IdempotencyService {
  private readonly TTL_MS = 24 * 60 * 60 * 1000; // 24 horas

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Verifica si una clave de idempotencia ya fue procesada.
   * Devuelve el resultado guardado si existe, o null si hay que ejecutar.
   * Lanza error si la clave expiró y debe reintentarse.
   */
  async check(key: string, endpoint: string, method: string, userId?: string) {
    const now = new Date();

    const existing = await this.prisma.idempotencyKey.findUnique({
      where: { key_endpoint: { key, endpoint } },
    });

    if (existing) {
      // Clave ya procesada: devolver resultado guardado si no expiró
      if (existing.expiresAt > now) {
        try {
          const parsedBody = existing.responseBody ? JSON.parse(existing.responseBody) : null;
          return {
            cached: true,
            statusCode: existing.statusCode,
            body: parsedBody,
          };
        } catch {
          return {
            cached: true,
            statusCode: existing.statusCode,
            body: null,
          };
        }
      }
      // Clave expirada: se puede reutilizar (borrar la antigua y seguir)
      await this.prisma.idempotencyKey.delete({
        where: { id: existing.id },
      });
    }

    // Reservar la clave (marcar como en proceso)
    await this.prisma.idempotencyKey.create({
      data: {
        key,
        endpoint,
        method,
        userId: userId || null,
        statusCode: 0, // 0 = en proceso
        responseBody: null,
        expiresAt: new Date(Date.now() + this.TTL_MS),
      },
    });

    return null;
  }

  /**
   * Guarda el resultado final de la operación para una clave de idempotencia.
   */
  async complete(
    key: string,
    endpoint: string,
    method: string,
    statusCode: number,
    body?: any,
    userId?: string,
  ) {
    const now = new Date();
    const responseBody = body ? JSON.stringify(body) : null;

    // Upsert: si la clave ya existe (reservada por check), actualizar; si no, crear
    await this.prisma.idempotencyKey.upsert({
      where: { key_endpoint: { key, endpoint } },
      update: {
        statusCode,
        responseBody,
        method,
        userId: userId || null,
        expiresAt: new Date(Date.now() + this.TTL_MS),
      },
      create: {
        key,
        endpoint,
        method,
        userId: userId || null,
        statusCode,
        responseBody,
        expiresAt: new Date(Date.now() + this.TTL_MS),
      },
    });

    return { success: true };
  }

  /**
   * Limpia claves expiradas (llamar periódicamente).
   */
  async cleanupExpired() {
    const now = new Date();
    const deleted = await this.prisma.idempotencyKey.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    return { deletedCount: deleted.count };
  }
}

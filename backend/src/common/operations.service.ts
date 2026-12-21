import { BadRequestException, ConflictException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Actor } from './actor';

export type Tx = Prisma.TransactionClient;

const MAX_ATTEMPTS = 8;
const KEY_TTL_MS = 24 * 60 * 60 * 1000;

/** Dos operaciones chocaron al mismo tiempo: PostgreSQL deshizo una y se puede repetir. */
function isWriteConflict(err: any): boolean {
  return (
    err?.code === 'P2034' ||
    /could not serialize access|deadlock detected|\b40001\b|\b40P01\b/i.test(String(err?.message || ''))
  );
}

/** La misma petición llegó dos veces a la vez y la otra copia terminó primero. */
function isRepeatedKey(err: any): boolean {
  return err?.code === 'P2002' && String(err?.meta?.target ?? '').includes('endpoint');
}

/**
 * Toda operación que escribe pasa por aquí:
 * - Es atómica: se guarda completa (movimiento, auditoría y clave) o no se guarda nada.
 * - Se reintenta sola si choca con otra operación simultánea.
 * - Con clave de idempotencia, repetir la petición devuelve el primer resultado sin volver a ejecutarla.
 *   La clave se guarda en la misma transacción: si la operación falla, queda libre para reintentar.
 */
@Injectable()
export class OperationsService implements OnModuleInit {
  private readonly logger = new Logger(OperationsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    try {
      await this.prisma.idempotencyKey.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    } catch (err: any) {
      this.logger.warn(`No se pudieron limpiar las claves vencidas: ${err?.message || err}`);
    }
  }

  async run<T>(actor: Actor, operation: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    const key = actor.idempotencyKey || null;

    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            if (key) {
              const previous = await tx.idempotencyKey.findUnique({
                where: { key_endpoint: { key, endpoint: operation } },
              });
              if (previous) {
                if (previous.userId !== actor.id) {
                  throw new ConflictException('Esta operación ya fue registrada por otra persona.');
                }
                return JSON.parse(previous.responseBody || 'null') as T;
              }
            }

            const result = await work(tx);

            if (key) {
              await tx.idempotencyKey.create({
                data: {
                  key,
                  endpoint: operation,
                  method: 'POST',
                  userId: actor.id,
                  statusCode: 200,
                  responseBody: JSON.stringify(result ?? null),
                  expiresAt: new Date(Date.now() + KEY_TTL_MS),
                },
              });
            }
            return result;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 10_000, timeout: 20_000 },
        );
      } catch (err: any) {
        // El candado de la base impidió dos citas cruzadas: se responde como "horario tomado".
        if (/CITA_SOLAPADA/.test(String(err?.message || ''))) {
          throw new BadRequestException('Ese horario acaba de ser tomado por otra cita. Elige otra hora.');
        }
        if (!isWriteConflict(err) && !isRepeatedKey(err)) throw err;
        if (attempt >= MAX_ATTEMPTS) {
          throw new ConflictException('Otra persona estaba guardando al mismo tiempo. Intenta de nuevo.');
        }
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt + Math.random() * 80));
      }
    }
  }

  /** Deja constancia de quién hizo qué. "summary" es la frase que se lee en pantalla. */
  async audit(
    db: Tx | PrismaService,
    actor: Actor | null,
    action: string,
    summary: string,
    data: Record<string, unknown> = {},
  ): Promise<void> {
    await db.securityAuditLog.create({
      data: {
        userId: actor?.id || null,
        userName: actor?.name || 'Sistema',
        userRole: actor?.role || null,
        action,
        details: JSON.stringify({ resumen: summary, ...data }),
        ipAddress: actor?.ip || null,
      },
    });
  }
}

import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import * as nodemailer from 'nodemailer';
import { getJwtSecret } from '../auth/jwt-secret';
import { PrismaService } from '../prisma/prisma.service';
import { Actor } from './actor';
import { AttemptLimiter } from './attempt-limiter';
import { OperationsService, Tx } from './operations.service';

export type PinField =
  | 'masterPinHash'
  | 'servicesAdminPinHash'
  | 'productsAdminPinHash'
  | 'specialistPinHash'
  | 'telemetryPinHash';

export type PinHashes = Record<PinField, string | null>;

export const PIN_LABELS: Record<PinField, string> = {
  masterPinHash: 'PIN Maestro',
  servicesAdminPinHash: 'PIN de administración de servicios',
  productsAdminPinHash: 'PIN de administración de productos',
  specialistPinHash: 'PIN de especialistas',
  telemetryPinHash: 'PIN de telemetría',
};

const NO_HASHES: PinHashes = {
  masterPinHash: null,
  servicesAdminPinHash: null,
  productsAdminPinHash: null,
  specialistPinHash: null,
  telemetryPinHash: null,
};

/** Estuvieron escritos en el código, que es público: no se aceptan nunca más. */
const FACTORY_PINS = new Set(['202626', '111111', '222222', '777777', '5214', '2026']);

const HASH_CACHE_MS = 30_000;
const MINUTE_MS = 60_000;

@Injectable()
export class PinService {
  private readonly logger = new Logger(PinService.name);
  private cachedHashes: { hashes: PinHashes; at: number } | null = null;

  /** Ingreso al panel, por IP. */
  readonly loginAttempts = new AttemptLimiter(5, 15 * MINUTE_MS, [1, 5, 15, 30]);
  /** Autorizaciones con PIN Maestro, por sesión: 3 fallos bloquean 15 minutos. */
  private readonly masterAttempts = new AttemptLimiter(3, 15 * MINUTE_MS, [15]);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ops: OperationsService,
  ) {}

  // ----------------------------------------------------
  // UTILIDADES
  // ----------------------------------------------------
  normalize(pin: unknown): string {
    return String(pin ?? '').trim();
  }

  isFactoryPin(pin: string): boolean {
    return FACTORY_PINS.has(pin);
  }

  hash(pin: string): Promise<string> {
    return bcrypt.hash(pin, 10);
  }

  async matches(pin: string, hash?: string | null): Promise<boolean> {
    return Boolean(hash) && bcrypt.compare(pin, hash as string);
  }

  /** Huella del PIN con clave secreta: ubica a su dueño sin probar hash por hash (bcrypt es lento a propósito). */
  lookup(pin: string): string {
    return createHmac('sha256', getJwtSecret()).update(`pin:${pin}`).digest('hex');
  }

  /** Va dentro de la sesión: al cambiar el PIN, las sesiones abiertas con el anterior dejan de servir. */
  version(hash?: string | null): string {
    return createHash('sha256').update(hash || 'sin-pin').digest('hex').slice(0, 16);
  }

  async roleHashes(): Promise<PinHashes> {
    if (this.cachedHashes && Date.now() - this.cachedHashes.at < HASH_CACHE_MS) {
      return this.cachedHashes.hashes;
    }
    const config = await this.prisma.businessConfig.findUnique({
      where: { id: 'singleton' },
      select: {
        masterPinHash: true,
        servicesAdminPinHash: true,
        productsAdminPinHash: true,
        specialistPinHash: true,
        telemetryPinHash: true,
      },
    });
    const hashes = config || NO_HASHES;
    this.cachedHashes = { hashes, at: Date.now() };
    return hashes;
  }

  forgetHashes() {
    this.cachedHashes = null;
  }

  // ----------------------------------------------------
  // PIN MAESTRO
  // ----------------------------------------------------
  /**
   * PIN_MAESTRO_RECUPERACION se define en Render cuando la Propietaria olvida su PIN Maestro.
   * Mientras exista, funciona además del PIN guardado; al borrarla deja de servir.
   */
  isRecoveryPin(pin: string): boolean {
    const recovery = this.normalize(process.env.PIN_MAESTRO_RECUPERACION);
    if (!/^\d{6}$/.test(recovery) || this.weakness(recovery)) return false;
    return pin.length === recovery.length && timingSafeEqual(Buffer.from(pin), Buffer.from(recovery));
  }

  async isMaster(pin: string): Promise<boolean> {
    if (!/^\d{6}$/.test(pin)) return false;
    if (this.isRecoveryPin(pin)) return true;
    return this.matches(pin, (await this.roleHashes()).masterPinHash);
  }

  /** Exige el PIN Maestro para una acción. "purpose" completa la frase "… al intentar <purpose>". */
  async assertMaster(rawPin: unknown, actor: Actor, purpose: string): Promise<void> {
    const pin = this.normalize(rawPin);
    if (!pin) {
      throw new ForbiddenException({
        message: `Se necesita el PIN Maestro de la Propietaria para ${purpose}.`,
        code: 'PIN_MAESTRO_REQUERIDO',
      });
    }
    this.masterAttempts.assertFree(actor.id);
    if (await this.isMaster(pin)) {
      this.masterAttempts.clear(actor.id);
      return;
    }

    const lockedMinutes = this.masterAttempts.fail(actor.id);
    await this.ops.audit(
      this.prisma,
      actor,
      'PIN_MAESTRO_FALLIDO',
      `PIN Maestro incorrecto al intentar ${purpose}${lockedMinutes ? ` (bloqueado ${lockedMinutes} minutos)` : ''}`,
    );
    if (lockedMinutes) {
      this.alertOwner(
        'Intentos fallidos de PIN Maestro',
        `${actor.name} escribió mal el PIN Maestro varias veces al intentar ${purpose}. La autorización quedó bloqueada ${lockedMinutes} minutos. IP: ${actor.ip || 'desconocida'}.`,
      );
    }
    throw new ForbiddenException({
      message: lockedMinutes
        ? `PIN Maestro incorrecto. Por seguridad espera ${lockedMinutes} minutos para volver a intentar.`
        : 'El PIN Maestro es incorrecto.',
      code: 'PIN_MAESTRO_INCORRECTO',
    });
  }

  // ----------------------------------------------------
  // PIN NUEVOS
  // ----------------------------------------------------
  /** Motivo por el que un PIN es fácil de adivinar, o null si sirve. */
  weakness(pin: string): string | null {
    if (FACTORY_PINS.has(pin)) return 'era un PIN de fábrica y es público';
    if (/^(\d)\1+$/.test(pin)) return 'repite el mismo número';
    const steps = [...pin].slice(1).map((digit, i) => Number(digit) - Number(pin[i]));
    if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return 'es una secuencia';
    return null;
  }

  /** Valida el formato de un PIN nuevo y lo devuelve limpio. */
  assertNewPin(rawPin: unknown, label: string, pattern = /^\d{6}$/, rule = 'exactamente 6 números'): string {
    const pin = this.normalize(rawPin);
    if (!pattern.test(pin)) {
      throw new BadRequestException(`El ${label} debe tener ${rule}.`);
    }
    const problem = this.weakness(pin);
    if (problem) {
      throw new BadRequestException(`Elige otro número para el ${label}: ese ${problem}.`);
    }
    return pin;
  }

  /** Dos accesos con el mismo PIN harían imposible saber quién entró. */
  async assertUnused(pin: string, except: { userId?: string; field?: PinField } = {}): Promise<void> {
    const owner = await this.prisma.user.findUnique({ where: { pinLookup: this.lookup(pin) }, select: { id: true } });
    let taken = Boolean(owner) && owner?.id !== except.userId;
    if (!taken) {
      const hashes = await this.roleHashes();
      for (const field of Object.keys(hashes) as PinField[]) {
        if (field !== except.field && (await this.matches(pin, hashes[field]))) {
          taken = true;
          break;
        }
      }
    }
    if (taken) {
      throw new ConflictException('Ese PIN ya lo usa otra persona u otro rol. Elige uno diferente.');
    }
  }

  // ----------------------------------------------------
  // PIN COMPARTIDOS
  // ----------------------------------------------------
  /** El PIN compartido de un rol se apaga cuando alguien de ese rol ya tiene PIN personal. */
  async rolesWithPersonalPin(db: Tx | PrismaService = this.prisma): Promise<Set<string>> {
    const rows = await db.user.findMany({
      where: { active: true, pinHash: { not: null } },
      select: { role: true },
      distinct: ['role'],
    });
    return new Set(rows.map((row) => row.role as string));
  }

  // ----------------------------------------------------
  // AVISO A LA PROPIETARIA
  // ----------------------------------------------------
  /** Correo de alerta. Solo sale si Gmail y el correo de la Propietaria están configurados; nunca frena la operación. */
  alertOwner(subject: string, text: string): void {
    const user = process.env.GMAIL_USER || process.env.MAIL_USER;
    const pass = process.env.GMAIL_APP_PASS || process.env.MAIL_PASS;
    if (!user || !pass) return;

    void (async () => {
      const config = await this.prisma.businessConfig.findUnique({
        where: { id: 'singleton' },
        select: { ownerEmail: true },
      });
      const to = config?.ownerEmail?.trim();
      if (!to || !to.includes('@')) return;
      await nodemailer.createTransport({ service: 'gmail', auth: { user, pass } }).sendMail({
        from: `"Catheryne Ríos Estética" <${user}>`,
        to,
        subject: `[Alerta de seguridad] ${subject}`,
        text: `${text}\n\nSi no fuiste tú ni tu equipo, cambia el PIN Maestro en Configuración.`,
      });
    })().catch((err) => this.logger.warn(`No se pudo enviar la alerta de seguridad: ${err?.message || err}`));
  }
}

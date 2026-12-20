import { HttpException, HttpStatus } from '@nestjs/common';

interface Entry {
  fails: number[];
  level: number;
  lockedUntil: number;
  lastFail: number;
}

const FORGET_LEVEL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 5000;

/**
 * Cuenta intentos fallidos de PIN y bloquea cada vez por más tiempo.
 * Vive en memoria: hay una sola instancia del servidor.
 */
export class AttemptLimiter {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly maxFails: number,
    private readonly windowMs: number,
    private readonly lockMinutes: number[],
  ) {}

  assertFree(key: string) {
    const entry = this.entries.get(key);
    const remaining = entry ? entry.lockedUntil - Date.now() : 0;
    if (remaining > 0) {
      const minutes = Math.ceil(remaining / 60_000);
      throw new HttpException(
        `Demasiados intentos fallidos. Espera ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'} y vuelve a intentar.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Registra un fallo. Devuelve los minutos de bloqueo si este fallo lo activó, o 0. */
  fail(key: string): number {
    const now = Date.now();
    const entry = this.entries.get(key) || { fails: [], level: 0, lockedUntil: 0, lastFail: now };
    if (now - entry.lastFail > FORGET_LEVEL_MS) entry.level = 0;
    entry.lastFail = now;
    entry.fails = [...entry.fails.filter((at) => now - at < this.windowMs), now];

    let minutes = 0;
    if (entry.fails.length >= this.maxFails) {
      minutes = this.lockMinutes[Math.min(entry.level, this.lockMinutes.length - 1)];
      entry.level += 1;
      entry.lockedUntil = now + minutes * 60_000;
      entry.fails = [];
    }

    // Reinsertar deja al final lo más reciente; si hay demasiadas claves se descarta la más vieja.
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > MAX_ENTRIES) {
      this.entries.delete(this.entries.keys().next().value as string);
    }
    return minutes;
  }

  clear(key: string) {
    this.entries.delete(key);
  }
}

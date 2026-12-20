import { BadRequestException } from '@nestjs/common';

const MAX_AMOUNT = 999_999_999; // Cabe en la columna entera de PostgreSQL

/** Texto en pesos para mensajes y auditoría: $1.250.000 */
export function toCOP(amount: number | null | undefined): string {
  const value = Math.round(Number(amount) || 0);
  return `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('es-CO')}`;
}

/** Valida un monto recibido y lo devuelve en pesos enteros. */
export function parseAmount(value: unknown, label: string, options: { allowZero?: boolean } = {}): number {
  if (value === undefined || value === null || value === '') {
    throw new BadRequestException(`${label} es obligatorio.`);
  }
  // "50.000" en texto se leería como 50: un texto solo se acepta si son dígitos.
  const amount = typeof value === 'string' && !/^\d+$/.test(value.trim()) ? NaN : Math.round(Number(value));
  if (!Number.isFinite(amount)) {
    throw new BadRequestException(`${label} debe ser un número, sin puntos ni letras.`);
  }
  if (options.allowZero ? amount < 0 : amount <= 0) {
    throw new BadRequestException(
      options.allowZero ? `${label} no puede ser negativo.` : `${label} debe ser mayor a 0.`,
    );
  }
  if (amount > MAX_AMOUNT) {
    throw new BadRequestException(`${label} es demasiado alto. Revisa los ceros.`);
  }
  return amount;
}

/** Porcentaje de comisión en puntos enteros (40 = 40%). */
export function parseCommissionRate(value: unknown): number {
  const rate = Math.round(Number(value));
  if (value === null || value === '' || !Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new BadRequestException('El porcentaje de comisión debe estar entre 0 y 100.');
  }
  return rate;
}

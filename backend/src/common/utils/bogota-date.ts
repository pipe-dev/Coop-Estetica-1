// Utilidades centralizadas para fechas y horas en zona America/Bogota (UTC-5)

import { BadRequestException } from '@nestjs/common';

export const BOGOTA_TZ = 'America/Bogota';

export function getTodayBogotaStr(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: BOGOTA_TZ });
}

export function toBogotaDateStr(d: Date | string): string {
  if (typeof d === 'string') {
    const trimmed = d.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
  }
  const parsed = new Date(d);
  if (isNaN(parsed.getTime())) {
    return getTodayBogotaStr();
  }
  return parsed.toLocaleDateString('en-CA', { timeZone: BOGOTA_TZ });
}

export function parseBogotaDateToDate(dateStr?: string): Date | undefined {
  if (!dateStr) return undefined;
  const clean = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return new Date(`${clean}T12:00:00.000-05:00`);
  }
  const parsed = new Date(clean);
  return isNaN(parsed.getTime()) ? undefined : parsed;
}

export function getBogotaYearMonth(now: Date = new Date()): { year: number; month: number } {
  const [y, m] = getTodayBogotaStr(now).split('-').map(Number);
  return { year: y, month: m };
}

export function getBogotaMinutesNow(now: Date = new Date()): number {
  const timeStr = now.toLocaleTimeString('en-GB', {
    timeZone: BOGOTA_TZ,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
  const [hh, mm] = timeStr.split(':').map(Number);
  return (hh || 0) * 60 + (mm || 0);
}

/** Valida una fecha YYYY-MM-DD que exista en el calendario. */
export function assertDateStr(value: unknown, label = 'La fecha'): string {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    throw new BadRequestException(`${label} no es válida. Debe tener la forma AAAA-MM-DD.`);
  }
  const [y, m, d] = clean.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new BadRequestException(`${label} no existe en el calendario.`);
  }
  return clean;
}

/** Primer y último instante de un rango de días de Bogotá (ambos incluidos). */
export function bogotaRange(startDay: string, endDay = startDay): { gte: Date; lte: Date } {
  return {
    gte: new Date(`${startDay}T00:00:00.000-05:00`),
    lte: new Date(`${endDay}T23:59:59.999-05:00`),
  };
}

/** Suma (o resta) días a una fecha YYYY-MM-DD. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00.000-05:00`);
  date.setUTCDate(date.getUTCDate() + days);
  return toBogotaDateStr(date);
}

/** Minutos desde medianoche de una hora como "9:30 AM" (o el inicio de "1:00 PM - 2:00 PM"). */
export function clockToMinutes(time: string): number {
  const match = /(\d+):(\d+)\s*(AM|PM)?/i.exec(time || '');
  if (!match) return 540;
  let hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  const half = (match[3] || '').toUpperCase();
  if (half === 'PM' && hours < 12) hours += 12;
  if (half === 'AM' && hours === 12) hours = 0;
  return hours * 60 + minutes;
}

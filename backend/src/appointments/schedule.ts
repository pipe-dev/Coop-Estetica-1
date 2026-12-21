import { BadRequestException } from '@nestjs/common';
import { Tx } from '../common/operations.service';

/** Horario de reservas del negocio (minutos desde la medianoche). Se cambia en Configuración. */
export interface ScheduleConfig {
  openMinute: number;
  closeMinute: number;
  slotStep: number;
  minNoticeMinutes: number;
  maxAdvanceDays: number;
}

export const DEFAULT_SCHEDULE: ScheduleConfig = {
  openMinute: 8 * 60,
  closeMinute: 19 * 60,
  slotStep: 30,
  minNoticeMinutes: 0,
  maxAdvanceDays: 120,
};

export interface Workable {
  id: string;
  name: string;
  workDays: number[];
  workStart: number | null;
  workEnd: number | null;
}

export interface TimeOffRow {
  specialistId: string;
  startDate: string;
  endDate: string;
  reason: string;
}

export async function loadSchedule(db: Tx | { businessConfig: Tx['businessConfig'] }): Promise<ScheduleConfig> {
  const row = await db.businessConfig.findUnique({ where: { id: 'singleton' } });
  if (!row) return DEFAULT_SCHEDULE;
  return {
    openMinute: row.openMinute,
    closeMinute: row.closeMinute,
    slotStep: row.slotStep,
    minNoticeMinutes: row.minNoticeMinutes,
    maxAdvanceDays: row.maxAdvanceDays,
  };
}

/** Día de la semana (0 = domingo) de una fecha YYYY-MM-DD, sin depender de la zona horaria del servidor. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function timeOffOn(rows: TimeOffRow[], specialistId: string, date: string): TimeOffRow | undefined {
  return rows.find((r) => r.specialistId === specialistId && r.startDate <= date && date <= r.endDate);
}

/** Rango en que la especialista atiende ese día, o null si descansa. Siempre dentro del horario del negocio. */
export function windowFor(member: Workable, date: string, cfg: ScheduleConfig, off: TimeOffRow[]): { start: number; end: number } | null {
  if (timeOffOn(off, member.id, date)) return null;
  if (!member.workDays.includes(weekdayOf(date))) return null;
  const start = Math.max(cfg.openMinute, member.workStart ?? cfg.openMinute);
  const end = Math.min(cfg.closeMinute, member.workEnd ?? cfg.closeMinute);
  return end > start ? { start, end } : null;
}

export function timeOffOverlapping(db: Tx | { timeOff: Tx['timeOff'] }, from: string, to: string, specialistId?: string) {
  return db.timeOff.findMany({
    where: { startDate: { lte: to }, endDate: { gte: from }, ...(specialistId ? { specialistId } : {}) },
  });
}

/** Ausencias: se respetan siempre, también cuando agenda el personal. */
export async function assertNotOnLeave(db: Tx, specialist: { id: string; name: string }, date: string) {
  const [off] = await timeOffOverlapping(db, date, date, specialist.id);
  if (off) throw new BadRequestException(`${specialist.name} no atiende el ${date}: ${off.reason}.`);
}

export function validateSchedule(input: Partial<Record<keyof ScheduleConfig, unknown>>, current: ScheduleConfig): ScheduleConfig {
  const int = (value: unknown, fallback: number, label: string, min: number, max: number) => {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new BadRequestException(`${label} debe ser un número entero entre ${min} y ${max}.`);
    }
    return n;
  };
  const next: ScheduleConfig = {
    openMinute: int(input.openMinute, current.openMinute, 'La hora de apertura', 0, 23 * 60 + 45),
    closeMinute: int(input.closeMinute, current.closeMinute, 'La hora de cierre', 15, 24 * 60),
    slotStep: int(input.slotStep, current.slotStep, 'El intervalo de horarios', 5, 120),
    minNoticeMinutes: int(input.minNoticeMinutes, current.minNoticeMinutes, 'La anticipación mínima', 0, 7 * 24 * 60),
    maxAdvanceDays: int(input.maxAdvanceDays, current.maxAdvanceDays, 'Los días de anticipación máxima', 1, 730),
  };
  if (next.closeMinute - next.openMinute < 30) {
    throw new BadRequestException('La hora de cierre debe ser al menos 30 minutos después de la de apertura.');
  }
  return next;
}

export function validateWorkHours(workStart: unknown, workEnd: unknown): { workStart: number | null; workEnd: number | null } {
  const parse = (v: unknown, label: string) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 24 * 60) throw new BadRequestException(`${label} no es una hora válida.`);
    return n;
  };
  const start = parse(workStart, 'La hora de entrada');
  const end = parse(workEnd, 'La hora de salida');
  if (start !== null && end !== null && end <= start) {
    throw new BadRequestException('La hora de salida debe ser después de la de entrada.');
  }
  return { workStart: start, workEnd: end };
}

export function validateWorkDays(value: unknown): number[] {
  if (!Array.isArray(value)) throw new BadRequestException('Elige los días que atiende.');
  const days = [...new Set(value.map(Number))];
  if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new BadRequestException('Los días de atención no son válidos.');
  return days.sort((a, b) => a - b);
}

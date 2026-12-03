// Utilidades centralizadas para fechas y horas en zona America/Bogota (UTC-5)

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

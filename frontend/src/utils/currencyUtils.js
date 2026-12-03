/**
 * Utility functions for Colombian Peso ($ COP) live input formatting and America/Bogota dates.
 */

const BOGOTA_TZ = 'America/Bogota'

export function toNumericCOP(value) {
  if (value === null || value === undefined || value === '') return 0
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0
    return Math.round(value)
  }

  let str = String(value).trim()
  if (!str) return 0

  // Si empieza con signo menos, ignorar signos negativos en entradas de monto positivo COP
  str = str.replace(/[^0-9.,]/g, '')
  if (!str) return 0

  // Caso 1: formato con coma decimal colombiano ("120.000,50" -> parte entera "120000")
  if (str.includes(',')) {
    const [intPart] = str.split(',')
    const cleanInt = intPart.replace(/\./g, '')
    return cleanInt ? parseInt(cleanInt, 10) : 0
  }

  // Caso 2: número con punto decimal inglés ("120000.5" o "120000.50") vs separador de miles ("120.000")
  if (/^\d+\.\d{1,2}$/.test(str)) {
    return Math.round(parseFloat(str))
  }

  const digits = str.replace(/\D/g, '')
  return digits ? parseInt(digits, 10) : 0
}

// Formats a raw number or string into thousand-separated Colombian format (e.g. "120000" -> "120.000")
export function formatCOPInput(value) {
  if (value === null || value === undefined || value === '') return ''
  const num = toNumericCOP(value)
  if (!num && String(value).replace(/\D/g, '') !== '0') return ''
  return num.toLocaleString('es-CO')
}

// Formats a number to currency string with dollar sign ($ 120.000)
export function formatCOP(value) {
  if (value === null || value === undefined) return '$0'
  const num = Number(value) || 0
  return `$${Math.round(num).toLocaleString('es-CO')}`
}

// Parses a formatted string back to raw integer COP (e.g. "120.000" -> 120000)
export function parseCOPInput(formattedStr) {
  return toNumericCOP(formattedStr)
}

// Normalizes Date, ISO timestamp ("2026-12-02T..."), or "YYYY-MM-DD ..." to YYYY-MM-DD in America/Bogota
export function toBogotaDateString(dateInput = new Date()) {
  if (!dateInput) return getLocalDateString()
  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
    if (/^\d{4}-\d{2}-\d{2}\s/.test(trimmed)) return trimmed.slice(0, 10)
  }
  const d = new Date(dateInput)
  if (Number.isNaN(d.getTime())) return getLocalDateString()
  return d.toLocaleDateString('en-CA', { timeZone: BOGOTA_TZ })
}

// Returns Colombian YYYY-MM-DD date in America/Bogota timezone
export function getLocalDateString(dateInput = new Date()) {
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return dateInput.trim()
  }
  const d = new Date(dateInput)
  if (Number.isNaN(d.getTime())) {
    return new Date().toLocaleDateString('en-CA', { timeZone: BOGOTA_TZ })
  }
  return d.toLocaleDateString('en-CA', { timeZone: BOGOTA_TZ })
}

// Returns local Colombian YYYY-MM-DD hh:mm a date and time string
export function getLocalDateTimeString(dateInput = new Date()) {
  const d = new Date(dateInput)
  const dateStr = getLocalDateString(d)
  const timeStr = d.toLocaleTimeString('es-CO', {
    timeZone: BOGOTA_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  })
  return `${dateStr} ${timeStr}`
}

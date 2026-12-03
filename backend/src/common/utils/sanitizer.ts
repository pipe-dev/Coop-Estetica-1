/**
 * S.H.I.E.L.D. Security Framework - Input Sanitization & HTML Escaping
 * Limpia etiquetas HTML al guardar en BD y escapa solo al renderizar plantillas HTML (emails),
 * evitando corromper comillas/ampersands en React, CSV o WhatsApp.
 */

export function sanitizeString(input: unknown, maxLength = 255): string {
  if (typeof input !== 'string') return '';
  const clean = input
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .trim();
  return clean.length > maxLength ? clean.slice(0, maxLength) : clean;
}

export function escapeHtml(input: unknown): string {
  const str = typeof input === 'string' ? input : String(input ?? '');
  return str.replace(/[<>'"&]/g, (char) => {
    switch (char) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case "'": return '&#39;';
      case '"': return '&quot;';
      case '&': return '&amp;';
      default: return char;
    }
  });
}

export function sanitizePhone(input: unknown): string {
  if (typeof input !== 'string' && typeof input !== 'number') return '';
  const digits = String(input).replace(/\D/g, '');
  // Normalizar indicativo de Colombia (+57) cuando tiene 12 dígitos empezando por 573...
  if (digits.length === 12 && digits.startsWith('573')) {
    return digits.slice(2);
  }
  return digits.slice(0, 15);
}

export function sanitizeEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const clean = input.trim().toLowerCase();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(clean) ? clean.slice(0, 100) : null;
}

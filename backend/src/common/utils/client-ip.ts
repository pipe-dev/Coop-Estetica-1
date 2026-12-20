/**
 * IP real de quien hace la petición.
 * Render está detrás de Cloudflare: "req.ip" es la dirección del proxy, compartida entre
 * visitantes. Cloudflare escribe la verdadera en "cf-connecting-ip".
 */
export function getClientIp(req: any): string {
  const header = req?.headers?.['cf-connecting-ip'];
  const raw = (Array.isArray(header) ? header[0] : header) || req?.ip || req?.socket?.remoteAddress || '';
  const ip = String(raw).trim().replace(/^::ffff:/i, '').slice(0, 45);
  return ip || 'desconocida';
}

/**
 * Clave para contar peticiones o intentos. En IPv6 cada casa recibe un bloque /64 completo:
 * se cuenta por bloque para que no baste con cambiar de dirección dentro de él.
 */
export function getClientKey(req: any): string {
  const ip = getClientIp(req);
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const missing = ip.includes('::') ? Math.max(0, 8 - left.length - right.length) : 0;
  return [...left, ...Array(missing).fill('0'), ...right].slice(0, 4).join(':');
}

/** Clave de idempotencia que envía la pantalla para que un reintento no repita la operación. */
export function getIdempotencyKey(req: any): string | null {
  const header = req?.headers?.['idempotency-key'];
  const key = String((Array.isArray(header) ? header[0] : header) || '').trim();
  return /^[\w-]{8,100}$/.test(key) ? key : null;
}

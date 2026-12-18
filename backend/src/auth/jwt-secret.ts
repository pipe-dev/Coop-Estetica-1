/**
 * Secreto JWT único para firmar y verificar tokens.
 * En producción es obligatorio definir JWT_SECRET (el backend no arranca sin él).
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.length >= 16) return secret;

  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET no está definido (mínimo 16 caracteres). Configúralo en Render → Environment.');
  }
  return 'dev-only-secret-no-usar-en-produccion';
}

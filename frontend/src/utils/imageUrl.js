const CLOUDINARY_UPLOAD = /^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(?!f_|q_|w_|c_)(.+)$/i

/**
 * Para fotos de Cloudinary pide al CDN una versión optimizada (WebP/AVIF automático,
 * calidad automática y ancho máximo). Cualquier otra URL se devuelve igual.
 */
export function optimizedImageUrl(url, width = 800) {
  if (typeof url !== 'string') return ''
  const clean = url.trim()
  const match = clean.match(CLOUDINARY_UPLOAD)
  if (!match) return clean
  return `${match[1]}f_auto,q_auto,w_${width},c_limit/${match[2]}`
}

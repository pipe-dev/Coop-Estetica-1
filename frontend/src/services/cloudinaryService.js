import { optimizeImage } from '../utils/imageOptimizer'
import { authFetch, getApiBaseUrl } from './api'

// Subida de fotos a Cloudinary (plan gratuito).
// El backend firma la subida; el API secret nunca llega al navegador.

const MAX_BYTES = 10 * 1024 * 1024 // Cloudinary gratis acepta hasta 10 MB por imagen

async function requestSignature() {
  const res = await authFetch(`${getApiBaseUrl()}/admin/media/sign`, { method: 'POST' })
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    throw new Error(err.message || 'No se pudo autorizar la subida de la foto.')
  }
  return res.json()
}

/**
 * Optimiza la foto en el navegador (WebP, máx. 1600px) y la sube a Cloudinary.
 * @returns {Promise<{ url: string, originalSize: number, optimizedSize: number, savingsPercent: string }>}
 */
export async function uploadImage(file, options = {}) {
  if (!file) throw new Error('No se ha seleccionado ningún archivo de imagen.')

  let payload = file
  let stats = { originalSize: file.size, optimizedSize: file.size, savingsPercent: '0%' }

  try {
    const optimized = await optimizeImage(file, {
      maxWidth: options.maxWidth || 1600,
      maxHeight: options.maxHeight || 1600,
      quality: options.quality || 0.82,
      mimeType: options.mimeType || 'image/webp',
    })
    payload = optimized.file
    stats = {
      originalSize: optimized.originalSize,
      optimizedSize: optimized.optimizedSize,
      savingsPercent: optimized.savingsPercent,
    }
  } catch (err) {
    console.warn('No se pudo pre-optimizar la imagen, se envía el original:', err)
  }

  if (payload.size > MAX_BYTES) {
    throw new Error('La imagen supera los 10 MB permitidos. Prueba con una foto más liviana.')
  }

  const sig = await requestSignature()

  const form = new FormData()
  form.append('file', payload)
  form.append('api_key', sig.apiKey)
  form.append('timestamp', String(sig.timestamp))
  form.append('folder', sig.folder)
  form.append('signature', sig.signature)

  let res
  try {
    res = await fetch(`https://api.cloudinary.com/v1_1/${sig.cloudName}/image/upload`, {
      method: 'POST',
      body: form,
    })
  } catch {
    throw new Error('No fue posible subir la imagen. Verifica tu conexión a internet.')
  }

  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.secure_url) {
    throw new Error(data?.error?.message || 'Error al subir la imagen.')
  }

  return { url: data.secure_url, ...stats }
}

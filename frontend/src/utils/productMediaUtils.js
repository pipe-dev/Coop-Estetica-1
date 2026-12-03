/**
 * Utilidades para normalización de enlaces de Google Drive y preparación
 * de borradores masivos de productos en la Tienda Virtual.
 */

const DRIVE_FOLDER_RE = /drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\//i
const DRIVE_FILE_ID_RE =
  /https?:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/|open\?[^#]*\bid=|uc\?[^#]*\bid=|thumbnail\?[^#]*\bid=)([-\w]{20,})/i
const CAMERA_FILENAME_RE = /^(?:img|dsc|pxl|mvimg|vid|photo|foto|screenshot|captura|whatsapp[\s_-]*image|image|untitled)[\s_()-]*[\d\s_-]*$/i

export function extractGoogleDriveFileId(url) {
  if (typeof url !== 'string') return null
  const match = url.trim().match(DRIVE_FILE_ID_RE)
  return match?.[1] || null
}

export function isGoogleDriveFolderUrl(url) {
  return typeof url === 'string' && DRIVE_FOLDER_RE.test(url.trim())
}

export function normalizeProductImageUrl(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, url: '', reason: 'URL vacía.' }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, url: '', reason: 'URL vacía.' }
  }

  if (isGoogleDriveFolderUrl(trimmed)) {
    return {
      ok: false,
      url: '',
      reason: 'Es un enlace de carpeta de Drive. Pega enlaces individuales (/file/d/...) o descarga la carpeta y súbela por lote.',
    }
  }

  const driveId = extractGoogleDriveFileId(trimmed)
  if (driveId) {
    return {
      ok: true,
      url: `https://drive.google.com/thumbnail?id=${driveId}&sz=w1000`,
      source: 'google_drive',
    }
  }

  if (/^(?:https?:\/\/|\/assets\/|data:image\/)/i.test(trimmed)) {
    return { ok: true, url: trimmed.slice(0, 2000), source: 'direct' }
  }

  return { ok: false, url: '', reason: 'El enlace debe comenzar con http:// o https://' }
}

export function filenameToDraftName(filename, index = 0) {
  if (typeof filename !== 'string' || !filename.trim()) {
    return `Borrador por nombrar #${index + 1}`
  }

  const withoutExt = filename.trim().replace(/\.[^/.]+$/, '')
  const cleaned = withoutExt
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (cleaned.length < 2 || CAMERA_FILENAME_RE.test(cleaned) || /^\d+$/.test(cleaned)) {
    return `Borrador por nombrar #${index + 1}`
  }

  return cleaned
    .slice(0, 90)
    .replace(/\b\w/g, ch => ch.toUpperCase())
}

export function parseBulkImageLinksText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return []

  const lines = rawText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'))

  return lines.map((line, idx) => {
    let customName = ''
    let rawUrl = line

    // Soporta opcionalmente formato: "Nombre del producto | https://..."
    const pipeIdx = line.indexOf('|')
    if (pipeIdx > 0 && /https?:\/\//i.test(line.slice(pipeIdx + 1))) {
      customName = line.slice(0, pipeIdx).trim()
      rawUrl = line.slice(pipeIdx + 1).trim()
    }

    const parsed = normalizeProductImageUrl(rawUrl)
    return {
      id: `link-${idx}-${Date.now()}`,
      raw: line,
      name: customName || `Borrador por nombrar #${idx + 1}`,
      url: parsed.url,
      ok: parsed.ok,
      reason: parsed.reason || '',
      isDrive: parsed.source === 'google_drive',
    }
  })
}

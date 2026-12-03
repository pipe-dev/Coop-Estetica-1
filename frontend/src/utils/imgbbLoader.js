import { useState, useEffect, useCallback } from 'react'

/**
 * Cargador resiliente con cola de concurrencia para imágenes alojadas en ImgBB (i.ibb.co).
 *
 * Problema que resuelve:
 * Cuando el navegador abre 20-50 tarjetas a la vez contra `i.ibb.co`, el CDN gratuito
 * responde algunas con HTTP 503 + una imagen PNG azul de 1,115 bytes ("service unavailable").
 * Este módulo limita la concurrencia a 3 descargas simultáneas, detecta respuestas 503 o el
 * banner azul en caché, purga el caché del navegador (`cache: 'reload'`) y reintenta con backoff.
 */

const MAX_CONCURRENT = 3
const INTER_REQUEST_GAP_MS = 50
const RETRY_DELAYS_MS = [450, 950, 1800, 2800]

const resolvedCache = new Map() // rawUrl -> blob: URL
const inFlightMap = new Map()   // rawUrl -> Promise<string>
const queue = []
let activeWorkers = 0

export function isImgBbUrl(url) {
  return typeof url === 'string' && /^https?:\/\/[^/]*ibb\.co\//i.test(url.trim())
}

export function getCachedImgBbUrl(url) {
  if (!url) return ''
  return resolvedCache.get(url.trim()) || ''
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function fetchValidatedImgBbBlobUrl(url, forceReload = false) {
  let lastErr = new Error('No se pudo cargar la imagen')

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const res = await fetch(url, {
        mode: 'cors',
        // Primer intento usa caché HTTP saludable; reintentos fuerzan recarga para limpiar 503 cacheados por Edge/Chrome
        cache: attempt === 0 && !forceReload ? 'default' : 'reload',
      })

      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`)
      } else {
        const contentType = (res.headers.get('content-type') || '').toLowerCase()
        const blob = await res.blob()
        const isImgBbErrorBanner = contentType.includes('image/png') && blob.size > 0 && blob.size < 2500

        if (!isImgBbErrorBanner && blob.size > 0 && (!contentType || contentType.startsWith('image/'))) {
          return URL.createObjectURL(blob)
        }
        lastErr = new Error('ImgBB devolvió un placeholder temporal en lugar de la foto')
      }
    } catch (err) {
      lastErr = err
    }

    if (attempt < RETRY_DELAYS_MS.length) {
      await wait(RETRY_DELAYS_MS[attempt])
    }
  }

  throw lastErr
}

function pumpQueue() {
  while (activeWorkers < MAX_CONCURRENT && queue.length > 0) {
    const task = queue.shift()
    if (!task) continue

    if (resolvedCache.has(task.url)) {
      task.resolve(resolvedCache.get(task.url))
      continue
    }

    activeWorkers++
    fetchValidatedImgBbBlobUrl(task.url, task.forceReload)
      .then(blobUrl => {
        resolvedCache.set(task.url, blobUrl)
        task.resolve(blobUrl)
      })
      .catch(err => {
        task.reject(err)
      })
      .finally(() => {
        setTimeout(() => {
          activeWorkers = Math.max(0, activeWorkers - 1)
          pumpQueue()
        }, INTER_REQUEST_GAP_MS)
      })
  }
}

export function loadResilientImgBbUrl(rawUrl, forceReload = false) {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!url) return Promise.reject(new Error('URL vacía'))

  if (!isImgBbUrl(url)) {
    return Promise.resolve(url)
  }

  if (!forceReload && resolvedCache.has(url)) {
    return Promise.resolve(resolvedCache.get(url))
  }

  if (inFlightMap.has(url)) {
    return inFlightMap.get(url)
  }

  const promise = new Promise((resolve, reject) => {
    queue.push({ url, forceReload, resolve, reject })
    pumpQueue()
  }).finally(() => {
    inFlightMap.delete(url)
  })

  inFlightMap.set(url, promise)
  return promise
}

export function useResilientImgSrc(rawUrl, { eager = false, targetRef = null } = {}) {
  const cleanUrl = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  const needsQueue = isImgBbUrl(cleanUrl)

  const [inView, setInView] = useState(() => eager || !needsQueue || Boolean(getCachedImgBbUrl(cleanUrl)))
  const [attemptNonce, setAttemptNonce] = useState(0)
  const [state, setState] = useState(() => {
    if (!cleanUrl) return { src: '', status: 'error' }
    if (!needsQueue) return { src: cleanUrl, status: 'ready' }
    const cached = getCachedImgBbUrl(cleanUrl)
    return cached ? { src: cached, status: 'ready' } : { src: '', status: 'loading' }
  })

  // Observar visibilidad para no saturar la cola con tarjetas fuera de pantalla
  useEffect(() => {
    if (!needsQueue || eager || inView) return
    const el = targetRef?.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true)
      return
    }

    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setInView(true)
          observer.disconnect()
        }
      },
      { rootMargin: '260px 0px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [needsQueue, eager, inView, targetRef, cleanUrl])

  useEffect(() => {
    if (!cleanUrl) {
      setState({ src: '', status: 'error' })
      return
    }
    if (!needsQueue) {
      setState({ src: cleanUrl, status: 'ready' })
      return
    }

    const cached = getCachedImgBbUrl(cleanUrl)
    if (cached && attemptNonce === 0) {
      setState({ src: cached, status: 'ready' })
      return
    }

    if (!inView) {
      setState(prev => (prev.status === 'ready' ? prev : { src: '', status: 'loading' }))
      return
    }

    let cancelled = false
    setState({ src: '', status: 'loading' })

    loadResilientImgBbUrl(cleanUrl, attemptNonce > 0)
      .then(blobUrl => {
        if (!cancelled) setState({ src: blobUrl, status: 'ready' })
      })
      .catch(() => {
        if (!cancelled) setState({ src: '', status: 'error' })
      })

    return () => {
      cancelled = true
    }
  }, [cleanUrl, needsQueue, inView, attemptNonce])

  const retry = useCallback(() => {
    if (cleanUrl) {
      resolvedCache.delete(cleanUrl)
    }
    setInView(true)
    setAttemptNonce(n => n + 1)
  }, [cleanUrl])

  return { ...state, retry, needsQueue }
}

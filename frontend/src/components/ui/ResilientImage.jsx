import React, { useState, useEffect } from 'react'
import { RefreshCw } from 'lucide-react'
import { optimizedImageUrl } from '../../utils/imageUrl'
import styles from './ResilientImage.module.css'

const AUTO_RETRY_DELAYS_MS = [1500, 4000]

const withNonce = (url, n) => (n > 0 ? `${url}${url.includes('?') ? '&' : '?'}_r=${n}` : url)

export default function ResilientImage({
  src,
  alt = '',
  className = '',
  style,
  eager = false,
  width = 600,
  onLoad,
  onError,
}) {
  const baseUrl = optimizedImageUrl(src, width)
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setAttempt(0)
    setFailed(false)
  }, [baseUrl])

  const handleError = (e) => {
    if (attempt < AUTO_RETRY_DELAYS_MS.length) {
      const delay = AUTO_RETRY_DELAYS_MS[attempt]
      setTimeout(() => setAttempt((n) => n + 1), delay)
      return
    }
    setFailed(true)
    if (onError) onError(e)
  }

  if (!baseUrl) {
    return (
      <div className={styles.container}>
        <div className={styles.skeleton} />
      </div>
    )
  }

  return (
    <div className={styles.container}>
      {failed ? (
        <div className={styles.errorBox}>
          <span>No se pudo cargar la foto</span>
          <button
            type="button"
            className={styles.retryBtn}
            onClick={(e) => {
              e.stopPropagation()
              setFailed(false)
              setAttempt((n) => n + 1)
            }}
          >
            <RefreshCw size={12} />
            <span>Reintentar</span>
          </button>
        </div>
      ) : (
        <img
          key={attempt}
          src={withNonce(baseUrl, attempt)}
          alt={alt}
          className={className}
          style={style}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={onLoad}
          onError={handleError}
        />
      )}
    </div>
  )
}

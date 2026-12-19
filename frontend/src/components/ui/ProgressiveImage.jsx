import React, { useState, useEffect } from 'react'
import { RefreshCw } from 'lucide-react'
import { optimizedImageUrl } from '../../utils/imageUrl'
import styles from './ProgressiveImage.module.css'
import resilientStyles from './ResilientImage.module.css'

const AUTO_RETRY_DELAYS_MS = [1500, 4000]

const withNonce = (url, n) => (n > 0 ? `${url}${url.includes('?') ? '&' : '?'}_r=${n}` : url)

const ProgressiveImage = ({ src, placeholderSrc, alt, className = '', width = 1000 }) => {
  const baseUrl = optimizedImageUrl(src, width)
  const [isLoaded, setIsLoaded] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setIsLoaded(false)
    setAttempt(0)
    setFailed(false)
  }, [baseUrl])

  const handleError = () => {
    if (attempt < AUTO_RETRY_DELAYS_MS.length) {
      setTimeout(() => setAttempt((n) => n + 1), AUTO_RETRY_DELAYS_MS[attempt])
      return
    }
    setFailed(true)
  }

  return (
    <div className={`${styles.wrapper} ${className}`}>
      {placeholderSrc && placeholderSrc !== src && (
        <img
          src={placeholderSrc}
          alt={alt || ''}
          className={`${styles.placeholder} ${isLoaded ? styles.hidden : ''}`}
          aria-hidden="true"
        />
      )}

      {failed ? (
        <div className={resilientStyles.errorBox}>
          <span>Error al cargar imagen</span>
          <button
            type="button"
            className={resilientStyles.retryBtn}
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
      ) : baseUrl ? (
        <img
          key={attempt}
          src={withNonce(baseUrl, attempt)}
          alt={alt || ''}
          className={`${styles.hdImage} ${isLoaded ? styles.loaded : ''}`}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setIsLoaded(true)}
          onError={handleError}
        />
      ) : null}
    </div>
  )
}

export default ProgressiveImage

import React, { useState, useEffect, useRef } from 'react'
import { RefreshCw } from 'lucide-react'
import { useResilientImgSrc } from '../../utils/imgbbLoader'
import styles from './ProgressiveImage.module.css'
import resilientStyles from './ResilientImage.module.css'

const ProgressiveImage = ({ src, placeholderSrc, alt, className = '' }) => {
  const wrapperRef = useRef(null)
  const [isLoaded, setIsLoaded] = useState(false)
  const { src: resolvedSrc, status, retry } = useResilientImgSrc(src, {
    targetRef: wrapperRef,
  })

  useEffect(() => {
    setIsLoaded(false)
  }, [src, resolvedSrc])

  return (
    <div ref={wrapperRef} className={`${styles.wrapper} ${className}`}>
      {placeholderSrc && placeholderSrc !== src && (
        <img
          src={placeholderSrc}
          alt={alt || ''}
          className={`${styles.placeholder} ${isLoaded ? styles.hidden : ''}`}
          aria-hidden="true"
        />
      )}

      {status === 'ready' && resolvedSrc ? (
        <img
          src={resolvedSrc}
          alt={alt || ''}
          className={`${styles.hdImage} ${isLoaded ? styles.loaded : ''}`}
          onLoad={() => setIsLoaded(true)}
          decoding="async"
        />
      ) : status === 'error' ? (
        <div className={resilientStyles.errorBox}>
          <span>Error al cargar imagen</span>
          <button
            type="button"
            className={resilientStyles.retryBtn}
            onClick={(e) => {
              e.stopPropagation()
              retry()
            }}
          >
            <RefreshCw size={12} />
            <span>Reintentar</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}

export default ProgressiveImage

import React, { useRef } from 'react'
import { RefreshCw } from 'lucide-react'
import { useResilientImgSrc } from '../../utils/imgbbLoader'
import styles from './ResilientImage.module.css'

export default function ResilientImage({
  src,
  alt = '',
  className = '',
  style,
  eager = false,
  onLoad,
  onError,
}) {
  const containerRef = useRef(null)
  const { src: resolvedSrc, status, retry } = useResilientImgSrc(src, {
    eager,
    targetRef: containerRef,
  })

  return (
    <div ref={containerRef} className={styles.container}>
      {status === 'ready' && resolvedSrc ? (
        <img
          src={resolvedSrc}
          alt={alt}
          className={className}
          style={style}
          decoding="async"
          onLoad={onLoad}
          onError={(e) => {
            if (onError) onError(e)
          }}
        />
      ) : status === 'error' ? (
        <div className={styles.errorBox}>
          <span>No se pudo cargar la foto</span>
          <button
            type="button"
            className={styles.retryBtn}
            onClick={(e) => {
              e.stopPropagation()
              retry()
            }}
          >
            <RefreshCw size={12} />
            <span>Reintentar</span>
          </button>
        </div>
      ) : (
        <div className={styles.skeleton} aria-label="Cargando imagen..." />
      )}
    </div>
  )
}

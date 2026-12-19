import React, { useState, useEffect, useRef } from 'react'
import { Upload, X, AlertTriangle, Trash2 } from 'lucide-react'
import { uploadImage } from '../../services/cloudinaryService'
import { filenameToDraftName } from '../../utils/productMediaUtils'
import styles from '../../pages/admin/AdminProductos.module.css'
import { backdropClose } from '../../utils/backdropClose'

const MAX_BATCH_SIZE = 60

export default function BulkProductUploaderModal({ isOpen, onClose, categories = [], onBulkSave }) {
  const [defaultCategory, setDefaultCategory] = useState(categories[0]?.id || 'facial')
  const [defaultBrand, setDefaultBrand] = useState('Catheryne Ríos Luxury')

  const [fileEntries, setFileEntries] = useState([])
  const fileInputRef = useRef(null)

  const [isProcessing, setIsProcessing] = useState(false)
  const [progress, setProgress] = useState({ current: 0, total: 0 })
  const [feedback, setFeedback] = useState(null)

  useEffect(() => {
    if (isOpen && categories.length > 0 && !categories.some(c => c.id === defaultCategory)) {
      setDefaultCategory(categories[0].id)
    }
  }, [isOpen, categories, defaultCategory])

  // Limpiar ObjectURLs al desmontar o cuando cambia la lista
  useEffect(() => {
    return () => {
      fileEntries.forEach(entry => {
        if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl)
      })
    }
  }, [fileEntries])

  if (!isOpen) return null

  const resetAndClose = () => {
    if (isProcessing) return
    setFileEntries([])
    setProgress({ current: 0, total: 0 })
    setFeedback(null)
    onClose()
  }

  const handleSelectFiles = (fileList) => {
    setFeedback(null)
    const incoming = Array.from(fileList || []).filter(f => f.type?.startsWith('image/'))
    if (incoming.length === 0) {
      setFeedback({ type: 'error', text: 'Solo se admiten archivos de imagen (JPG, PNG, WEBP).' })
      return
    }

    setFileEntries(prev => {
      const remainingSlots = Math.max(0, MAX_BATCH_SIZE - prev.length)
      const accepted = incoming.slice(0, remainingSlots)
      if (incoming.length > remainingSlots) {
        setFeedback({
          type: 'warning',
          text: `Se agregaron ${accepted.length} fotos. El máximo por lote es ${MAX_BATCH_SIZE} productos.`,
        })
      }
      const nextEntries = accepted.map((file, idx) => ({
        id: `${file.name}-${file.size}-${Date.now()}-${idx}`,
        file,
        name: filenameToDraftName(file.name, prev.length + idx),
        previewUrl: URL.createObjectURL(file),
      }))
      return [...prev, ...nextEntries]
    })
  }

  const handleUpdateFileName = (id, value) => {
    setFileEntries(prev => prev.map(e => (e.id === id ? { ...e, name: value } : e)))
  }

  const handleRemoveFile = (id) => {
    setFileEntries(prev => prev.filter(e => e.id !== id))
  }

  const handleSaveFilesBatch = async (e) => {
    e.preventDefault()
    if (fileEntries.length === 0 || isProcessing) return

    setIsProcessing(true)
    setFeedback(null)
    setProgress({ current: 0, total: fileEntries.length })

    const uploadedItems = []
    const failedIds = new Set()

    for (let i = 0; i < fileEntries.length; i++) {
      const entry = fileEntries[i]
      try {
        const res = await uploadImage(entry.file)
        uploadedItems.push({
          name: (entry.name || '').trim() || `Borrador por nombrar #${i + 1}`,
          category: defaultCategory,
          brand: (defaultBrand || '').trim() || 'Catheryne Ríos Luxury',
          price: 0,
          stock: 0,
          image: res.url,
          active: false,
        })
      } catch {
        failedIds.add(entry.id)
      }
      setProgress({ current: i + 1, total: fileEntries.length })
    }

    try {
      if (uploadedItems.length === 0) {
        setFeedback({
          type: 'error',
          text: 'No se pudo subir ninguna imagen. Verifica tu conexión o el tamaño de las fotos e inténtalo de nuevo.',
        })
        return
      }

      const result = await onBulkSave({ items: uploadedItems })
      const createdCount = result?.createdCount ?? uploadedItems.length

      if (failedIds.size > 0) {
        // Se queda en la lista solo lo que falló, para reintentar sin duplicar lo ya creado
        const failedFiles = fileEntries.filter(en => failedIds.has(en.id))
        setFileEntries(prev => prev.filter(en => failedIds.has(en.id)))
        setFeedback({
          type: 'warning',
          text: `Se crearon ${createdCount} borradores ocultos. ${failedIds.size} foto(s) fallaron (${failedFiles
            .slice(0, 3)
            .map(f => f.file.name)
            .join(', ')}). Quedan en la lista: pulsa "Subir" para reintentarlas.`,
        })
      } else {
        resetAndClose()
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err?.message || 'Error al guardar los borradores en el inventario.' })
    } finally {
      setIsProcessing(false)
    }
  }

  const progressPct = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0

  return (
    <div className={styles.modalOverlay} {...backdropClose(resetAndClose)}>
      <div className={`${styles.modalCard} ${styles.bulkModalCard}`} onClick={e => e.stopPropagation()}>
        <div className={styles.bulkModalHeader}>
          <div>
            <h3>Carga Masiva de Borradores</h3>
            <p>
              Sube muchas fotos ahora sin necesidad de tener nombres ni precios todavía. Quedan{' '}
              <strong>ocultos en Borradores ($0 COP)</strong> hasta que los completes.
            </p>
          </div>
          <button
            type="button"
            className={styles.bulkCloseBtn}
            onClick={resetAndClose}
            disabled={isProcessing}
            aria-label="Cerrar carga masiva"
          >
            <X size={18} />
          </button>
        </div>

        {/* Metadatos base del lote */}
        <div className={styles.formRowTwo} style={{ marginBottom: '14px' }}>
          <div className={styles.formGroup}>
            <label>Categoría Inicial del Lote</label>
            <select
              value={defaultCategory}
              onChange={e => setDefaultCategory(e.target.value)}
              disabled={isProcessing}
            >
              {categories.map(c => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div className={styles.formGroup}>
            <label>Marca Inicial (Opcional)</label>
            <input
              type="text"
              value={defaultBrand}
              onChange={e => setDefaultBrand(e.target.value)}
              placeholder="Ej: Catheryne Ríos Luxury"
              disabled={isProcessing}
            />
          </div>
        </div>

        {feedback && (
          <div
            className={`${styles.bulkFeedbackBanner} ${
              feedback.type === 'error'
                ? styles.bulkFeedbackError
                : feedback.type === 'warning'
                ? styles.bulkFeedbackWarn
                : styles.bulkFeedbackOk
            }`}
          >
            <AlertTriangle size={16} style={{ flexShrink: 0 }} />
            <span>{feedback.text}</span>
          </div>
        )}

        <form onSubmit={handleSaveFilesBatch} className={styles.modalForm}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: 'none' }}
            onChange={e => {
              handleSelectFiles(e.target.files)
              e.target.value = ''
            }}
          />

          <div
            className={styles.bulkDropZone}
            onClick={() => !isProcessing && fileInputRef.current?.click()}
            onDragOver={e => e.preventDefault()}
            onDrop={e => {
              e.preventDefault()
              if (!isProcessing && e.dataTransfer?.files?.length) {
                handleSelectFiles(e.dataTransfer.files)
              }
            }}
          >
            <Upload size={26} color="#D4AF37" />
            <div>
              <strong>Haz clic o arrastra hasta {MAX_BATCH_SIZE} fotos a la vez</strong>
              <span>
                Elige las fotos de tu galería o de una carpeta de tu computador. Se optimizan automáticamente.
              </span>
            </div>
          </div>

          {fileEntries.length > 0 && (
            <div className={styles.bulkItemsList}>
              <div className={styles.bulkListHeader}>
                <span>{fileEntries.length} foto(s) lista(s) como borrador</span>
                <button
                  type="button"
                  className={styles.bulkClearBtn}
                  onClick={() => setFileEntries([])}
                  disabled={isProcessing}
                >
                  Limpiar lista
                </button>
              </div>

              <div className={styles.bulkItemsScroll}>
                {fileEntries.map((entry, idx) => (
                  <div key={entry.id} className={styles.bulkItemRow}>
                    <img src={entry.previewUrl} alt={`Vista previa ${idx + 1}`} className={styles.bulkThumb} />
                    <div className={styles.bulkItemMeta}>
                      <input
                        type="text"
                        value={entry.name}
                        onChange={e => handleUpdateFileName(entry.id, e.target.value)}
                        placeholder={`Borrador por nombrar #${idx + 1}`}
                        disabled={isProcessing}
                        aria-label={`Nombre temporal producto ${idx + 1}`}
                      />
                      <span className={styles.bulkFilenameHint}>{entry.file.name} · Precio $0 (Borrador)</span>
                    </div>
                    <button
                      type="button"
                      className={styles.bulkRemoveItemBtn}
                      onClick={() => handleRemoveFile(entry.id)}
                      disabled={isProcessing}
                      aria-label="Quitar foto"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {isProcessing && (
            <div className={styles.bulkProgressBox}>
              <div className={styles.bulkProgressTop}>
                <span>Subiendo y optimizando fotos...</span>
                <span>{progress.current} / {progress.total} ({progressPct}%)</span>
              </div>
              <div className={styles.bulkProgressTrack}>
                <div className={styles.bulkProgressBar} style={{ width: `${progressPct}%` }} />
              </div>
            </div>
          )}

          <div className={styles.modalBtnGroup}>
            <button type="button" className={styles.cancelBtn} onClick={resetAndClose} disabled={isProcessing}>
              Cancelar
            </button>
            <button
              type="submit"
              className={styles.saveBtn}
              disabled={fileEntries.length === 0 || isProcessing}
            >
              {isProcessing
                ? `Subiendo ${progress.current}/${progress.total}...`
                : `Subir ${fileEntries.length || ''} Borradores`}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

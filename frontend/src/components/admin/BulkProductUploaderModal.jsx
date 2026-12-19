import React, { useState, useEffect, useMemo, useRef } from 'react'
import { Upload, Link2, FolderUp, X, CheckCircle2, AlertTriangle, Trash2, Sparkles } from 'lucide-react'
import { uploadImage } from '../../services/cloudinaryService'
import { filenameToDraftName, parseBulkImageLinksText } from '../../utils/productMediaUtils'
import styles from '../../pages/admin/AdminProductos.module.css'
import { backdropClose } from '../../utils/backdropClose'

const MAX_BATCH_SIZE = 60

export default function BulkProductUploaderModal({ isOpen, onClose, categories = [], onBulkSave }) {
  const [mode, setMode] = useState('files') // 'files' | 'drive'
  const [defaultCategory, setDefaultCategory] = useState(categories[0]?.id || 'facial')
  const [defaultBrand, setDefaultBrand] = useState('Catheryne Ríos Luxury')

  // Modo Archivos locales
  const [fileEntries, setFileEntries] = useState([])
  const fileInputRef = useRef(null)

  // Modo Enlaces Drive / URLs
  const [linksText, setLinksText] = useState('')
  const [driveBrokenIds, setDriveBrokenIds] = useState(() => new Set())

  // Estado de proceso
  const [isProcessing, setIsProcessing] = useState(false)
  const [progress, setProgress] = useState({ current: 0, total: 0 })
  const [feedback, setFeedback] = useState(null)

  useEffect(() => {
    if (isOpen && categories.length > 0 && !categories.some(c => c.id === defaultCategory)) {
      setDefaultCategory(categories[0].id)
    }
  }, [isOpen, categories, defaultCategory])

  // Limpiar ObjectURLs al desmontar o cerrar
  useEffect(() => {
    return () => {
      fileEntries.forEach(entry => {
        if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl)
      })
    }
  }, [fileEntries])

  const parsedLinks = useMemo(() => parseBulkImageLinksText(linksText), [linksText])
  const validLinks = useMemo(() => parsedLinks.filter(item => item.ok).slice(0, MAX_BATCH_SIZE), [parsedLinks])
  const invalidLinks = useMemo(() => parsedLinks.filter(item => !item.ok), [parsedLinks])

  if (!isOpen) return null

  const resetAndClose = () => {
    if (isProcessing) return
    fileEntries.forEach(entry => {
      if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl)
    })
    setFileEntries([])
    setLinksText('')
    setDriveBrokenIds(new Set())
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
    setFileEntries(prev => {
      const target = prev.find(e => e.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter(e => e.id !== id)
    })
  }

  const handleSaveFilesBatch = async (e) => {
    e.preventDefault()
    if (fileEntries.length === 0 || isProcessing) return

    setIsProcessing(true)
    setFeedback(null)
    setProgress({ current: 0, total: fileEntries.length })

    const uploadedItems = []
    const failedNames = []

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
        failedNames.push(entry.file.name)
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

      if (failedNames.length > 0) {
        setFeedback({
          type: 'warning',
          text: `Se crearon ${createdCount} borradores ocultos. ${failedNames.length} foto(s) fallaron al subir: ${failedNames.slice(0, 3).join(', ')}.`,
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

  const handleSaveDriveLinksBatch = async (e) => {
    e.preventDefault()
    if (validLinks.length === 0 || isProcessing) return

    setIsProcessing(true)
    setFeedback(null)
    try {
      const items = validLinks.map((entry, idx) => ({
        name: entry.name || `Borrador Drive #${idx + 1}`,
        category: defaultCategory,
        brand: (defaultBrand || '').trim() || 'Catheryne Ríos Luxury',
        price: 0,
        stock: 0,
        image: entry.url,
        active: false,
      }))

      await onBulkSave({ items })
      resetAndClose()
    } catch (err) {
      setFeedback({ type: 'error', text: err?.message || 'No se pudieron guardar los borradores.' })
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

        {/* Selector de Modo */}
        <div className={styles.bulkTabs}>
          <button
            type="button"
            className={`${styles.bulkTabBtn} ${mode === 'files' ? styles.bulkTabActive : ''}`}
            onClick={() => { setMode('files'); setFeedback(null) }}
            disabled={isProcessing}
          >
            <FolderUp size={16} />
            Subir Varias Fotos (PC / Celular)
          </button>
          <button
            type="button"
            className={`${styles.bulkTabBtn} ${mode === 'drive' ? styles.bulkTabActive : ''}`}
            onClick={() => { setMode('drive'); setFeedback(null) }}
            disabled={isProcessing}
          >
            <Link2 size={16} />
            Pegar Enlaces de Google Drive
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

        {mode === 'files' ? (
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
                  Ideal si descargaste tu carpeta de Google Drive. Las fotos se optimizan a WebP automáticamente.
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
                    onClick={() => {
                      fileEntries.forEach(en => en.previewUrl && URL.revokeObjectURL(en.previewUrl))
                      setFileEntries([])
                    }}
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
        ) : (
          <form onSubmit={handleSaveDriveLinksBatch} className={styles.modalForm}>
            <div className={styles.bulkDriveTip}>
              <Sparkles size={15} color="#D4AF37" style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <strong>Cómo usar enlaces de Google Drive:</strong>
                <p>
                  Pega un enlace por línea (de archivos individuales compartidos como{' '}
                  <em>&ldquo;Cualquier persona con el enlace&rdquo;</em>). Opcionalmente escribe{' '}
                  <code>Nombre | Enlace</code>. Si prefieres subir una carpeta completa de una vez, descárgala en ZIP y
                  usa la pestaña <strong>Subir Varias Fotos</strong>.
                </p>
              </div>
            </div>

            <div className={styles.formGroup}>
              <label>Enlaces de Imágenes (1 por línea, máx. {MAX_BATCH_SIZE})</label>
              <textarea
                rows={5}
                value={linksText}
                onChange={e => setLinksText(e.target.value)}
                placeholder={
                  'https://drive.google.com/file/d/1AbCdEfGh.../view?usp=sharing\nSerum Facial | https://drive.google.com/file/d/2XyZ.../view'
                }
                disabled={isProcessing}
              />
            </div>

            {invalidLinks.length > 0 && (
              <div className={styles.bulkFeedbackBanner + ' ' + styles.bulkFeedbackError}>
                <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                <span>
                  {invalidLinks[0].reason}
                  {invalidLinks.length > 1 ? ` (+${invalidLinks.length - 1} enlace(s) más con error)` : ''}
                </span>
              </div>
            )}

            {validLinks.length > 0 && (
              <div className={styles.bulkPreviewGridWrap}>
                <div className={styles.bulkListHeader}>
                  <span>
                    <CheckCircle2 size={14} color="#10B981" style={{ verticalAlign: 'middle', marginRight: '6px' }} />
                    {validLinks.length} imagen(es) válida(s) lista(s) como borrador
                  </span>
                </div>
                <div className={styles.bulkPreviewGrid}>
                  {validLinks.map((item, idx) => (
                    <div key={item.id} className={styles.bulkPreviewCard}>
                      <img
                        src={item.url}
                        alt={item.name}
                        onError={() =>
                          setDriveBrokenIds(prev => {
                            const next = new Set(prev)
                            next.add(item.id)
                            return next
                          })
                        }
                      />
                      <span className={styles.bulkPreviewLabel} title={item.name}>
                        {driveBrokenIds.has(item.id) ? '⚠ Permiso Drive' : item.name || `#${idx + 1}`}
                      </span>
                    </div>
                  ))}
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
                disabled={validLinks.length === 0 || isProcessing}
              >
                {isProcessing ? 'Guardando...' : `Guardar ${validLinks.length || ''} Borradores`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

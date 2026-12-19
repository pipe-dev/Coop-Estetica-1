/**
 * Comportamiento estándar para el fondo oscuro (overlay) de un modal:
 *
 *  - Cierra SOLO si el clic empezó y terminó en el fondo. Así, si seleccionas texto dentro
 *    del modal y sueltas el mouse afuera, el modal NO se cierra (antes sí lo hacía).
 *  - La tecla Esc cierra el modal que esté más arriba.
 *  - Mientras hay un modal abierto, la página de fondo no se desplaza.
 *
 * Uso:  <div className={styles.modalOverlay} {...backdropClose(() => setShow(false))}> ... </div>
 */

const openModals = new Map() // elemento -> función de cierre
let pressedTarget = null
let lockedByUs = false

const syncScrollLock = () => {
  if (typeof document === 'undefined') return
  if (openModals.size > 0 && !lockedByUs) {
    lockedByUs = true
    document.body.style.overflow = 'hidden'
  } else if (openModals.size === 0 && lockedByUs) {
    lockedByUs = false
    document.body.style.overflow = ''
  }
}

if (typeof window !== 'undefined' && !window.__backdropEscBound) {
  window.__backdropEscBound = true
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || openModals.size === 0) return
    const closers = [...openModals.values()]
    const closeTop = closers[closers.length - 1]
    if (typeof closeTop === 'function') closeTop()
  })
}

export function backdropClose(onClose) {
  let element = null
  return {
    ref: (node) => {
      if (node) {
        element = node
        openModals.set(node, onClose)
      } else if (element) {
        openModals.delete(element)
        element = null
      }
      syncScrollLock()
    },
    onPointerDown: (e) => {
      pressedTarget = e.target
    },
    onClick: (e) => {
      const startedAndEndedOnBackdrop = e.target === e.currentTarget && pressedTarget === e.currentTarget
      pressedTarget = null
      if (startedAndEndedOnBackdrop) onClose()
    },
  }
}

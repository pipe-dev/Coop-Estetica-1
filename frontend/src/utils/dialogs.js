// Avisos y preguntas propios de la app (reemplazan alert / confirm / prompt del navegador).
// Se usan igual: notify('texto'), await confirmDialog('¿seguro?'), await promptDialog('¿por qué?').
const EVENT = 'spa_dialog'

const send = (detail) => {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(EVENT, { detail }))
}

export const DIALOG_EVENT = EVENT

/** Aviso que no bloquea. El tipo se deduce del texto si no se indica. */
export function notify(message, type) {
  const text = String(message ?? '')
  const kind = type || (/^(error|no se pudo|no se puede|no tienes|solo |falt|debes|ingresa|elige|escribe|por favor|sin conexi|acceso|demasiados)/i.test(text.trim()) ? 'error' : 'info')
  send({ kind: 'toast', type: kind, message: text })
}

/** Pregunta Sí / No. Devuelve true o false. */
export function confirmDialog(message, { confirmLabel = 'Sí, continuar', cancelLabel = 'Cancelar' } = {}) {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') return resolve(false)
    send({ kind: 'confirm', message: String(message ?? ''), confirmLabel, cancelLabel, resolve })
  })
}

/** Pide un texto. Devuelve el texto escrito o null si se cancela. */
export function promptDialog(message, { confirmLabel = 'Aceptar', cancelLabel = 'Cancelar', placeholder = '' } = {}) {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') return resolve(null)
    send({ kind: 'prompt', message: String(message ?? ''), confirmLabel, cancelLabel, placeholder, resolve })
  })
}

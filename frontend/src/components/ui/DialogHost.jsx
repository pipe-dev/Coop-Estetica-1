import React, { useEffect, useRef, useState } from 'react'
import { DIALOG_EVENT } from '../../utils/dialogs'

const overlay = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', zIndex: 100000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }
const card = { background: '#161616', color: '#fff', border: '1px solid rgba(212,175,55,0.35)', borderRadius: 14, padding: 20, width: '100%', maxWidth: 440, boxShadow: '0 20px 60px rgba(0,0,0,0.6)' }
const btn = { border: 'none', borderRadius: 8, padding: '10px 16px', fontWeight: 700, cursor: 'pointer', fontSize: '0.9rem' }

export default function DialogHost() {
  const [toasts, setToasts] = useState([])
  const [dialog, setDialog] = useState(null)
  const [text, setText] = useState('')
  const queue = useRef([])
  const idRef = useRef(0)

  const openNext = () => {
    const next = queue.current.shift() || null
    setText('')
    setDialog(next)
  }

  useEffect(() => {
    const onEvent = (e) => {
      const d = e.detail
      if (d.kind === 'toast') {
        const id = ++idRef.current
        setToasts(prev => [...prev.slice(-3), { id, ...d }])
        setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), d.type === 'error' ? 7000 : 4500)
        return
      }
      setDialog(current => {
        if (current) { queue.current.push(d); return current }
        return d
      })
    }
    window.addEventListener(DIALOG_EVENT, onEvent)
    return () => window.removeEventListener(DIALOG_EVENT, onEvent)
  }, [])

  const close = (value) => {
    dialog?.resolve?.(value)
    openNext()
  }

  return (
    <>
      <div style={{ position: 'fixed', top: 12, right: 12, zIndex: 100001, display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 'min(92vw, 380px)' }} aria-live="polite">
        {toasts.map(t => (
          <div key={t.id} role={t.type === 'error' ? 'alert' : 'status'}
            onClick={() => setToasts(prev => prev.filter(x => x.id !== t.id))}
            style={{ background: t.type === 'error' ? '#5a1d14' : '#1d3b2a', border: `1px solid ${t.type === 'error' ? '#c0392b' : '#27ae60'}`, color: '#fff', borderRadius: 10, padding: '10px 14px', fontSize: '0.88rem', lineHeight: 1.4, cursor: 'pointer', whiteSpace: 'pre-line', boxShadow: '0 8px 24px rgba(0,0,0,0.5)' }}>
            {t.message}
          </div>
        ))}
      </div>

      {dialog && (
        <div style={overlay} onClick={() => close(dialog.kind === 'confirm' ? false : null)}>
          <form
            style={card}
            onClick={e => e.stopPropagation()}
            onSubmit={e => { e.preventDefault(); close(dialog.kind === 'confirm' ? true : text.trim()) }}
          >
            <p style={{ margin: '0 0 14px', whiteSpace: 'pre-line', lineHeight: 1.5, fontSize: '0.95rem' }}>{dialog.message}</p>
            {dialog.kind === 'prompt' && (
              <input
                autoFocus
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder={dialog.placeholder}
                maxLength={150}
                style={{ width: '100%', boxSizing: 'border-box', background: '#0d0d0d', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 8, padding: '10px 12px', marginBottom: 14 }}
              />
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" style={{ ...btn, background: 'transparent', color: '#ccc', border: '1px solid rgba(255,255,255,0.25)' }} onClick={() => close(dialog.kind === 'confirm' ? false : null)}>
                {dialog.cancelLabel}
              </button>
              <button type="submit" autoFocus={dialog.kind === 'confirm'} style={{ ...btn, background: '#D4AF37', color: '#111' }} disabled={dialog.kind === 'prompt' && !text.trim()}>
                {dialog.confirmLabel}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { CartProvider } from './context/CartContext'
import { AdminProvider } from './context/AdminContext'
import './index.css'
import App from './App.jsx'

// UX: evita que la rueda del mouse cambie sin querer el valor de un campo numérico enfocado
// (precios, stock, comisiones), que es una causa común de datos corruptos sin darse cuenta.
document.addEventListener(
  'wheel',
  () => {
    const el = document.activeElement
    if (el instanceof HTMLInputElement && el.type === 'number') el.blur()
  },
  { passive: true },
)

// UX: anti doble-envío. Si un formulario se envía dos veces en menos de 1.5 s CON LOS MISMOS DATOS
// (doble toque), se ignora el segundo envío. Evita citas, ventas o movimientos de caja duplicados.
// Si la persona cambió algo entre un envío y otro (por ejemplo escribió el PIN que se le pidió o corrigió
// el efectivo recibido), no es un doble toque y sí se envía.
const lastSubmit = new WeakMap() // formulario -> { at, fingerprint }
const formFingerprint = (form) => {
  let text = ''
  for (const el of form.elements || []) {
    text += (el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : String(el.value ?? '')) + '\u0001'
  }
  // Solo se guarda una huella corta (no los valores, que pueden incluir un PIN)
  let hash = 5381
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0
  return `${text.length}:${hash}`
}
document.addEventListener(
  'submit',
  (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement)) return
    const now = Date.now()
    const fingerprint = formFingerprint(form)
    const prev = lastSubmit.get(form)
    if (prev && now - prev.at < 1500 && prev.fingerprint === fingerprint) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    lastSubmit.set(form, { at: now, fingerprint })
  },
  true,
)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AdminProvider>
        <CartProvider>
          <App />
        </CartProvider>
      </AdminProvider>
    </BrowserRouter>
  </StrictMode>,
)

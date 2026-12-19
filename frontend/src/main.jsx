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

// UX: anti doble-envío. Si un formulario se envía dos veces en menos de 1.5 s (doble toque),
// se ignora el segundo envío. Evita citas, ventas o movimientos de caja duplicados.
const lastSubmitAt = new WeakMap()
document.addEventListener(
  'submit',
  (e) => {
    const form = e.target
    const now = Date.now()
    if (now - (lastSubmitAt.get(form) || 0) < 1500) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    lastSubmitAt.set(form, now)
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

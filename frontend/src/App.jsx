import { useEffect, useState, lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { AnimatePresence } from 'framer-motion'
import Navbar from './components/layout/Navbar'
import Footer from './components/layout/Footer'
import PageTransition from './components/layout/PageTransition'
import ScrollToTop from './components/layout/ScrollToTop'
import Home from './pages/Home' // Home se mantiene síncrono para renderizado inmediato
import AdManager from './components/ui/AdManager'
import CartDrawer from './components/ui/CartDrawer'
import ErrorBoundary from './components/ui/ErrorBoundary'
import { initGlobalErrorTelemetry } from './services/telemetry'
import { useAdmin } from './context/AdminContext'

// Carga perezosa con reintento automático y auto-recarga ante despliegues de nuevos chunks
const lazyWithRetry = (importFn) => {
  const Component = lazy(async () => {
    try {
      return await importFn()
    } catch (error) {
      console.warn('[Vite Lazy] Fallo al cargar módulo remoto, sincronizando versión fresca:', error)
      const reloadKey = 'spa_chunk_reload_ts'
      const lastReload = sessionStorage.getItem(reloadKey)
      const now = Date.now()
      if (!lastReload || now - parseInt(lastReload, 10) > 15000) {
        sessionStorage.setItem(reloadKey, String(now))
        window.location.reload()
        return new Promise(() => {}) // Mantener en espera mientras el navegador recarga
      }
      throw error
    }
  })
  // Permite descargar el módulo por adelantado sin renderizarlo (ignora errores)
  Component.preload = () => importFn().catch(() => {})
  return Component
}

// Lazy Loading de páginas secundarias para aligerar en un 70% el bundle inicial en gama baja
const Shop = lazyWithRetry(() => import('./pages/Shop'))
const Services = lazyWithRetry(() => import('./pages/Services'))
const About = lazyWithRetry(() => import('./pages/About'))
const Booking = lazyWithRetry(() => import('./pages/Booking'))
const GiftCards = lazyWithRetry(() => import('./pages/GiftCards'))
const Contact = lazyWithRetry(() => import('./pages/Contact'))

// Lazy Loading de la Suite de Administración (evita cargar código administrativo en el cliente público)
const AdminLayout = lazyWithRetry(() => import('./components/admin/AdminLayout'))
const AdminDashboard = lazyWithRetry(() => import('./pages/admin/AdminDashboard'))
const AdminAgenda = lazyWithRetry(() => import('./pages/admin/AdminAgenda'))
const AdminCaja = lazyWithRetry(() => import('./pages/admin/AdminCaja'))
const AdminEquipo = lazyWithRetry(() => import('./pages/admin/AdminEquipo'))
const AdminServicios = lazyWithRetry(() => import('./pages/admin/AdminServicios'))
const AdminNotificaciones = lazyWithRetry(() => import('./pages/admin/AdminNotificaciones'))
const AdminHistorial = lazyWithRetry(() => import('./pages/admin/AdminHistorial'))
const AdminClientes = lazyWithRetry(() => import('./pages/admin/AdminClientes'))
const AdminProductos = lazyWithRetry(() => import('./pages/admin/AdminProductos'))
const AdminConfiguracion = lazyWithRetry(() => import('./pages/admin/AdminConfiguracion'))
const AdminTelemetria = lazyWithRetry(() => import('./pages/admin/AdminTelemetria'))
import DialogHost from './components/ui/DialogHost'
const AdminUsuarios = lazyWithRetry(() => import('./pages/admin/AdminUsuarios'))

const ADMIN_ROUTE_TABS = [
  { path: '/admin', component: AdminDashboard },
  { path: '/admin/agenda', component: AdminAgenda },
  { path: '/admin/caja', component: AdminCaja },
  { path: '/admin/historial', component: AdminHistorial },
  { path: '/admin/clientes', component: AdminClientes },
  { path: '/admin/equipo', component: AdminEquipo },
  { path: '/admin/servicios', component: AdminServicios },
  { path: '/admin/productos', component: AdminProductos },
  { path: '/admin/notificaciones', component: AdminNotificaciones },
  { path: '/admin/configuracion', component: AdminConfiguracion },
  { path: '/admin/usuarios', component: AdminUsuarios },
  { path: '/admin/telemetria', component: AdminTelemetria },
]

// Inicializar telemetría global de runtime en cliente
initGlobalErrorTelemetry()

const RouteFallback = () => (
  <div style={{ minHeight: '80vh', backgroundColor: '#0D0D0D', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
    <div style={{ width: '32px', height: '32px', border: '2px solid rgba(212,175,55,0.2)', borderTopColor: '#D4AF37', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
  </div>
)

function App() {
  const location = useLocation()
  const { backendWaking } = useAdmin()
  const isPatrocinador = location.pathname === '/patrocinador'
  const isBooking = location.pathname === '/reservar'
  const isAdmin = location.pathname.startsWith('/admin')
  const [showDelayedNav, setShowDelayedNav] = useState(false)

  // Al entrar al panel, descargar todas las pestañas del admin por adelantado. Así, si se publica una
  // versión nueva mientras trabajas, cambiar de pestaña NO fuerza una recarga que borre lo que escribías.
  useEffect(() => {
    if (!isAdmin) return undefined
    const timer = setTimeout(() => ADMIN_ROUTE_TABS.forEach((tab) => tab.component.preload?.()), 1500)
    return () => clearTimeout(timer)
  }, [isAdmin])

  useEffect(() => {
    if (location.pathname === '/' || isAdmin) {
      document.body.style.backgroundColor = 'var(--color-black)'
    } else if (location.pathname === '/patrocinador') {
      document.body.style.backgroundColor = '#070D1E'
    } else {
      document.body.style.backgroundColor = 'var(--color-cream)'
    }
  }, [location.pathname, isAdmin])

  // Show navbar 5s after loading finishes (~3s load + 5s delay = 8s total)
  useEffect(() => {
    if (isPatrocinador) {
      setShowDelayedNav(false)
      const timer = setTimeout(() => setShowDelayedNav(true), 8000)
      return () => clearTimeout(timer)
    } else {
      setShowDelayedNav(false)
    }
  }, [isPatrocinador])

  const showNavbar = (!isPatrocinador || showDelayedNav) && !isAdmin
  const routeAnimationKey = isAdmin ? '/admin' : location.pathname

  return (
    <>
      <ScrollToTop />
      <DialogHost />
      {showNavbar && <Navbar />}
      <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <AnimatePresence mode="wait">
            <Routes location={location} key={routeAnimationKey}>
              <Route path="/" element={<PageTransition><Home /></PageTransition>} />
              <Route path="/tienda" element={<PageTransition><Shop /></PageTransition>} />
              <Route path="/servicios" element={<PageTransition><Services /></PageTransition>} />
              <Route path="/nosotros" element={<PageTransition><About /></PageTransition>} />
              <Route path="/reservar" element={<PageTransition><Booking /></PageTransition>} />
              <Route path="/gift-cards" element={<PageTransition><GiftCards /></PageTransition>} />
              <Route path="/patrocinador" element={<PageTransition><Contact /></PageTransition>} />
              <Route path="/contacto" element={<Navigate to="/patrocinador" replace />} />

              {/* ADMIN SUITE ROUTES (Mantiene las pestañas visitadas vivas en memoria) */}
              <Route path="/admin/*" element={<AdminLayout adminTabs={ADMIN_ROUTE_TABS} />} />
            </Routes>
          </AnimatePresence>
        </Suspense>
      </ErrorBoundary>
      {!isPatrocinador && !isBooking && !isAdmin && <Footer />}
      {!isPatrocinador && !isBooking && !isAdmin && <AdManager />}
      {!isAdmin && <CartDrawer />}
      {backendWaking && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            bottom: '16px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 9999,
            backgroundColor: 'rgba(13, 13, 13, 0.94)',
            color: '#F5EFE6',
            border: '1px solid rgba(212, 175, 55, 0.45)',
            borderRadius: '9999px',
            padding: '8px 16px',
            fontSize: '13px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
            backdropFilter: 'blur(8px)',
            pointerEvents: 'none',
          }}
        >
          <span
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              border: '2px solid rgba(212, 175, 55, 0.3)',
              borderTopColor: '#D4AF37',
              animation: 'spin 0.8s linear infinite',
              display: 'inline-block',
            }}
          />
          <span>Activando agenda y tienda en vivo...</span>
        </div>
      )}
    </>
  )
}

export default App

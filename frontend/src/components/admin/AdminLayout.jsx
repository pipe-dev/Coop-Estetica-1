import React, { useState, useEffect, useRef, Suspense } from 'react'
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { 
  LayoutDashboard, 
  Calendar, 
  Wallet, 
  Users, 
  Scissors, 
  Bell, 
  ArrowLeft, 
  History, 
  UserCheck, 
  ShoppingBag, 
  Settings, 
  LogOut, 
  Crown,
  Menu,
  X,
  ChevronRight,
  Terminal,
  KeyRound
} from 'lucide-react'
import AdminSecurityGate from './AdminSecurityGate'
import AdminAiCopilot from './AdminAiCopilot'
import { useAdmin } from '../../context/AdminContext'
import styles from './AdminLayout.module.css'
import { backdropClose } from '../../utils/backdropClose'

const navItems = [
  { path: '/admin', label: 'Dashboard', icon: LayoutDashboard, exact: true },
  { path: '/admin/agenda', label: 'Agenda', icon: Calendar },
  { path: '/admin/caja', label: 'Caja', icon: Wallet },
  { path: '/admin/historial', label: 'Historial', icon: History },
  { path: '/admin/clientes', label: 'Clientas', fullLabel: 'Directorio & Ficha', icon: UserCheck },
  { path: '/admin/equipo', label: 'Equipo', fullLabel: 'Equipo & Nómina', icon: Users },
  { path: '/admin/servicios', label: 'Servicios', fullLabel: 'Catálogo de Servicios', icon: Scissors },
  { path: '/admin/productos', label: 'Productos', fullLabel: 'Inventario & Tienda', icon: ShoppingBag },
  { path: '/admin/notificaciones', label: 'Anuncios', fullLabel: 'Gestión de Anuncios', icon: Bell },
  { path: '/admin/configuracion', label: 'Configuración', fullLabel: 'Configuración General', icon: Settings },
  { path: '/admin/usuarios', label: 'Usuarios', fullLabel: 'Usuarios y PIN personal', icon: KeyRound, ownerOnly: true },
  { path: '/admin/telemetria', label: 'Telemetría', fullLabel: 'Telemetría & Logs', icon: Terminal, ownerOnly: true }
]

const getTitleForRoute = (pathname) => {
  if (pathname === '/admin/agenda') return 'Agenda & Calendario'
  if (pathname === '/admin/caja') return 'Flujo de Caja & Finanzas'
  if (pathname === '/admin/historial') return 'Historial & Auditoría'
  if (pathname === '/admin/clientes') return 'Directorio de Clientas'
  if (pathname === '/admin/equipo') return 'Equipo & Nómina'
  if (pathname === '/admin/servicios') return 'Catálogo de Servicios'
  if (pathname === '/admin/productos') return 'Inventario & Tienda'
  if (pathname === '/admin/notificaciones') return 'Gestión de Anuncios'
  if (pathname === '/admin/configuracion') return 'Configuración General'
  if (pathname === '/admin/usuarios') return 'Usuarios y PIN personal'
  if (pathname === '/admin/telemetria') return 'Telemetría & Logs del Sistema'
  return 'Dashboard General'
}

export default function AdminLayout({ adminTabs = [] }) {
  const navigate = useNavigate()
  const location = useLocation()
  const mainContentRef = useRef(null)
  const scrollByTabRef = useRef({})
  const prevPathRef = useRef(location.pathname.replace(/\/+$/, '') || '/admin')
  const [isMoreOpen, setIsMoreOpen] = useState(false)
  const [showSpecialistPickerModal, setShowSpecialistPickerModal] = useState(false)

  const { syncFailed, refreshData, activeCashSession, currentUserRole, currentSpecialistId, setCurrentSpecialistId, teamMembers = [] } = useAdmin()
  const isSpecialist = currentUserRole === 'SPECIALIST'
  const prevRoleRef = useRef(currentUserRole)

  const normalizedPath = location.pathname.replace(/\/+$/, '') || '/admin'
  const activeTabPath = adminTabs.some(t => t.path === normalizedPath) ? normalizedPath : '/admin'
  const [visitedPaths, setVisitedPaths] = useState(() => [activeTabPath])

  const activeSpecialistObj = teamMembers.find(m => String(m.id) === String(currentSpecialistId)) || teamMembers[0]

  // Registrar pestañas visitadas para mantener sus borradores y formularios intactos al cambiar de sección
  useEffect(() => {
    setVisitedPaths(prev => (prev.includes(activeTabPath) ? prev : [...prev, activeTabPath]))
  }, [activeTabPath])

  // Si cambia el rol autenticado, limpiar pestañas previas en memoria por seguridad
  useEffect(() => {
    if (prevRoleRef.current !== currentUserRole) {
      prevRoleRef.current = currentUserRole
      setVisitedPaths([activeTabPath])
      scrollByTabRef.current = {}
    }
  }, [currentUserRole, activeTabPath])

  // Guardar y restaurar posición de scroll por pestaña & cerrar cajón móvil
  useEffect(() => {
    const prevPath = prevPathRef.current
    if (prevPath !== activeTabPath) {
      scrollByTabRef.current[prevPath] = window.scrollY || 0
      prevPathRef.current = activeTabPath
      const targetY = scrollByTabRef.current[activeTabPath] || 0
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, left: 0, behavior: 'instant' })
      })
    }
    setIsMoreOpen(false)
  }, [activeTabPath])

  // Guardia de ruta estricta por rol (Anti-intrusión)
  useEffect(() => {
    if (currentUserRole === 'SPECIALIST') {
      if (location.pathname !== '/admin/agenda' && location.pathname !== '/admin/historial') {
        navigate('/admin/agenda', { replace: true })
      }
    } else if (currentUserRole === 'ADMIN_SERVICIOS') {
      const allowedServicios = ['/admin', '/admin/agenda', '/admin/caja', '/admin/historial', '/admin/clientes', '/admin/equipo', '/admin/servicios', '/admin/usuarios', '/admin/notificaciones']
      if (!allowedServicios.includes(location.pathname)) {
        navigate('/admin/agenda', { replace: true })
      }
    } else if (currentUserRole === 'ADMIN_PRODUCTOS') {
      const allowedProductos = ['/admin/productos', '/admin/notificaciones']
      if (!allowedProductos.includes(location.pathname)) {
        navigate('/admin/productos', { replace: true })
      }
    } else if (currentUserRole === 'ADMIN') {
      if (location.pathname === '/admin/configuracion' || location.pathname === '/admin/telemetria' || location.pathname === '/admin/usuarios') {
        navigate('/admin', { replace: true })
      }
    }
  }, [currentUserRole, location.pathname, navigate])

  const handleLogout = () => {
    try {
      sessionStorage.removeItem('spa_admin_authed')
      sessionStorage.removeItem('spa_admin_role')
      sessionStorage.removeItem('spa_admin_token')
      sessionStorage.removeItem('spa_specialist_id')
      sessionStorage.removeItem('spa_telemetry_unlocked')
      sessionStorage.removeItem('spa_telemetry_token')
      localStorage.removeItem('spa_admin_authed')
      localStorage.removeItem('spa_admin_token')
      localStorage.removeItem('spa_admin_current_role')
      localStorage.removeItem('spa_admin_current_specialist_id')
      localStorage.removeItem('spa_admin_business_config')
      localStorage.removeItem('spa_admin_transactions')
      localStorage.removeItem('spa_admin_appointments')
      localStorage.removeItem('spa_admin_cash_sessions')
      localStorage.removeItem('spa_admin_reconciliations')
      localStorage.removeItem('spa_admin_clients')
      localStorage.removeItem('spa_disaster_recovery_snapshot')
    } catch {}
    window.location.reload()
  }

  // Filtrado estricto de navegación según el rol autenticado
  const visibleNavItems = navItems.filter(item => {
    if (currentUserRole === 'SPECIALIST') {
      return item.path === '/admin/agenda' || item.path === '/admin/historial'
    }
    if (currentUserRole === 'ADMIN_SERVICIOS') {
      return ['/admin', '/admin/agenda', '/admin/caja', '/admin/historial', '/admin/clientes', '/admin/equipo', '/admin/servicios', '/admin/usuarios', '/admin/notificaciones'].includes(item.path)
    }
    if (currentUserRole === 'ADMIN_PRODUCTOS') {
      return ['/admin/productos', '/admin/notificaciones'].includes(item.path)
    }
    if (currentUserRole === 'ADMIN') {
      return item.path !== '/admin/configuracion' && item.path !== '/admin/telemetria' && item.path !== '/admin/usuarios'
    }
    return true // OWNER
  })

  // Rutas primarias y secundarias para móvil según rol
  const primaryMobilePaths = React.useMemo(() => {
    if (currentUserRole === 'SPECIALIST') return ['/admin/agenda', '/admin/historial']
    if (currentUserRole === 'ADMIN_PRODUCTOS') return ['/admin/productos', '/admin/notificaciones', '/admin']
    if (currentUserRole === 'ADMIN_SERVICIOS') return ['/admin/agenda', '/admin/caja', '/admin/servicios', '/admin/equipo']
    return ['/admin', '/admin/agenda', '/admin/caja', '/admin/clientes']
  }, [currentUserRole])

  const primaryMobileItems = visibleNavItems.filter(item => primaryMobilePaths.includes(item.path))
  const moreMobileItems = visibleNavItems.filter(item => !primaryMobilePaths.includes(item.path))

  const isCurrentInMore = moreMobileItems.some(item => 
    item.exact ? location.pathname === item.path : location.pathname.startsWith(item.path)
  )

  const currentTitle = getTitleForRoute(location.pathname)
  const todayFormatted = new Date().toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' })

  return (
    <AdminSecurityGate>
      <div className={styles.adminWrapper}>
      
      {/* TOP HEADER */}
      <header className={styles.topHeader}>
        <div className={styles.headerLeft}>
          <button 
            type="button" 
            className={styles.backBtn} 
            onClick={() => navigate(-1)} 
            aria-label="Volver atrás"
          >
            <ArrowLeft size={16} />
            <span className={styles.backLabel}>Volver</span>
          </button>
          
          <div className={styles.headerTitleGroup}>
            <h1 className={styles.routeTitle}>{currentTitle}</h1>
          </div>
        </div>

        <div className={styles.headerRight}>
          {/* BADGE DE ROL AUTENTICADO */}
          {currentUserRole === 'OWNER' && (
            <div className={styles.roleHeaderBadgeOwner}>
              <Crown size={13} />
              <span>Dueña (CEO)</span>
            </div>
          )}
          {currentUserRole === 'ADMIN_SERVICIOS' && (
            <div className={styles.roleHeaderBadgeServices}>
              <Scissors size={13} />
              <span>Admin Servicios</span>
            </div>
          )}
          {currentUserRole === 'ADMIN_PRODUCTOS' && (
            <div className={styles.roleHeaderBadgeProducts}>
              <ShoppingBag size={13} />
              <span>Admin Productos</span>
            </div>
          )}
          {currentUserRole === 'ADMIN' && (
            <div className={styles.roleHeaderBadgeAdmin}>
              <UserCheck size={13} />
              <span>Administradora</span>
            </div>
          )}
          {currentUserRole === 'SPECIALIST' && (
            <button
              type="button"
              className={styles.roleHeaderBadgeSpecialistBtn}
              onClick={() => setShowSpecialistPickerModal(true)}
              title="Toca para cambiar de especialista"
            >
              <Scissors size={13} />
              <span>{activeSpecialistObj?.name || 'Especialista'}</span>
              {teamMembers.length > 1 && <span className={styles.changeProfileHint}>▾</span>}
            </button>
          )}

          <div className={styles.dateBadge}>
            <Calendar size={15} />
            <span>{todayFormatted}</span>
          </div>
          
          {currentUserRole !== 'SPECIALIST' && currentUserRole !== 'ADMIN_PRODUCTOS' && (
            activeCashSession ? (
              <div className={styles.cashBoxPill}>
                <span className={styles.greenDot} />
                <span>Caja Abierta: <strong>{activeCashSession.responsibleName}</strong></span>
              </div>
            ) : (
              <div className={`${styles.cashBoxPill} ${styles.closedCashPill}`}>
                <span className={styles.redDot} />
                <span>Caja Cerrada</span>
              </div>
            )
          )}

          <button 
            type="button" 
            className={styles.logoutHeaderBtn} 
            onClick={handleLogout}
            title="Cambiar de clave o salir"
          >
            <LogOut size={14} />
            <span className={styles.logoutLabel}>Salir</span>
          </button>
        </div>
      </header>

      <div className={styles.adminBody}>
        {/* DESKTOP SIDEBAR */}
        <aside className={styles.sidebar}>
          <div className={styles.sidebarBrand}>
            <div className={styles.brandSubtitleRow}>
              <span className={styles.brandSubtitle}>PORTAL ADMINISTRATIVO</span>
              <span className={styles.versionPill} title={`Versión actual del sistema: v${import.meta.env.VITE_APP_VERSION || '1.0.0'}`}>
                v{import.meta.env.VITE_APP_VERSION || '1.0.0'}
              </span>
            </div>
            <span className={styles.brandTitle}>Catheryne Ríos</span>
          </div>

          <nav className={styles.sidebarNav}>
            {visibleNavItems.map(item => (
              <NavLink
                key={item.path}
                to={item.path}
                end={item.exact}
                className={({ isActive }) => `${styles.sidebarLink} ${isActive ? styles.linkActive : ''}`}
              >
                <item.icon size={18} />
                <span>
                  {item.path === '/admin/notificaciones' && currentUserRole === 'ADMIN_SERVICIOS'
                    ? 'Recordatorios WhatsApp'
                    : (item.fullLabel || item.label)}
                </span>
              </NavLink>
            ))}
          </nav>
        </aside>

        {/* MAIN PAGE CONTENT */}
        <main ref={mainContentRef} className={styles.mainContent}>
          {syncFailed && (
            <div role="alert" style={{ background: '#5a1d14', color: '#ffd9d2', border: '1px solid #c0392b', borderRadius: 10, padding: '10px 14px', margin: '0 0 14px', display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', fontSize: '0.88rem' }}>
              <span>Sin conexión con el servidor: lo que ves puede estar desactualizado. No registres cobros hasta que desaparezca este aviso.</span>
              <button type="button" onClick={() => refreshData()} style={{ background: '#D4AF37', color: '#111', border: 'none', borderRadius: 8, padding: '6px 12px', fontWeight: 700, cursor: 'pointer' }}>Reintentar</button>
            </div>
          )}
          {adminTabs.length > 0 ? (
            adminTabs
              .filter(tab => visitedPaths.includes(tab.path))
              .map(tab => {
                const TabComponent = tab.component
                const isActive = tab.path === activeTabPath
                return (
                  <div
                    key={tab.path}
                    style={{ display: isActive ? 'block' : 'none' }}
                    aria-hidden={!isActive}
                  >
                    <Suspense fallback={<div style={{ padding: '48px 20px', textAlign: 'center', color: '#A3A3A3' }}>Cargando módulo...</div>}>
                      <TabComponent />
                    </Suspense>
                  </div>
                )
              })
          ) : (
            <Outlet />
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM NAVIGATION BAR (4 accesos rápidos + Más) */}
      <nav className={styles.mobileBottomNav}>
        {primaryMobileItems.map(item => (
          <NavLink
            key={item.path}
            to={item.path}
            end={item.exact}
            className={({ isActive }) => `${styles.mobileNavItem} ${isActive ? styles.mobileActive : ''}`}
          >
            <item.icon size={20} />
            <span>{item.label}</span>
          </NavLink>
        ))}

        {!isSpecialist && moreMobileItems.length > 0 && (
          <button
            type="button"
            onClick={() => setIsMoreOpen(prev => !prev)}
            className={`${styles.mobileNavItem} ${styles.moreNavBtn} ${isMoreOpen || isCurrentInMore ? styles.mobileActive : ''}`}
            aria-label="Más opciones del sistema"
          >
            <Menu size={20} />
            <span>Más</span>
          </button>
        )}
      </nav>

      {/* MOBILE BOTTOM SHEET DRAWER ("Más Opciones") */}
      <AnimatePresence>
        {isMoreOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className={styles.moreSheetBackdrop}
              onClick={() => setIsMoreOpen(false)}
            />
            <motion.div
              initial={{ y: '100%' }}
              animate={{ y: 0 }}
              exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 350 }}
              className={styles.moreSheetDrawer}
            >
              <div className={styles.moreSheetHandle} />
              <div className={styles.moreSheetHeader}>
                <div className={styles.moreSheetTitleGroup}>
                  <h3 className={styles.moreSheetTitle}>Más Funciones</h3>
                  <p className={styles.moreSheetSubtitle}>Panel Administrativo Catheryne Ríos · v{import.meta.env.VITE_APP_VERSION || '1.0.0'}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMoreOpen(false)}
                  className={styles.moreSheetCloseBtn}
                  aria-label="Cerrar menú"
                >
                  <X size={20} />
                </button>
              </div>

              <div className={styles.moreSheetGrid}>
                {moreMobileItems.map(item => (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    end={item.exact}
                    onClick={() => setIsMoreOpen(false)}
                    className={({ isActive }) => `${styles.moreSheetCard} ${isActive ? styles.moreSheetCardActive : ''}`}
                  >
                    <div className={styles.moreSheetIconWrapper}>
                      <item.icon size={22} />
                    </div>
                    <div className={styles.moreSheetInfo}>
                      <span className={styles.moreSheetLabel}>{item.fullLabel || item.label}</span>
                    </div>
                    <ChevronRight size={16} className={styles.moreSheetArrow} />
                  </NavLink>
                ))}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* MODAL PARA CAMBIAR PERFIL DE ESPECIALISTA */}
      <AnimatePresence>
        {showSpecialistPickerModal && (
          <div className={styles.profileModalOverlay} {...backdropClose(() => setShowSpecialistPickerModal(false))}>
            <motion.div 
              className={styles.profileModalCard} 
              onClick={e => e.stopPropagation()}
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.2 }}
            >
              <div className={styles.profileModalHeader}>
                <h3>Seleccionar Perfil de Especialista</h3>
                <button 
                  type="button" 
                  className={styles.profileModalClose} 
                  onClick={() => setShowSpecialistPickerModal(false)}
                  aria-label="Cerrar modal"
                >
                  <X size={18} />
                </button>
              </div>
              <p className={styles.profileModalSubtitle}>
                Elige tu perfil entre las especialistas para ver tu agenda personal y calcular tus honorarios:
              </p>

              <div className={styles.profileModalList}>
                {teamMembers && teamMembers.length > 0 ? (
                  teamMembers.map(m => (
                    <button
                      key={m.id}
                      type="button"
                      className={`${styles.profileModalItem} ${String(m.id) === String(currentSpecialistId) ? styles.profileModalItemActive : ''}`}
                      onClick={() => {
                        setCurrentSpecialistId(String(m.id))
                        setShowSpecialistPickerModal(false)
                      }}
                    >
                      <div className={styles.profileModalAvatar} style={{ borderColor: m.color || '#D4AF37' }}>
                        {m.name ? m.name.charAt(0).toUpperCase() : 'E'}
                      </div>
                      <div className={styles.profileModalInfo}>
                        <strong className={styles.profileModalName}>{m.name}</strong>
                        <span className={styles.profileModalRole}>{m.role || 'Especialista'}</span>
                      </div>
                      <span className={styles.profileModalRate}>{m.commissionRate || 40}% Comisión</span>
                    </button>
                  ))
                ) : (
                  <p style={{ fontSize: '0.8rem', color: '#A3A3A3', textAlign: 'center', margin: '15px 0' }}>
                    No hay especialistas registradas en el sistema actualmente.
                  </p>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* S.H.I.E.L.D. Copiloto Ejecutivo Inteligente con Llama 3 (Solo para Dueña / Owner) */}
      {currentUserRole === 'OWNER' && <AdminAiCopilot />}
    </div>
  </AdminSecurityGate>
  )
}

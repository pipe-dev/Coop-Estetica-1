import React, { createContext, useContext, useState, useEffect, useRef } from 'react'
import { getLocalDateString, getLocalDateTimeString } from '../utils/currencyUtils'
import { products as initialProductsData } from '../data/products'
import { serviceCategories as initialServiceCategoriesData } from '../data/services'
import { team as initialTeamData } from '../data/team'
import { memberships as initialMembershipsData } from '../data/memberships'
import { api, subscribeBackendWakeState } from '../services/api'
import { mutationQueue } from '../utils/securityService'
import { runSilentAutoBackup } from '../utils/autoBackupService'
import { clearCopilotCache } from '../services/aiCopilotService'

const AdminContext = createContext()

const CURRENT_STORAGE_VERSION = '2026_VIRGIN_PURE_V3'
try {
  if (typeof window !== 'undefined' && localStorage.getItem('spa_storage_version') !== CURRENT_STORAGE_VERSION) {
    const keysToPurge = [
      'spa_admin_categories',
      'spa_admin_team',
      'spa_admin_appointments',
      'spa_admin_transactions',
      'spa_admin_notifications',
      'spa_admin_cash_sessions',
      'spa_admin_reconciliations',
      'spa_admin_clients',
      'spa_admin_products',
      'spa_admin_memberships',
      'spa_admin_closed_dates',
      'spa_admin_business_config',
      'spa_groq_api_key'
    ]
    keysToPurge.forEach(k => localStorage.removeItem(k))
    localStorage.setItem('spa_storage_version', CURRENT_STORAGE_VERSION)
  }
} catch (e) {}

const todayStr = getLocalDateString()

const initialClosedDates = []

const initialBusinessConfig = {
  businessName: '',
  whatsappNumber: '',
  sponsorWhatsapp: '',
  phone: '',
  address: '',
  openingHours: '',
  instagramUrl: '',
  tiktokUrl: '',
  facebookUrl: '',
  promoBanner: '',
  ownerEmail: '',
  adminEmail: '',
}

const initialTeam = []
const initialAppointments = []
const initialTransactions = []
const initialNotifications = []
const initialCashSessions = []
const initialClients = []

// Pide varias cosas a la vez sin que una caída tumbe a las demás.
// Si alguna petición real falla o vuelve vacía por error, avisa para mostrar el aviso de conexión.
const settleAll = async (onFailure, items) => {
  const results = await Promise.allSettled(items.map(item => Promise.resolve(item)))
  let failed = false
  const values = results.map((r, i) => {
    const asked = items[i] !== null && items[i] !== undefined && items[i] !== false
    if (r.status === 'rejected') { if (asked) failed = true; return null }
    if (asked && (r.value === null || r.value === undefined)) failed = true
    return r.value
  })
  onFailure(failed)
  return values
}

const sanitizeConfigForStorage = (cfg = {}) => {
  const {
    masterPin,
    masterPinHash,
    adminPin,
    servicesAdminPin,
    productsAdminPin,
    specialistPin,
    telemetryPin,
    ...safeConfig
  } = cfg
  void masterPin
  void masterPinHash
  void adminPin
  void servicesAdminPin
  void productsAdminPin
  void specialistPin
  void telemetryPin
  // Ninguna huella de PIN (servicesAdminPinHash, telemetryPinHash, ...) se guarda en el navegador.
  for (const key of Object.keys(safeConfig)) {
    if (/PinHash$/i.test(key)) delete safeConfig[key]
  }
  return safeConfig
}

const hasActiveAuthSession = () => {
  if (typeof window === 'undefined') return false
  try {
    const token = sessionStorage.getItem('spa_admin_token') || localStorage.getItem('spa_admin_token')
    const authed = sessionStorage.getItem('spa_admin_authed') === 'true' || localStorage.getItem('spa_admin_authed') === 'true'
    return Boolean(authed && token && !token.startsWith('local-'))
  } catch (e) {
    return false
  }
}

export function AdminProvider({ children }) {
  // 1. Configuración del Negocio
  const [businessConfig, setBusinessConfig] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_business_config')
      return saved ? sanitizeConfigForStorage(JSON.parse(saved)) : initialBusinessConfig
    } catch (e) { return initialBusinessConfig }
  })

  // 2. Roles del Sistema: 'OWNER' | 'ADMIN' | 'ADMIN_SERVICIOS' | 'ADMIN_PRODUCTOS' | 'SPECIALIST' | 'GUEST'
  const [currentUserRole, setCurrentUserRole] = useState(() => {
    try {
      if (!hasActiveAuthSession()) return 'GUEST'
      const saved = sessionStorage.getItem('spa_admin_role') || localStorage.getItem('spa_admin_current_role')
      return saved || 'GUEST'
    } catch (e) { return 'GUEST' }
  })

  const [currentSpecialistId, setCurrentSpecialistIdState] = useState(() => {
    try {
      return localStorage.getItem('spa_admin_current_specialist_id') || ''
    } catch (e) { return '' }
  })

  const setCurrentSpecialistId = (id) => {
    setCurrentSpecialistIdState(id)
    try {
      if (id) {
        localStorage.setItem('spa_admin_current_specialist_id', id)
      } else {
        localStorage.removeItem('spa_admin_current_specialist_id')
      }
    } catch (e) {}
  }

  // 3. Categorías y Servicios
  const [serviceCategories, setServiceCategories] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_categories')
      return saved ? JSON.parse(saved) : initialServiceCategoriesData
    } catch (e) { return initialServiceCategoriesData }
  })

  // 4. Equipo
  const [teamMembers, setTeamMembers] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_team')
      return saved ? JSON.parse(saved) : initialTeam
    } catch (e) { return initialTeam }
  })

  // 5. Citas
  const [appointments, setAppointments] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_appointments')
      return saved ? JSON.parse(saved) : initialAppointments
    } catch (e) { return initialAppointments }
  })

  // 6. Transacciones & Finanzas
  const [transactions, setTransactions] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_transactions')
      return saved ? JSON.parse(saved) : initialTransactions
    } catch (e) { return initialTransactions }
  })

  // 7. Notificaciones / Banners
  const [notifications, setNotifications] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_notifications')
      return saved ? JSON.parse(saved) : initialNotifications
    } catch (e) { return initialNotifications }
  })

  // 8. Sesiones de Caja & Reconciliaciones
  const [cashSessions, setCashSessions] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_cash_sessions')
      return saved ? JSON.parse(saved) : initialCashSessions
    } catch (e) { return initialCashSessions }
  })

  const [reconciliations, setReconciliations] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_reconciliations')
      return saved ? JSON.parse(saved) : []
    } catch (e) { return [] }
  })

  const [cashSummary, setCashSummary] = useState(null)
  const [payrollRecords, setPayrollRecords] = useState([])

  // 9. Clientes CRM
  const [clients, setClients] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_clients')
      return saved ? JSON.parse(saved) : initialClients
    } catch (e) { return initialClients }
  })

  // 10. Productos de la Tienda
  const [products, setProducts] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_products')
      return saved ? JSON.parse(saved) : initialProductsData
    } catch (e) { return initialProductsData }
  })

  // 11. Planes de Membresía VIP (CMS Autónomo)
  const [memberships, setMemberships] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_memberships')
      return saved ? JSON.parse(saved) : initialMembershipsData
    } catch (e) { return initialMembershipsData }
  })

  // 12. Días de Cierre, Festivos y Vacaciones (Bloqueo de Calendario)
  const [closedDates, setClosedDates] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_closed_dates')
      return saved ? JSON.parse(saved) : initialClosedDates
    } catch (e) { return initialClosedDates }
  })

  const lastRefreshAtRef = useRef(0)
  const [backendWaking, setBackendWaking] = useState(false)
  // Guardia contra doble envío en operaciones de dinero (clave -> timestamp de última ejecución)
  const moneyGuardRef = useRef({})
  const MONEY_GUARD_MS = 1500

  const withMoneyGuard = async (key, fn) => {
    const now = Date.now()
    const last = moneyGuardRef.current[key] || 0
    if (now - last < MONEY_GUARD_MS) {
      throw new Error('Operación en curso. Espera un momento antes de repetirla.')
    }
    moneyGuardRef.current[key] = now
    try {
      return await fn()
    } finally {
      moneyGuardRef.current[key] = 0
    }
  }

  // Sincronización Viva con PostgreSQL en Supabase
  const [syncFailed, setSyncFailed] = useState(false)

  const refreshData = async () => {
    lastRefreshAtRef.current = Date.now()
    try {
      const hasAuth = typeof window !== 'undefined' && (
        (sessionStorage.getItem('spa_admin_authed') === 'true' || localStorage.getItem('spa_admin_authed') === 'true') &&
        Boolean(sessionStorage.getItem('spa_admin_token') || localStorage.getItem('spa_admin_token'))
      )

      // 1. Datos públicos (siempre accesibles por clientas y visitantes sin token)
      const [
        liveConfig, 
        liveMemberships, 
        liveClosedDates, 
        liveCategories, 
        liveProducts, 
        liveTeam,
        livePublicAnnouncements
      ] = await Promise.all([
        api.getConfig(),
        api.getMemberships(),
        api.getClosedDates(),
        api.getCategories(),
        api.getProducts(),
        api.getTeam(),
        api.getAnnouncements ? api.getAnnouncements() : null
      ])

      if (liveConfig && !liveConfig.offline && !liveConfig.unauthenticated) {
        setBusinessConfig(prev => ({ ...prev, ...liveConfig }))
      }
      if (liveCategories && Array.isArray(liveCategories)) setServiceCategories(liveCategories)
      if (liveMemberships && Array.isArray(liveMemberships)) setMemberships(liveMemberships)
      if (liveClosedDates && Array.isArray(liveClosedDates)) setClosedDates(liveClosedDates)
      if (liveProducts && Array.isArray(liveProducts)) setProducts(liveProducts)
      if (liveTeam && Array.isArray(liveTeam)) setTeamMembers(liveTeam)
      if (livePublicAnnouncements && Array.isArray(livePublicAnnouncements)) {
        setNotifications(livePublicAnnouncements)
      }

      // 2. Datos administrativos filtrados estrictamente según permisos del rol autenticado
      if (hasAuth) {
        const activeRole = (
          sessionStorage.getItem('spa_admin_role') ||
          localStorage.getItem('spa_admin_current_role') ||
          currentUserRole ||
          'GUEST'
        )
        const activeSpecId = (
          sessionStorage.getItem('spa_specialist_id') ||
          localStorage.getItem('spa_admin_current_specialist_id') ||
          currentSpecialistId ||
          undefined
        )

        const isOwner = activeRole === 'OWNER'
        const canReadOps = ['OWNER', 'ADMIN', 'ADMIN_SERVICIOS'].includes(activeRole)
        const canReadProducts = ['OWNER', 'ADMIN', 'ADMIN_PRODUCTOS'].includes(activeRole)
        const canReadApps = activeRole !== 'ADMIN_PRODUCTOS' && activeRole !== 'GUEST'
        const canReadAnnouncements = ['OWNER', 'ADMIN', 'ADMIN_PRODUCTOS'].includes(activeRole)

        try {
          const [
            liveAdminConfig,
            liveAdminCategories,
            liveAdminTeam,
            liveAdminProducts,
            liveClients,
            liveSessions,
            liveTxs,
            liveCashSummary,
            livePayroll,
            liveApps,
            liveAdminAnnouncements
          ] = await settleAll(setSyncFailed, [
            isOwner && api.getAdminConfig ? api.getAdminConfig() : null,
            canReadOps && api.getAdminCategories ? api.getAdminCategories() : null,
            canReadOps && api.getAdminTeam ? api.getAdminTeam() : null,
            canReadProducts && api.getAdminProducts ? api.getAdminProducts() : null,
            canReadOps && api.getClients ? api.getClients() : null,
            canReadOps && api.getCashSessions ? api.getCashSessions() : null,
            canReadOps && api.getCashTransactions ? api.getCashTransactions(300) : null,
            canReadOps && api.getCashSummary ? api.getCashSummary() : null,
            canReadOps && api.getPayrollRecords ? api.getPayrollRecords() : null,
            canReadApps && api.getAppointments ? api.getAppointments(undefined, activeRole, activeSpecId) : null,
            canReadAnnouncements && api.getAdminAnnouncements ? api.getAdminAnnouncements() : null
          ])

          if (liveAdminConfig && !liveAdminConfig.offline && !liveAdminConfig.unauthenticated) {
            setBusinessConfig(prev => sanitizeConfigForStorage({ ...prev, ...liveAdminConfig }))
          }
          if (liveAdminCategories && Array.isArray(liveAdminCategories)) setServiceCategories(liveAdminCategories)
          if (liveAdminTeam && Array.isArray(liveAdminTeam)) setTeamMembers(liveAdminTeam)
          if (liveAdminProducts && Array.isArray(liveAdminProducts)) setProducts(liveAdminProducts)
          if (liveClients && Array.isArray(liveClients)) setClients(liveClients)
          if (liveSessions && Array.isArray(liveSessions)) setCashSessions(liveSessions)
          if (liveTxs && Array.isArray(liveTxs)) setTransactions(liveTxs)
          if (liveCashSummary && liveCashSummary.today) setCashSummary(liveCashSummary)
          if (livePayroll && Array.isArray(livePayroll)) setPayrollRecords(livePayroll)
          if (liveApps && liveApps.appointments && Array.isArray(liveApps.appointments)) {
            setAppointments(liveApps.appointments)
          }
          if (liveAdminAnnouncements && Array.isArray(liveAdminAnnouncements)) {
            setNotifications(liveAdminAnnouncements)
          }
        } catch (adminErr) {
          console.warn('Sincronización administrativa en espera:', adminErr)
        }
      }

      // S.H.I.E.L.D. Pillar 20: Auto-Backup silencioso
      runSilentAutoBackup({
        businessConfig: liveConfig || businessConfig,
        serviceCategories: liveCategories || serviceCategories,
        memberships: liveMemberships || memberships,
        closedDates: liveClosedDates || closedDates,
        teamMembers: liveTeam || teamMembers,
        products: liveProducts || products,
        clients,
        appointments,
        cashSessions,
        transactions,
      })
    } catch (e) {
      console.warn('Conexión a PostgreSQL en segundo plano:', e)
    }
  }

  useEffect(() => {
    const unsubscribeWake = subscribeBackendWakeState(setBackendWaking)
    refreshData()
    const handleFocus = () => {
      if (Date.now() - lastRefreshAtRef.current < 30000) return
      refreshData()
    }
    window.addEventListener('focus', handleFocus)

    // Keep-alive gratuito mientras haya una pestaña visible (recepción o clienta activa)
    const keepAliveTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && api.ping) {
        api.ping()
      }
    }, 10 * 60 * 1000)

    return () => {
      unsubscribeWake()
      window.removeEventListener('focus', handleFocus)
      clearInterval(keepAliveTimer)
    }
  }, [])

  // Sincronización automática con localStorage
  useEffect(() => {
    try { localStorage.setItem('spa_admin_business_config', JSON.stringify(sanitizeConfigForStorage(businessConfig))) } catch (e) {}
  }, [businessConfig])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_memberships', JSON.stringify(memberships)) } catch (e) {}
  }, [memberships])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_closed_dates', JSON.stringify(closedDates)) } catch (e) {}
  }, [closedDates])

  useEffect(() => {
    try {
      if (currentUserRole && currentUserRole !== 'GUEST') {
        localStorage.setItem('spa_admin_current_role', currentUserRole)
      }
    } catch (e) {}
  }, [currentUserRole])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_categories', JSON.stringify(serviceCategories)) } catch (e) {}
  }, [serviceCategories])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_team', JSON.stringify(teamMembers)) } catch (e) {}
  }, [teamMembers])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_products', JSON.stringify(products)) } catch (e) {}
  }, [products])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_appointments', JSON.stringify(appointments)) } catch (e) {}
  }, [appointments])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_transactions', JSON.stringify(transactions)) } catch (e) {}
  }, [transactions])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_notifications', JSON.stringify(notifications)) } catch (e) {}
  }, [notifications])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_cash_sessions', JSON.stringify(cashSessions)) } catch (e) {}
  }, [cashSessions])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_clients', JSON.stringify(clients)) } catch (e) {}
  }, [clients])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_reconciliations', JSON.stringify(reconciliations)) } catch (e) {}
  }, [reconciliations])

  // S.H.I.E.L.D. Copilot Real-Time Cache Invalidation
  useEffect(() => {
    clearCopilotCache()
  }, [appointments, transactions, cashSessions, products, clients, serviceCategories, teamMembers, businessConfig, closedDates])

  // ----------------------------------------------------
  // GESTIÓN DE CONFIGURACIÓN & CLAVES POR ROLES (DUEÑA)
  // ----------------------------------------------------
  const updateBusinessConfig = async (newConfig) => {
    // Solo se envía lo que se cambió: reenviar la configuración completa podía pisar datos que otra
    // pantalla acababa de guardar (por ejemplo el horario de reservas).
    const { masterPin, adminPin, servicesAdminPin, productsAdminPin, specialistPin, telemetryPin, ...changes } = newConfig || {}
    const payload = {
      ...sanitizeConfigForStorage(changes),
      ...(masterPin !== undefined ? { masterPin } : {}),
      ...(servicesAdminPin !== undefined ? { servicesAdminPin } : {}),
      ...(productsAdminPin !== undefined ? { productsAdminPin } : {}),
      ...(specialistPin !== undefined ? { specialistPin } : {}),
      ...(telemetryPin !== undefined ? { telemetryPin } : {}),
    }
    void adminPin // nombre viejo del PIN de servicios: el servidor usa servicesAdminPin
    delete payload.id
    delete payload.updatedAt
    delete payload.pinStatus
    const saved = await api.updateConfig(payload)
    const cleanSaved = sanitizeConfigForStorage({ ...businessConfig, ...changes, ...(saved || {}) })
    setBusinessConfig(cleanSaved)
    return cleanSaved
  }

  const updateRolePin = async (role, newPin) => {
    let updatePayload = {}
    if (role === 'OWNER') updatePayload = { masterPin: String(newPin).trim() }
    if (role === 'ADMIN' || role === 'ADMIN_SERVICIOS') {
      updatePayload = {
        adminPin: String(newPin).trim(),
        servicesAdminPin: String(newPin).trim()
      }
    }
    if (role === 'ADMIN_PRODUCTOS') {
      updatePayload = { productsAdminPin: String(newPin).trim() }
    }
    if (role === 'SPECIALIST') updatePayload = { specialistPin: String(newPin).trim() }
    delete updatePayload.adminPin // nombre viejo: el servidor usa servicesAdminPin

    const saved = await api.updateConfig(updatePayload)
    // La respuesta trae el estado de cada PIN (asignado o no), nunca sus valores
    if (saved && typeof saved === 'object') setBusinessConfig(prev => sanitizeConfigForStorage({ ...prev, ...saved }))
    return saved
  }

  const verifyMasterPin = async (pin) => {
    try {
      const res = await api.verifyPin(pin)
      return !!(res && res.valid && res.role === 'OWNER')
    } catch (e) {
      return false
    }
  }

  const changeMasterPin = async (newPin) => {
    return await updateRolePin('OWNER', newPin)
  }

  // ----------------------------------------------------
  // GESTIÓN DE CATEGORÍAS & SERVICIOS (CMS)
  // ----------------------------------------------------
  const addCategory = async (categoryData) => {
    const saved = await api.createCategory(categoryData)
    if (saved && saved.id) {
      setServiceCategories(prev => [...prev, { services: [], active: true, ...saved }])
    }
    return saved
  }

  const updateCategory = async (id, updatedData) => {
    const saved = await api.updateCategory(id, updatedData)
    setServiceCategories(prev => prev.map(c => c.id === id ? { ...c, ...(saved || updatedData), services: c.services || [] } : c))
    return saved
  }

  const deleteCategory = async (id) => {
    await api.deleteCategory(id)
    setServiceCategories(prev => prev.filter(c => c.id !== id))
  }

  const addService = async (categoryId, serviceData) => {
    const saved = await api.createService({ categoryId, ...serviceData })
    if (saved && saved.id) {
      setServiceCategories(prev => prev.map(cat =>
        cat.id === categoryId ? { ...cat, services: [...(cat.services || []), saved] } : cat
      ))
    }
    return saved
  }

  const updateService = async (serviceId, updatedData) => {
    const saved = await api.updateService(serviceId, updatedData)
    const newCategoryId = updatedData?.categoryId
    setServiceCategories(prev => {
      let moved = null
      const next = prev.map(cat => ({
        ...cat,
        services: (cat.services || []).flatMap(s => {
          if (s.id !== serviceId) return [s]
          const merged = { ...s, ...(saved || updatedData) }
          // Si cambió de categoría, se retira de la actual y se agrega a la nueva
          if (newCategoryId && newCategoryId !== cat.id) {
            moved = merged
            return []
          }
          return [merged]
        }),
      }))
      if (!moved) return next
      return next.map(cat => (cat.id === newCategoryId ? { ...cat, services: [...(cat.services || []), moved] } : cat))
    })
    return saved
  }

  const toggleServiceActive = async (serviceId) => {
    const target = serviceCategories.flatMap(c => c.services || []).find(s => s.id === serviceId)
    const nextActive = target ? target.active === false : true
    const saved = await api.updateService(serviceId, { active: nextActive })
    setServiceCategories(prev => prev.map(cat => ({
      ...cat,
      services: (cat.services || []).map(s => s.id === serviceId ? { ...s, ...(saved || { active: nextActive }) } : s)
    })))
    return saved
  }

  const deleteService = async (serviceId) => {
    await api.deleteService(serviceId)
    setServiceCategories(prev => prev.map(cat => ({
      ...cat,
      services: (cat.services || []).filter(s => s.id !== serviceId)
    })))
  }

  // Array aplanado de todos los servicios para vistas que lo requieran
  const servicesList = serviceCategories.flatMap(cat => 
    (cat.services || []).map(s => ({ ...s, categoryId: cat.id, categoryName: cat.name }))
  )

  // ----------------------------------------------------
  // GESTIÓN DE PRODUCTOS & STOCK
  // ----------------------------------------------------
  const addProduct = async (productData) => {
    const saved = await api.createProduct(productData)
    if (saved && saved.id) {
      setProducts(prev => [saved, ...prev])
    }
    return saved
  }

  const bulkAddProducts = async (bulkPayload) => {
    const result = await api.bulkCreateProducts(bulkPayload)
    if (Array.isArray(result?.products) && result.products.length > 0) {
      setProducts(prev => [...result.products, ...prev])
    }
    return result
  }

  const updateProduct = async (id, updatedData) => {
    const saved = await api.updateProduct(id, updatedData)
    setProducts(prev => prev.map(p => p.id === id ? { ...p, ...(saved || updatedData) } : p))
    return saved
  }

  const deleteProduct = async (id) => {
    await api.deleteProduct(id)
    setProducts(prev => prev.filter(p => p.id !== id))
  }

  const toggleProductAvailability = async (id) => {
    const saved = await api.toggleProductAvailability(id)
    if (saved && saved.id) {
      setProducts(prev => prev.map(p => p.id === id ? { ...p, ...saved } : p))
    }
    return saved
  }

  const sellProduct = async (id, salePayload) => {
    const res = await api.sellProduct(id, salePayload)
    if (res?.product?.id) {
      setProducts(prev => prev.map(p => p.id === res.product.id ? { ...p, ...res.product } : p))
    }
    if (res?.transaction?.id) {
      setTransactions(prev => [res.transaction, ...prev])
    }
    api.getCashSummary().then(sum => { if (sum?.today) setCashSummary(sum) }).catch(() => {})
    return res
  }

  // ----------------------------------------------------
  // GESTIÓN DE EQUIPO
  // ----------------------------------------------------
  const addTeamMember = async (member) => {
    const saved = await api.createTeamMember(member)
    if (saved && saved.id) {
      setTeamMembers(prev => [...prev, saved])
    }
    return saved
  }

  const updateTeamMember = async (id, updated, ownerPin) => {
    const saved = await api.updateTeamMember(id, updated, ownerPin)
    setTeamMembers(prev => prev.map(m => m.id === id ? { ...m, ...(saved || updated) } : m))
    return saved
  }

  const deleteTeamMember = async (id) => {
    await api.deleteTeamMember(id)
    setTeamMembers(prev => prev.filter(m => m.id !== id))
  }

  // ----------------------------------------------------
  // CAJA & ARQUEO CIEGO
  // ----------------------------------------------------
  const activeCashSession = cashSessions.find(s => s.status === 'Abierta')

  const openCashSession = async ({ responsibleId, responsibleName, initialBase, notes }) => {
    const saved = await api.openCashSession({
      responsibleId: responsibleId || '1',
      responsibleName: responsibleName || 'Catheryne Ríos',
      initialBase: parseFloat(initialBase) || 0,
      notes: notes || 'Apertura de Turno de Caja'
    })
    if (saved && saved.id) {
      setCashSessions(prev => [saved, ...prev])
    }
    return saved
  }

  const closeCashSession = async ({ actualCash, notes }) => {
    return withMoneyGuard('close-cash', async () => {
      if (!activeCashSession) throw new Error('No hay sesión de caja abierta.')
      const realCash = parseFloat(actualCash) || 0
      const saved = await api.closeCashSession({ actualCash: realCash, closingNotes: notes || '' })
      setCashSessions(prev => prev.map(s => s.id === activeCashSession.id ? { ...s, ...saved } : s))
      refreshData()
      return saved
    })
  }

  const reconcileCashSession = async ({ sessionId, resolutionType, amount, reason, resolvedBy }) => {
    return withMoneyGuard(`reconcile-${sessionId}`, async () => {
      const savedSession = await api.reconcileCashSession(sessionId, {
        resolutionType,
        amount: parseFloat(amount) || 0,
        reason,
        resolvedBy
      })
      const nowStr = getLocalDateTimeString()
      const recId = savedSession?.reconciliationId || `rec-${Date.now()}`
      setReconciliations(prev => [{
        id: recId,
        sessionId,
        resolutionType,
        amount: parseFloat(amount) || 0,
        reason,
        resolvedBy,
        resolvedAt: nowStr
      }, ...prev])
      setCashSessions(prev => prev.map(s =>
        s.id === sessionId ? { ...s, ...savedSession, resolutionType, resolutionReason: reason } : s
      ))
      await refreshData()
      return savedSession
    })
  }

  const settlePayroll = async (payload) => {
    return withMoneyGuard(`payroll-${payload?.specialistId}`, async () => {
      const res = await api.settlePayroll(payload)
      if (res?.payrollRecord?.id) {
        setPayrollRecords(prev => [res.payrollRecord, ...prev])
      }
      if (res?.transaction?.id) {
        setTransactions(prev => [res.transaction, ...prev])
      }
      await refreshData()
      return res
    })
  }

  // ----------------------------------------------------
  // CITAS & AGENDAMIENTO
  // ----------------------------------------------------
  const addAppointment = async (app, { skipApi = false } = {}) => {
    if (skipApi) {
      setAppointments(prev => [app, ...prev])
      return app
    }

    let saved = null
    if (app.isBlockedSlot || app.serviceId === 'block') {
      saved = await api.blockAppointmentSlot({
        specialistId: app.specialistId,
        date: app.date,
        startTime: app.blockStartTime || (app.time ? app.time.split('-')[0].trim() : '01:00 PM'),
        endTime: app.blockEndTime || (app.time && app.time.includes('-') ? app.time.split('-')[1].trim() : '02:00 PM'),
        reason: app.blockReason || 'Bloqueo de Horario',
        notes: app.blockNotes || ''
      })
    } else {
      const payload = {
        clientName: app.clientName,
        clientPhone: app.clientPhone,
        clientEmail: app.clientEmail,
        serviceId: app.serviceId,
        serviceIds: app.serviceIds,
        specialistId: app.specialistId,
        date: app.date,
        time: app.time,
        notes: app.notes
      }
      saved = hasActiveAuthSession() && api.adminBookAppointment
        ? await api.adminBookAppointment(payload)
        : await api.bookAppointment(payload)
    }

    if (saved && saved.id) {
      setAppointments(prev => [saved, ...prev])
    }
    refreshData()
    return saved
  }

  const payAppointment = async (id, paymentData) => {
    const res = await api.payAppointment(id, paymentData)
    const updatedApp = res?.appointment || res
    setAppointments(prev => prev.map(a => a.id === id ? { ...a, ...updatedApp, status: 'Pagada' } : a))
    if (res?.transaction?.id) {
      setTransactions(prev => [res.transaction, ...prev])
    }
    api.getCashSummary().then(sum => { if (sum?.today) setCashSummary(sum) }).catch(() => {})
    return res
  }

  const updateAppointmentStatus = async (id, newStatus, extraData = {}) => {
    if (newStatus === 'Pagada') {
      return payAppointment(id, extraData)
    }
    const saved = await api.updateAppointmentStatus(id, newStatus, extraData)
    setAppointments(prev => prev.map(a => a.id === id ? { ...a, ...(saved || { status: newStatus, ...extraData }) } : a))
    return saved
  }

  const reactivateAppointment = async (id) => {
    const saved = await api.updateAppointmentStatus(id, 'Reservada')
    setAppointments(prev => prev.map(a => a.id === id ? { ...a, ...(saved || { status: 'Reservada' }) } : a))
    return saved
  }

  const updateAppointment = async (id, updatedData) => {
    const saved = await api.updateAppointment(id, updatedData)
    setAppointments(prev => prev.map(a => a.id === id ? { ...a, ...(saved || updatedData) } : a))
    return saved
  }

  const cancelAppointment = async (id, { reason, details, responsibleName, ownerPin }) => {
    const targetApp = appointments.find(a => a.id === id)
    if (!targetApp) throw new Error('Cita no encontrada')

    const saved = await api.cancelAppointment(id, { reason, details, canceledBy: responsibleName, ownerPin })
    const nowStr = getLocalDateTimeString()

    setAppointments(prev => prev.map(a =>
      a.id === id
        ? {
            ...a,
            status: 'Cancelada',
            cancelReason: reason || 'Cancelación de Cita',
            cancelDetails: details || '',
            canceledBy: responsibleName || 'Administración',
            canceledAt: nowStr,
            // Lo que guardó el servidor manda (quién anuló de verdad, a qué hora)
            ...(saved || {}),
          }
        : a
    ))

    // Nota: no se borra la transacción local ni se escribe en localStorage 'reconciliations'.
    // El backend crea el contra-asiento ('Anulación de Servicio') y el registro de auditoría
    // inmutable. refreshData() trae la verdad de PostgreSQL.
    refreshData()
    return saved
  }

  const deleteAppointment = async (id) => {
    await api.deleteAppointment(id)
    setAppointments(prev => prev.filter(a => a.id !== id))
  }

  const addTransaction = async (tx, { skipApi = false } = {}) => {
    return withMoneyGuard(`add-tx-${tx.category}-${tx.description || ''}`, async () => {
      if (skipApi) {
        setTransactions(prev => [{ paymentMethod: 'Efectivo', ...tx }, ...prev])
        return tx
      }
      const saved = await api.createCashTransaction(tx)
      setTransactions(prev => [{ paymentMethod: 'Efectivo', ...(saved || tx) }, ...prev])
      api.getCashSummary().then(sum => { if (sum?.today) setCashSummary(sum) }).catch(() => {})
      return saved
    })
  }

  const addNotification = async (notif) => {
    const saved = await api.createAnnouncement(notif)
    if (saved && saved.id) {
      setNotifications(prev => [saved, ...prev])
    }
    return saved
  }

  const toggleNotificationActive = async (id) => {
    const saved = await api.toggleAnnouncement(id)
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, ...(saved || { active: !n.active }) } : n))
    return saved
  }

  const deleteNotification = async (id) => {
    await api.deleteAnnouncement(id)
    setNotifications(prev => prev.filter(n => n.id !== id))
  }

  const addClient = async (clientData) => {
    const saved = await api.createClient(clientData)
    if (saved && saved.id) {
      setClients(prev => {
        const exists = prev.some(c => c.id === saved.id)
        return exists ? prev.map(c => c.id === saved.id ? { ...c, ...saved } : c) : [saved, ...prev]
      })
    }
    return saved
  }

  const updateClient = async (id, updatedData) => {
    const saved = await api.updateClient(id, updatedData)
    setClients(prev => prev.map(c => c.id === id ? { ...c, ...(saved || updatedData) } : c))
    return saved
  }

  const deleteClient = async (id) => {
    await api.deleteClient(id)
    setClients(prev => prev.filter(c => c.id !== id))
  }

  // 11. Handlers de Membresías VIP
  const updateMembership = async (id, updatedFields) => {
    const saved = await api.updateMembership(id, updatedFields)
    setMemberships(prev => prev.map(m => m.id === id ? { ...m, ...(saved || updatedFields) } : m))
    return saved
  }

  const addMembership = async (newPlan) => {
    const saved = await api.createMembership(newPlan)
    if (saved && saved.id) {
      setMemberships(prev => [...prev, saved])
    }
    return saved
  }

  const deleteMembership = async (id) => {
    await api.deleteMembership(id)
    setMemberships(prev => prev.filter(m => m.id !== id))
  }

  // 12. Handlers de Días de Cierre, Festivos y Vacaciones
  const addClosedDate = async (data) => {
    const saved = await api.createClosedDate(data)
    if (saved && saved.id) {
      // eslint-disable-next-line no-unused-vars
      const { affectedAppointments, ...row } = saved
      setClosedDates(prev => [row, ...prev.filter(c => c.date !== row.date)])
    }
    return saved
  }

  const deleteClosedDate = async (id) => {
    await api.deleteClosedDate(id)
    setClosedDates(prev => prev.filter(c => c.id !== id))
  }

  const isDateClosed = (dateStr) => {
    return closedDates.find(c => c.date === dateStr) || null
  }

  return (
    <AdminContext.Provider value={{
      // Configuración & Roles
      businessConfig,
      updateBusinessConfig,
      currentUserRole,
      setCurrentUserRole,
      currentSpecialistId,
      setCurrentSpecialistId,
      verifyMasterPin,
      changeMasterPin,
      updateRolePin,

      // CMS Categorías & Servicios
      serviceCategories,
      servicesList,
      addCategory,
      updateCategory,
      deleteCategory,
      addService,
      updateService,
      deleteService,
      toggleServiceActive,

      // Tienda & Productos
      products,
      addProduct,
      bulkAddProducts,
      updateProduct,
      deleteProduct,
      toggleProductAvailability,
      sellProduct,

      // Equipo
      teamMembers,
      addTeamMember,
      updateTeamMember,
      deleteTeamMember,

      // Membresías VIP
      memberships,
      updateMembership,
      addMembership,
      deleteMembership,

      // Días de Cierre & Festivos
      closedDates,
      addClosedDate,
      deleteClosedDate,
      isDateClosed,

      // Citas & Agenda
      appointments,
      addAppointment,
      payAppointment,
      updateAppointmentStatus,
      reactivateAppointment,
      updateAppointment,
      deleteAppointment,
      cancelAppointment,

      // Caja & Finanzas
      transactions,
      addTransaction,
      cashSessions,
      activeCashSession,
      cashSummary,
      payrollRecords,
      openCashSession,
      closeCashSession,
      reconcileCashSession,
      settlePayroll,
      reconciliations,

      // Notificaciones & Clientes
      notifications,
      addNotification,
      toggleNotificationActive,
      deleteNotification,
      clients,
      addClient,
      updateClient,
      deleteClient,

      // Refresco de Base de Datos & Estado de Conexión
      refreshData,
      backendWaking,
      syncFailed
    }}>
      {children}
    </AdminContext.Provider>
  )
}

const defaultAdminContextFallback = {
  currentUserRole: 'GUEST',
  setCurrentUserRole: () => {},
  currentSpecialistId: null,
  setCurrentSpecialistId: () => {},
  businessConfig: {},
  updateBusinessConfig: () => {},
  teamMembers: [],
  addTeamMember: () => {},
  updateTeamMember: () => {},
  deleteTeamMember: () => {},
  serviceCategories: [],
  addCategory: () => {},
  updateCategory: () => {},
  deleteCategory: () => {},
  addService: () => {},
  updateService: () => {},
  deleteService: () => {},
  products: [],
  addProduct: () => {},
  bulkAddProducts: () => {},
  updateProduct: () => {},
  deleteProduct: () => {},
  toggleProductAvailability: () => {},
  sellProduct: () => {},
  appointments: [],
  addAppointment: () => {},
  payAppointment: () => {},
  updateAppointmentStatus: () => {},
  reactivateAppointment: () => {},
  cancelAppointment: () => {},
  transactions: [],
  addTransaction: () => {},
  cashSessions: [],
  activeCashSession: null,
  cashSummary: null,
  payrollRecords: [],
  openCashSession: () => {},
  closeCashSession: () => {},
  reconcileCashSession: () => {},
  settlePayroll: () => {},
  reconciliations: [],
  notifications: [],
  addNotification: () => {},
  toggleNotificationActive: () => {},
  deleteNotification: () => {},
  clients: [],
  addClient: () => {},
  updateClient: () => {},
  deleteClient: () => {},
  refreshData: () => {},
  backendWaking: false,
  syncFailed: false,
  memberships: [],
  closedDates: []
}

export function useAdmin() {
  const ctx = useContext(AdminContext)
  if (!ctx) {
    console.warn('[AdminContext Resilient] useAdmin invocado fuera de AdminProvider o durante recarga HMR. Se utiliza fallback seguro.')
    return defaultAdminContextFallback
  }
  return ctx
}

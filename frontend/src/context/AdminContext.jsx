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

export function AdminProvider({ children }) {
  // 1. Configuración del Negocio
  const [businessConfig, setBusinessConfig] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_business_config')
      return saved ? JSON.parse(saved) : initialBusinessConfig
    } catch (e) { return initialBusinessConfig }
  })

  // 2. Roles del Sistema: 'OWNER' (Propietaria / CEO) | 'ADMIN' (Administradora) | 'SPECIALIST' (Especialista)
  const [currentUserRole, setCurrentUserRole] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_admin_current_role')
      return saved || 'OWNER'
    } catch (e) { return 'OWNER' }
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

  // Sincronización Viva con PostgreSQL en Supabase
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
          'OWNER'
        )
        const activeSpecId = (
          sessionStorage.getItem('spa_specialist_id') ||
          localStorage.getItem('spa_admin_current_specialist_id') ||
          currentSpecialistId ||
          undefined
        )

        const isOwner = activeRole === 'OWNER'
        const canReadOps = ['OWNER', 'ADMIN', 'ADMIN_SERVICIOS'].includes(activeRole)
        const canReadApps = activeRole !== 'ADMIN_PRODUCTOS'
        const canReadAnnouncements = ['OWNER', 'ADMIN', 'ADMIN_PRODUCTOS'].includes(activeRole)

        try {
          const [
            liveAdminConfig,
            liveClients,
            liveSessions,
            liveTxs,
            liveApps,
            liveAdminAnnouncements
          ] = await Promise.all([
            isOwner && api.getAdminConfig ? api.getAdminConfig() : null,
            canReadOps && api.getClients ? api.getClients() : null,
            canReadOps && api.getCashSessions ? api.getCashSessions() : null,
            canReadOps && api.getCashTransactions ? api.getCashTransactions() : null,
            canReadApps && api.getAppointments ? api.getAppointments(undefined, activeRole, activeSpecId) : null,
            canReadAnnouncements && api.getAdminAnnouncements ? api.getAdminAnnouncements() : null
          ])

          if (liveAdminConfig && !liveAdminConfig.offline && !liveAdminConfig.unauthenticated) {
            setBusinessConfig(prev => ({ ...prev, ...liveAdminConfig }))
          }
          if (liveClients && Array.isArray(liveClients)) setClients(liveClients)
          if (liveSessions && Array.isArray(liveSessions)) setCashSessions(liveSessions)
          if (liveTxs && Array.isArray(liveTxs)) setTransactions(liveTxs)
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
    try { localStorage.setItem('spa_admin_business_config', JSON.stringify(businessConfig)) } catch (e) {}
  }, [businessConfig])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_memberships', JSON.stringify(memberships)) } catch (e) {}
  }, [memberships])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_closed_dates', JSON.stringify(closedDates)) } catch (e) {}
  }, [closedDates])

  useEffect(() => {
    try { localStorage.setItem('spa_admin_current_role', currentUserRole) } catch (e) {}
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
    setBusinessConfig(prev => {
      const merged = { ...prev, ...newConfig }
      api.updateConfig(merged)
      return merged
    })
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

    return await api.updateConfig(updatePayload)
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
    const tempId = categoryData.id || `cat-${Date.now()}`
    const newCat = {
      id: tempId,
      services: [],
      active: true,
      ...categoryData
    }
    setServiceCategories(prev => [...prev, newCat])
    const saved = await api.createCategory(categoryData)
    if (saved && saved.id) {
      setServiceCategories(prev => prev.map(c => c.id === tempId ? { ...c, ...saved, services: c.services || [] } : c))
    }
  }

  const updateCategory = (id, updatedData) => {
    setServiceCategories(prev => prev.map(c => c.id === id ? { ...c, ...updatedData } : c))
    api.updateCategory(id, updatedData)
  }

  const deleteCategory = (id) => {
    setServiceCategories(prev => prev.filter(c => c.id !== id))
    api.deleteCategory(id)
  }

  const addService = async (categoryId, serviceData) => {
    const tempId = serviceData.id || `srv-${Date.now()}`
    const newService = {
      id: tempId,
      active: true,
      ...serviceData
    }

    setServiceCategories(prev => prev.map(cat => {
      if (cat.id === categoryId) {
        return {
          ...cat,
          services: [...(cat.services || []), newService]
        }
      }
      return cat
    }))
    const saved = await api.createService({ categoryId, ...serviceData })
    if (saved && saved.id) {
      setServiceCategories(prev => prev.map(cat => ({
        ...cat,
        services: (cat.services || []).map(s => s.id === tempId ? { ...s, ...saved } : s)
      })))
    }
  }

  const updateService = (serviceId, updatedData) => {
    setServiceCategories(prev => prev.map(cat => ({
      ...cat,
      services: (cat.services || []).map(s => s.id === serviceId ? { ...s, ...updatedData } : s)
    })))
    api.updateService(serviceId, updatedData)
  }

  const toggleServiceActive = (serviceId) => {
    setServiceCategories(prev => prev.map(cat => ({
      ...cat,
      services: (cat.services || []).map(s => {
        if (s.id === serviceId) {
          const nextActive = s.active !== false ? false : true
          api.updateService(serviceId, { active: nextActive })
          return { ...s, active: nextActive }
        }
        return s
      })
    })))
  }

  const deleteService = (serviceId) => {
    setServiceCategories(prev => prev.map(cat => ({
      ...cat,
      services: (cat.services || []).filter(s => s.id !== serviceId)
    })))
    api.deleteService(serviceId)
  }

  // Array aplanado de todos los servicios para vistas que lo requieran
  const servicesList = serviceCategories.flatMap(cat => 
    (cat.services || []).map(s => ({ ...s, categoryId: cat.id, categoryName: cat.name }))
  )

  // ----------------------------------------------------
  // GESTIÓN DE PRODUCTOS & STOCK
  // ----------------------------------------------------
  const addProduct = async (productData) => {
    const tempId = `prod-${Date.now()}`
    const newProduct = {
      id: tempId,
      stock: 10,
      status: 'Disponible',
      rating: 5,
      reviews: 0,
      active: true,
      ...productData
    }
    setProducts(prev => [newProduct, ...prev])
    const saved = await api.createProduct(productData)
    if (saved && saved.id) {
      setProducts(prev => prev.map(p => p.id === tempId ? { ...p, ...saved } : p))
    }
  }

  const updateProduct = (id, updatedData) => {
    setProducts(prev => prev.map(p => p.id === id ? { ...p, ...updatedData } : p))
    api.updateProduct(id, updatedData)
  }

  const deleteProduct = (id) => {
    setProducts(prev => prev.filter(p => p.id !== id))
    api.deleteProduct(id)
  }

  const toggleProductAvailability = (id) => {
    setProducts(prev => prev.map(p => {
      if (p.id === id) {
        const isAvailable = p.status === 'Disponible' || p.stock > 0
        const nextStatus = isAvailable ? 'Agotado' : 'Disponible'
        const nextStock = isAvailable ? 0 : 10
        api.updateProduct(id, { status: nextStatus, stock: nextStock })
        return {
          ...p,
          status: nextStatus,
          stock: nextStock
        }
      }
      return p
    }))
  }

  // ----------------------------------------------------
  // GESTIÓN DE EQUIPO
  // ----------------------------------------------------
  const addTeamMember = async (member) => {
    const tempId = member.id || `team-${Date.now()}`
    const newMember = {
      id: tempId,
      active: true,
      commissionRate: 45,
      ...member
    }
    setTeamMembers(prev => [...prev, newMember])
    const saved = await api.createTeamMember(member)
    if (saved && saved.id) {
      setTeamMembers(prev => prev.map(m => m.id === tempId ? { ...m, ...saved } : m))
    }
  }

  const updateTeamMember = (id, updated) => {
    setTeamMembers(prev => prev.map(m => m.id === id ? { ...m, ...updated } : m))
    api.updateTeamMember(id, updated)
  }

  const deleteTeamMember = (id) => {
    setTeamMembers(prev => prev.filter(m => m.id !== id))
    api.deleteTeamMember(id)
  }

  // ----------------------------------------------------
  // CAJA & ARQUEO CIEGO
  // ----------------------------------------------------
  const activeCashSession = cashSessions.find(s => s.status === 'Abierta')

  const openCashSession = ({ responsibleId, responsibleName, initialBase, notes }) => {
    const nowStr = getLocalDateTimeString()
    const newSession = {
      id: `session-${Date.now()}`,
      responsibleId: responsibleId || '1',
      responsibleName: responsibleName || 'Catheryne Ríos',
      initialBase: parseFloat(initialBase) || 0,
      openedAt: nowStr,
      closedAt: null,
      status: 'Abierta',
      notes: notes || 'Apertura de Turno de Caja'
    }
    setCashSessions(prev => [newSession, ...prev])
    api.openCashSession(newSession)
  }

  const closeCashSession = ({ actualCash, notes }) => {
    if (!activeCashSession) return
    const nowStr = getLocalDateTimeString()
    
    const cashInflows = transactions
      .filter(t => t.type === 'Ingreso' && (t.paymentMethod === 'Efectivo' || !t.paymentMethod))
      .reduce((acc, t) => acc + t.amount, 0)

    const cashOutflows = transactions
      .filter(t => t.type === 'Egreso' && (t.paymentMethod === 'Efectivo' || !t.paymentMethod))
      .reduce((acc, t) => acc + t.amount, 0)

    const expectedCash = activeCashSession.initialBase + cashInflows - cashOutflows
    const realCash = parseFloat(actualCash) || 0
    const difference = realCash - expectedCash

    setCashSessions(prev => prev.map(s => {
      if (s.id === activeCashSession.id) {
        return {
          ...s,
          actualCash: realCash,
          closedAt: nowStr,
          status: 'Cerrada',
          difference,
          isReconciled: difference === 0,
          reconciliationStatus: difference === 0 ? 'Cuadrada Perfecta' : 'Pendiente Reconciliación',
          closingNotes: notes || ''
        }
      }
      return s
    }))
    api.closeCashSession({ actualCash: realCash, closingNotes: notes || '' })
  }

  const reconcileCashSession = ({ sessionId, resolutionType, amount, reason, resolvedBy }) => {
    const nowStr = getLocalDateTimeString()
    const recId = `rec-${Date.now()}`

    const newRec = {
      id: recId,
      sessionId,
      resolutionType,
      amount: parseFloat(amount) || 0,
      reason,
      resolvedBy,
      resolvedAt: nowStr
    }

    setReconciliations(prev => [newRec, ...prev])

    setCashSessions(prev => prev.map(s => {
      if (s.id === sessionId) {
        return {
          ...s,
          isReconciled: true,
          reconciliationId: recId,
          reconciliationStatus: 'Reconciliada & Cuadrada',
          resolutionType,
          resolutionReason: reason
        }
      }
      return s
    }))

    addTransaction({
      id: `tx-${Date.now()}`,
      type: resolutionType === 'Reposición Responsable' || resolutionType === 'Ajuste de Sobrante' || resolutionType === 'Pago Olvidado' ? 'Ingreso' : 'Egreso',
      amount: parseFloat(amount) || 0,
      description: `[Reconciliación de Caja] ${resolutionType}: ${reason}`,
      category: 'Ajuste de Caja',
      paymentMethod: 'Efectivo',
      date: getLocalDateString()
    })

    api.reconcileCashSession(sessionId, { resolutionType, amount, reason, resolvedBy })
  }

  // ----------------------------------------------------
  // CITAS & AGENDAMIENTO
  // ----------------------------------------------------
  const addAppointment = async (app, { skipApi = false } = {}) => {
    const specialist = teamMembers.find(t => t.id === app.specialistId)
    const rate = specialist?.commissionRate || 45
    const netCommission = app.isBlockedSlot ? 0 : ((app.price || 0) * rate) / 100
    const tempId = app.id || `app-${Date.now()}`

    setAppointments(prev => [{ ...app, id: tempId, commissionAmount: netCommission }, ...prev])

    if (skipApi) return

    try {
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
        saved = await api.bookAppointment({
          clientName: app.clientName,
          clientPhone: app.clientPhone || '3000000000',
          clientEmail: app.clientEmail,
          serviceId: app.serviceId,
          serviceIds: app.serviceIds,
          specialistId: app.specialistId,
          date: app.date,
          time: app.time,
          notes: app.notes
        })
      }

      if (saved && saved.id) {
        setAppointments(prev => prev.map(a => a.id === tempId ? { ...a, ...saved } : a))
      }
      refreshData()
    } catch (err) {
      console.warn('Fallo al sincronizar cita con PostgreSQL:', err)
    }
  }

  const updateAppointmentStatus = (id, newStatus, extraData = {}) => {
    setAppointments(prev => prev.map(a => a.id === id ? { ...a, status: newStatus, ...extraData } : a))
    api.updateAppointmentStatus(id, newStatus, extraData)
  }

  const reactivateAppointment = (id) => {
    setAppointments(prev => prev.map(a => a.id === id ? { ...a, status: 'Reservada' } : a))
    api.updateAppointmentStatus(id, 'Reservada')
  }

  const updateAppointment = (id, updatedData) => {
    setAppointments(prev => prev.map(a => a.id === id ? { ...a, ...updatedData } : a))
    api.updateAppointment(id, updatedData)
  }

  const cancelAppointment = (id, { reason, details, responsibleName }) => {
    const targetApp = appointments.find(a => a.id === id)
    if (!targetApp) return

    const nowStr = getLocalDateTimeString()

    setAppointments(prev => prev.map(a => {
      if (a.id === id) {
        return {
          ...a,
          status: 'Cancelada',
          cancelReason: reason || 'Cancelación de Cita',
          cancelDetails: details || '',
          canceledBy: responsibleName || 'Administración',
          canceledAt: nowStr
        }
      }
      return a
    }))

    setTransactions(prev => prev.filter(t => !t.description.includes(targetApp.clientName) || !t.description.includes(targetApp.serviceName)))

    const auditRecord = {
      id: `rec-cancel-${Date.now()}`,
      sessionId: 'appointment-audit',
      resolutionType: 'Anulación de Cita',
      amount: targetApp.price || 0,
      reason: `Cita anulada: ${targetApp.serviceName} ($${(targetApp.price || 0).toLocaleString()} COP) de ${targetApp.clientName}. Motivo: ${reason}${details ? ` - Detalle: ${details}` : ''}`,
      resolvedBy: responsibleName || 'Administración',
      resolvedAt: nowStr
    }
    setReconciliations(prev => [auditRecord, ...prev])
    api.cancelAppointment(id, { reason, details, canceledBy: responsibleName })
  }

  const deleteAppointment = (id) => {
    setAppointments(prev => prev.filter(a => a.id !== id))
    api.deleteAppointment(id)
  }

  const addTransaction = (tx, { skipApi = false } = {}) => {
    setTransactions(prev => [{ paymentMethod: 'Efectivo', ...tx }, ...prev])
    if (!skipApi) {
      api.createCashTransaction(tx)
    }
  }

  const addNotification = async (notif) => {
    const tempId = notif.id || `notif-${Date.now()}`
    setNotifications(prev => [{ ...notif, id: tempId }, ...prev])
    const saved = await api.createAnnouncement(notif)
    if (saved && saved.id) {
      setNotifications(prev => prev.map(n => n.id === tempId ? saved : n))
    }
  }
  const toggleNotificationActive = (id) => {
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, active: !n.active } : n))
    api.toggleAnnouncement(id)
  }
  const deleteNotification = (id) => {
    setNotifications(prev => prev.filter(n => n.id !== id))
    api.deleteAnnouncement(id)
  }

  const addClient = async (clientData) => {
    const tempId = clientData.id || `client-${Date.now()}`
    setClients(prev => [{ ...clientData, id: tempId }, ...prev])
    const saved = await api.createClient(clientData)
    if (saved && saved.id) {
      setClients(prev => prev.map(c => c.id === tempId ? { ...c, ...saved } : c))
    }
  }

  const updateClient = (id, updatedData) => {
    setClients(prev => prev.map(c => c.id === id ? { ...c, ...updatedData } : c))
    api.updateClient(id, updatedData)
  }

  // 11. Handlers de Membresías VIP
  const updateMembership = (id, updatedFields) => {
    setMemberships(prev => {
      const updated = prev.map(m => m.id === id ? { ...m, ...updatedFields } : m)
      api.updateMembership(id, updatedFields)
      return updated
    })
  }

  const addMembership = async (newPlan) => {
    const planId = newPlan.id || `plan-${Date.now()}`
    const planWithId = { ...newPlan, id: planId }
    setMemberships(prev => [...prev, planWithId])
    try {
      const saved = await api.createMembership(newPlan)
      if (saved && saved.id) {
        setMemberships(prev => prev.map(m => m.id === planId ? saved : m))
      }
    } catch (e) {
      console.warn('Fallo al crear membresía en DB:', e)
    }
  }

  const deleteMembership = (id) => {
    setMemberships(prev => prev.filter(m => m.id !== id))
    api.deleteMembership(id)
  }

  // 12. Handlers de Días de Cierre, Festivos y Vacaciones
  const addClosedDate = (data) => {
    const newClose = {
      id: `close-${Date.now()}`,
      date: data.date,
      reason: data.reason || 'Cierre de Sede',
      type: data.type || 'Festivo'
    }
    setClosedDates(prev => [newClose, ...prev])
    api.createClosedDate(data)
  }

  const deleteClosedDate = (id) => {
    setClosedDates(prev => prev.filter(c => c.id !== id))
    api.deleteClosedDate(id)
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
      updateProduct,
      deleteProduct,
      toggleProductAvailability,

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
      openCashSession,
      closeCashSession,
      reconcileCashSession,
      reconciliations,

      // Notificaciones & Clientes
      notifications,
      addNotification,
      toggleNotificationActive,
      deleteNotification,
      clients,
      addClient,
      updateClient,

      // Refresco de Base de Datos & Estado de Conexión
      refreshData,
      backendWaking
    }}>
      {children}
    </AdminContext.Provider>
  )
}

const defaultAdminContextFallback = {
  currentUserRole: 'OWNER',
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
  updateProduct: () => {},
  deleteProduct: () => {},
  toggleProductAvailability: () => {},
  appointments: [],
  addAppointment: () => {},
  updateAppointmentStatus: () => {},
  reactivateAppointment: () => {},
  cancelAppointment: () => {},
  transactions: [],
  addTransaction: () => {},
  cashSessions: [],
  activeCashSession: null,
  openCashSession: () => {},
  closeCashSession: () => {},
  reconcileCashSession: () => {},
  reconciliations: [],
  notifications: [],
  addNotification: () => {},
  toggleNotificationActive: () => {},
  deleteNotification: () => {},
  clients: [],
  addClient: () => {},
  updateClient: () => {},
  refreshData: () => {},
  backendWaking: false,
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

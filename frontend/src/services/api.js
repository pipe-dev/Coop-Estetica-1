// Cliente de conexión HTTP y sincronización viva con PostgreSQL para Catheryne Ríos Estética
// En producción la dirección del backend es fija (evita que una variable vieja en Vercel apunte a otro servidor).
// VITE_API_URL solo se respeta al desarrollar en localhost.
export const PRODUCTION_API_URL = 'https://catheryne-rios-backend.onrender.com/api'
export const getApiBaseUrl = () => {
  const host = typeof window !== 'undefined' ? window.location.hostname : 'localhost'
  const isLocal = host === 'localhost' || host === '127.0.0.1'
  if (!isLocal) return PRODUCTION_API_URL
  return import.meta.env.VITE_API_URL || 'http://localhost:4000/api'
}
const API_BASE_URL = getApiBaseUrl()

const wakeListeners = new Set()
let inFlightPublicCount = 0
let wakeDelayTimer = null
let isBackendWaking = false

const setWakingState = (next) => {
  if (isBackendWaking === next) return
  isBackendWaking = next
  wakeListeners.forEach((cb) => {
    try { cb(next) } catch {}
  })
}

export const subscribeBackendWakeState = (cb) => {
  wakeListeners.add(cb)
  cb(isBackendWaking)
  return () => wakeListeners.delete(cb)
}

const beginPublicRequest = () => {
  inFlightPublicCount += 1
  if (inFlightPublicCount === 1 && !wakeDelayTimer) {
    wakeDelayTimer = setTimeout(() => {
      wakeDelayTimer = null
      if (inFlightPublicCount > 0) setWakingState(true)
    }, 3500)
  }
}

const endPublicRequest = (succeeded) => {
  inFlightPublicCount = Math.max(0, inFlightPublicCount - 1)
  if (inFlightPublicCount === 0 && wakeDelayTimer) {
    clearTimeout(wakeDelayTimer)
    wakeDelayTimer = null
  }
  if (succeeded || inFlightPublicCount === 0) {
    setWakingState(false)
  }
}

const RETRYABLE_STATUSES = new Set([408, 429, 502, 503, 504, 520, 521, 522, 523, 524])

const fetchPublicJson = async (path, fallbackLabel, { retries = 2, timeoutMs = 45000 } = {}) => {
  beginPublicRequest()
  let succeeded = false
  try {
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
      try {
        const res = await fetch(
          `${API_BASE_URL}${path}`,
          controller ? { signal: controller.signal } : undefined,
        )
        if (timer) clearTimeout(timer)
        if (res.ok) {
          succeeded = true
          return await res.json()
        }
        if (!RETRYABLE_STATUSES.has(res.status) || attempt === retries) {
          throw new Error(`HTTP ${res.status}`)
        }
      } catch (err) {
        if (timer) clearTimeout(timer)
        if (attempt === retries) {
          console.warn(`API offline (${fallbackLabel}): usando respaldo local`, err)
          return null
        }
      }
      setWakingState(true)
      await new Promise((r) => setTimeout(r, 3500 * (attempt + 1)))
    }
    return null
  } finally {
    endPublicRequest(succeeded)
  }
}

export const purgeAdminAuth = (reason = 'Sesión no válida o expirada') => {
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem('spa_admin_token')
      sessionStorage.removeItem('spa_admin_authed')
      sessionStorage.removeItem('spa_admin_role')
      localStorage.removeItem('spa_admin_token')
      localStorage.removeItem('spa_admin_authed')
      localStorage.removeItem('spa_admin_current_role')
    } catch (e) {}
    window.dispatchEvent(new CustomEvent('spa_auth_ejected', { detail: { reason } }))
  }
}

export const getAdminHeaders = () => {
  const token = typeof window !== 'undefined' ? (sessionStorage.getItem('spa_admin_token') || localStorage.getItem('spa_admin_token')) : null
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers['Authorization'] = `Bearer ${token}`
  return headers
}

export const authFetch = async (url, options = {}) => {
  const adminToken = typeof window !== 'undefined' ? (sessionStorage.getItem('spa_admin_token') || localStorage.getItem('spa_admin_token')) : null
  // El acceso de solo telemetría vive aparte para no pisar la sesión de administración.
  const telemetryToken = typeof window !== 'undefined' && String(url).includes('/system-logs') ? sessionStorage.getItem('spa_telemetry_token') : null
  const token = adminToken || telemetryToken
  if (!token || token.startsWith('local-')) {
    purgeAdminAuth('Sesión no autenticada o inválida.')
    throw new Error('401 Unauthorized: Sesión expirada o no iniciada')
  }

  const adminHeaders = getAdminHeaders()
  if (telemetryToken && !adminToken) adminHeaders['Authorization'] = `Bearer ${telemetryToken}`
  const headers = {
    ...adminHeaders,
    ...(options.headers || {})
  }
  const res = await fetch(url, { ...options, headers })
  if (res.status === 401) {
    // Solo expulsar si el token expiró o es inválido
    purgeAdminAuth('Acceso denegado: Token no válido, manipulado o expirado. Se ha cerrado la sesión por seguridad.')
    throw new Error('401 Unauthorized: Sesión expulsada')
  }
  if (res.status === 403) {
    const errData = await res.json().catch(() => ({}))
    throw new Error(errData.message || '403 Forbidden: Sin permisos para esta acción')
  }
  return res
}

const parseApiJsonOrThrow = async (res, fallbackMsg = 'Error en la operación') => {
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    const msg = Array.isArray(err.message) ? err.message.join(', ') : err.message
    throw new Error(msg || `${fallbackMsg} (HTTP ${res.status})`)
  }
  return await res.json()
}

export const api = {
  // ----------------------------------------------------
  // 0. KEEP-ALIVE LIGERO (DESPERTAR SERVIDOR SIN TOCAR DB)
  // ----------------------------------------------------
  async ping() {
    try {
      const res = await fetch(`${API_BASE_URL}/ping`, { cache: 'no-store' })
      return res.ok
    } catch {
      return false
    }
  },

  // ----------------------------------------------------
  // 1. CONFIGURACIÓN DEL NEGOCIO
  // ----------------------------------------------------
  async getConfig() {
    return fetchPublicJson('/config', 'configuración')
  },

  async getAdminConfig() {
    try {
      const res = await authFetch(`${API_BASE_URL}/admin/config`)
      if (!res.ok) throw new Error('Error al obtener configuración administrativa')
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      console.warn('Fallo al obtener configuración administrativa, intentando fallback público:', e)
      return this.getConfig()
    }
  },

  async verifyPin(pin) {
    try {
      const res = await fetch(`${API_BASE_URL}/auth/verify-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: String(pin).trim() }),
      })
      if (res.status === 429) {
        const lim = await res.json().catch(() => ({}))
        return { valid: false, rateLimited: true, error: lim.message || 'Demasiados intentos. Espera unos minutos antes de reintentar.' }
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        return { valid: false, error: errData.message || 'PIN no válido' }
      }
      return await res.json()
    } catch (e) {
      console.error('Fallo al validar PIN con el servidor:', e)
      return { valid: false, error: 'Servidor no disponible', networkError: true }
    }
  },

  async changeMyPin(currentPin, newPin) {
    const res = await authFetch(`${API_BASE_URL}/auth/change-my-pin`, {
      method: 'POST',
      body: JSON.stringify({ currentPin, newPin }),
    })
    return parseApiJsonOrThrow(res, 'No se pudo cambiar el PIN')
  },

  async bindSpecialistSession(teamMemberId, baseToken) {
    const res = await fetch(`${API_BASE_URL}/auth/specialist-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${baseToken}`,
      },
      body: JSON.stringify({ teamMemberId }),
    })
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}))
      throw new Error(errData.message || 'No se pudo vincular el perfil de especialista.')
    }
    return await res.json()
  },

  async updateConfig(data) {
    const res = await authFetch(`${API_BASE_URL}/config`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar configuración')
  },

  // ----------------------------------------------------
  // 2. CATEGORÍAS & SERVICIOS
  // ----------------------------------------------------
  async getCategories() {
    return fetchPublicJson('/categories', 'categorías')
  },

  async getAdminCategories() {
    try {
      const res = await authFetch(`${API_BASE_URL}/admin/categories`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async createCategory(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/categories`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al crear categoría')
  },

  async updateCategory(id, data) {
    const res = await authFetch(`${API_BASE_URL}/admin/categories/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar categoría')
  },

  async deleteCategory(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/categories/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar categoría')
  },

  async getServices() {
    return fetchPublicJson('/services', 'servicios')
  },

  async createService(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/services`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al crear servicio')
  },

  async updateService(id, data, ownerPin) {
    const res = await authFetch(`${API_BASE_URL}/admin/services/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ ...data, ...(ownerPin ? { ownerPin } : {}) }),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar servicio')
  },

  async deleteService(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/services/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar servicio')
  },

  // ----------------------------------------------------
  // 3. PRODUCTOS DE LA TIENDA
  // ----------------------------------------------------
  async getProducts() {
    return fetchPublicJson('/products', 'productos')
  },

  async getAdminProducts() {
    try {
      const res = await authFetch(`${API_BASE_URL}/admin/products`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async createProduct(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/products`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al crear producto')
  },

  async bulkCreateProducts(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/products/bulk`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al subir productos en lote')
  },

  async updateProduct(id, data) {
    const res = await authFetch(`${API_BASE_URL}/admin/products/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar producto')
  },

  async toggleProductAvailability(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/products/${id}/toggle`, {
      method: 'PATCH',
    })
    return parseApiJsonOrThrow(res, 'Error al cambiar disponibilidad')
  },

  async sellProduct(id, data) {
    const res = await authFetch(`${API_BASE_URL}/admin/products/${id}/sell`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al registrar venta de producto')
  },

  // Ventas de productos recientes y su anulación (la dueña y la administración de productos)
  async getProductSales() {
    const res = await authFetch(`${API_BASE_URL}/admin/products/sales`)
    return parseApiJsonOrThrow(res, 'No se pudieron cargar las ventas de productos')
  },

  async voidProductSale(id, reason) {
    const res = await authFetch(`${API_BASE_URL}/admin/products/sales/${id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
    return parseApiJsonOrThrow(res, 'No se pudo anular la venta')
  },

  async deleteProduct(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/products/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar producto')
  },

  // ----------------------------------------------------
  // 4. EQUIPO DE ESPECIALISTAS
  // ----------------------------------------------------
  async getTeam() {
    return fetchPublicJson('/team', 'equipo')
  },

  async getAdminTeam() {
    try {
      const res = await authFetch(`${API_BASE_URL}/admin/team`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async createTeamMember(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/team`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al crear especialista')
  },

  async updateTeamMember(id, data, ownerPin) {
    const res = await authFetch(`${API_BASE_URL}/admin/team/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ ...data, ...(ownerPin ? { ownerPin } : {}) }),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar especialista')
  },

  // Horario de reservas (dueña y administración de servicios)
  async getSchedule() {
    const res = await authFetch(`${API_BASE_URL}/admin/schedule`)
    return parseApiJsonOrThrow(res, 'No se pudo cargar el horario')
  },

  async updateSchedule(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/schedule`, { method: 'PUT', body: JSON.stringify(data) })
    return parseApiJsonOrThrow(res, 'No se pudo guardar el horario')
  },

  // Ausencias de las especialistas (vacaciones, incapacidad, permisos)
  async getTimeOff() {
    const res = await authFetch(`${API_BASE_URL}/admin/team/time-off`)
    return parseApiJsonOrThrow(res, 'No se pudieron cargar las ausencias')
  },

  async createTimeOff(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/team/time-off`, { method: 'POST', body: JSON.stringify(data) })
    return parseApiJsonOrThrow(res, 'No se pudo guardar la ausencia')
  },

  async deleteTimeOff(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/team/time-off/${id}`, { method: 'DELETE' })
    return parseApiJsonOrThrow(res, 'No se pudo quitar la ausencia')
  },

  async deleteTeamMember(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/team/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar especialista')
  },

  // ----------------------------------------------------
  // 5. MEMBRESÍAS VIP
  // ----------------------------------------------------
  async getMemberships() {
    return fetchPublicJson('/memberships', 'membresías')
  },

  async createMembership(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/memberships`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al crear membresía')
  },

  async updateMembership(id, data) {
    const res = await authFetch(`${API_BASE_URL}/admin/memberships/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar membresía')
  },

  async deleteMembership(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/memberships/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar membresía')
  },

  // ----------------------------------------------------
  // 6. DÍAS DE CIERRE, FESTIVOS & VACACIONES
  // ----------------------------------------------------
  async getClosedDates() {
    return fetchPublicJson('/closed-dates', 'fechas de cierre')
  },

  async createClosedDate(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/closed-dates`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al guardar fecha de cierre')
  },

  async deleteClosedDate(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/closed-dates/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar fecha de cierre')
  },

  // ----------------------------------------------------
  // 7. CLIENTES (CRM)
  // ----------------------------------------------------
  async getClients(search = '', limit = 300) {
    try {
      const params = new URLSearchParams()
      if (search) params.append('search', search)
      if (limit) params.append('limit', String(limit))
      const qs = params.toString()
      const res = await authFetch(`${API_BASE_URL}/clients${qs ? `?${qs}` : ''}`)
      if (!res.ok) throw new Error('Error al obtener clientes')
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      console.warn('API offline: usando clientes locales', e)
      return null
    }
  },

  async createClient(data) {
    const res = await authFetch(`${API_BASE_URL}/clients`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al guardar clienta')
  },

  async updateClient(id, data) {
    const res = await authFetch(`${API_BASE_URL}/clients/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar clienta')
  },

  async deleteClient(id) {
    const res = await authFetch(`${API_BASE_URL}/clients/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar clienta')
  },

  // ----------------------------------------------------
  // 8. CITAS & AGENDA
  // ----------------------------------------------------
  async getAvailability(date, duration = 60, specialistId) {
    const params = new URLSearchParams()
    if (date) params.append('date', date)
    if (duration) params.append('duration', String(duration))
    if (specialistId && specialistId !== 'any') params.append('specialistId', specialistId)
    return fetchPublicJson(`/appointments/availability?${params.toString()}`, 'disponibilidad continua')
  },

  async getAppointments(dateStr, role, specialistId) {
    try {
      const params = new URLSearchParams()
      if (dateStr) params.append('date', dateStr)
      if (role) params.append('role', role)
      if (specialistId) params.append('specialistId', specialistId)
      
      const res = await authFetch(`${API_BASE_URL}/appointments?${params.toString()}`)
      if (!res.ok) throw new Error('Error al obtener agenda')
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      console.warn('API offline: usando citas locales', e)
      return null
    }
  },

  async adminBookAppointment(data) {
    const res = await authFetch(`${API_BASE_URL}/appointments/admin-book`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al agendar cita administrativa')
  },

  async payAppointment(id, data) {
    const res = await authFetch(`${API_BASE_URL}/appointments/${id}/pay`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al registrar cobro de la cita')
  },

  async updateAppointmentStatus(id, status, extraData = {}) {
    const res = await authFetch(`${API_BASE_URL}/appointments/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...extraData }),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar estado de la cita')
  },

  async cancelAppointment(id, data) {
    const res = await authFetch(`${API_BASE_URL}/appointments/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al cancelar cita')
  },

  async blockAppointmentSlot(data) {
    const res = await authFetch(`${API_BASE_URL}/appointments/block`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al bloquear horario')
  },

  async updateAppointment(id, data) {
    const res = await authFetch(`${API_BASE_URL}/appointments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al actualizar cita')
  },

  async deleteAppointment(id) {
    const res = await authFetch(`${API_BASE_URL}/appointments/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar cita o bloqueo')
  },

  // La clave de idempotencia hace que un reintento (mala señal, doble clic) devuelva la misma cita en vez de duplicarla.
  async bookAppointment(data, idempotencyKey) {
    let res
    try {
      res = await fetch(`${API_BASE_URL}/appointments/book`, {
        method: 'POST',
        headers: { ...getAdminHeaders(), ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
        body: JSON.stringify(data),
      })
    } catch (networkError) {
      const err = new Error('No pudimos conectar con el sistema. Revisa tu conexión a internet y vuelve a intentar.')
      err.status = 0
      throw err
    }

    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}))
      const msg = Array.isArray(errorData.message) ? errorData.message.join(', ') : errorData.message
      const err = new Error(
        res.status === 429
          ? 'Hiciste muchos intentos seguidos. Espera un minuto y vuelve a intentar.'
          : msg || 'El horario que elegiste ya fue tomado por otra persona. Por favor selecciona otra hora.',
      )
      err.status = res.status
      throw err
    }

    return await res.json()
  },

  // ----------------------------------------------------
  // 9. CAJA, SESIONES & TRANSACCIONES
  // ----------------------------------------------------
  async getActiveCashSession() {
    try {
      const res = await authFetch(`${API_BASE_URL}/cash/active`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async getCashSessions() {
    try {
      const res = await authFetch(`${API_BASE_URL}/cash/sessions`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async openCashSession(data) {
    const res = await authFetch(`${API_BASE_URL}/cash/open`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al abrir caja')
  },

  async closeCashSession(data) {
    const res = await authFetch(`${API_BASE_URL}/cash/close`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al cerrar caja')
  },

  async reconcileCashSession(id, data) {
    const res = await authFetch(`${API_BASE_URL}/cash/reconcile/${id}`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al reconciliar caja')
  },

  async getCashTransactions(limit = 300) {
    try {
      const res = await authFetch(`${API_BASE_URL}/cash/transactions?limit=${limit}`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async getCashSummary() {
    try {
      const res = await authFetch(`${API_BASE_URL}/cash/summary`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async getPayrollRecords(specialistId) {
    try {
      const query = specialistId ? `?specialistId=${encodeURIComponent(specialistId)}` : ''
      const res = await authFetch(`${API_BASE_URL}/cash/payroll${query}`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async settlePayroll(data) {
    const res = await authFetch(`${API_BASE_URL}/cash/payroll`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al liquidar nómina')
  },

  async createCashTransaction(data) {
    const res = await authFetch(`${API_BASE_URL}/cash/transactions`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al registrar movimiento en caja')
  },

  // ----------------------------------------------------
  // SUITE FINANCIERA (EXCEL A WEB)
  // ----------------------------------------------------
  async getDailyMatrix(date) {
    try {
      const query = date ? `?date=${encodeURIComponent(date)}` : ''
      const res = await authFetch(`${API_BASE_URL}/cash/daily-matrix${query}`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async getMonthlyLedger(year, month) {
    try {
      const query = `?year=${year}&month=${month}`
      const res = await authFetch(`${API_BASE_URL}/cash/monthly-ledger${query}`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async getCategoryFlow(startDate, endDate) {
    try {
      const query = `?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`
      const res = await authFetch(`${API_BASE_URL}/cash/category-flow${query}`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async createCashExpense(data) {
    const res = await authFetch(`${API_BASE_URL}/cash/expenses`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al registrar gasto')
  },

  async createCashAdvance(data) {
    const res = await authFetch(`${API_BASE_URL}/cash/advances`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al registrar anticipo')
  },

  async voidCashTransaction(id, reason) {
    const res = await authFetch(`${API_BASE_URL}/cash/transactions/${id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
    return parseApiJsonOrThrow(res, 'No se pudo anular el movimiento')
  },

  // Nómina pendiente de todas las especialistas con movimiento: { until, specialists: [...] }
  async getPendingPayroll(periodEnd) {
    // El servidor recibe la fecha de corte como "until" (YYYY-MM-DD); sin ella cuenta hasta este instante.
    const qs = periodEnd ? `?until=${encodeURIComponent(periodEnd)}` : ''
    const res = await authFetch(`${API_BASE_URL}/cash/payroll/pending${qs}`)
    return parseApiJsonOrThrow(res, 'No se pudo calcular la nómina')
  },

  async voidPayroll(id, reason) {
    const res = await authFetch(`${API_BASE_URL}/cash/payroll/${id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    })
    return parseApiJsonOrThrow(res, 'No se pudo anular la nómina')
  },

  async explainCashDifference(sessionId, note) {
    const res = await authFetch(`${API_BASE_URL}/cash/sessions/${sessionId}/explain`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    })
    return parseApiJsonOrThrow(res, 'No se pudo guardar la explicación')
  },
  // ----------------------------------------------------
  // 10. USUARIOS, PIN PERSONAL Y AUDITORÍA
  // ----------------------------------------------------
  async getUsers() {
    const res = await authFetch(`${API_BASE_URL}/admin/users`)
    return parseApiJsonOrThrow(res, 'No se pudo cargar la lista de usuarios')
  },

  async createUser(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/users`, { method: 'POST', body: JSON.stringify(data) })
    return parseApiJsonOrThrow(res, 'No se pudo crear el usuario')
  },

  async updateUser(id, data) {
    const res = await authFetch(`${API_BASE_URL}/admin/users/${id}`, { method: 'PUT', body: JSON.stringify(data) })
    return parseApiJsonOrThrow(res, 'No se pudo actualizar el usuario')
  },

  async getAuditLog({ from, to, search, page = 1, limit = 50 } = {}) {
    const params = new URLSearchParams()
    if (from) params.append('from', from)
    if (to) params.append('to', to)
    if (search) params.append('search', search)
    params.append('page', String(page))
    params.append('limit', String(limit))
    const res = await authFetch(`${API_BASE_URL}/admin/audit?${params.toString()}`)
    return parseApiJsonOrThrow(res, 'No se pudo cargar el historial')
  },
  // ----------------------------------------------------
  // 11. TELEMETRÍA Y LOGS DEL SISTEMA
  // ----------------------------------------------------
  async getSystemLogs({ level, source, search, page = 1, limit = 25 } = {}) {
    try {
      const params = new URLSearchParams()
      if (level && level !== 'ALL') params.append('level', level)
      if (source && source !== 'ALL') params.append('source', source)
      if (search) params.append('search', search)
      params.append('page', String(page))
      params.append('limit', String(limit))

      const res = await authFetch(`${API_BASE_URL}/system-logs?${params.toString()}`)
      if (!res.ok) throw new Error('Error al cargar logs del sistema')
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      console.warn('API offline o error al consultar telemetría:', e)
      return { logs: [], total: 0, page: 1, limit, totalPages: 1 }
    }
  },

  async getAllSystemLogs(limit = 1000) {
    try {
      const res = await authFetch(`${API_BASE_URL}/system-logs/all?limit=${limit}`)
      if (!res.ok) throw new Error('Error al obtener todos los logs')
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      console.warn('Error al obtener todos los logs:', e)
      return { logs: [], count: 0 }
    }
  },

  async getTelemetryStats() {
    try {
      const res = await authFetch(`${API_BASE_URL}/system-logs/stats`)
      if (!res.ok) throw new Error('Error al obtener estadísticas de telemetría')
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      console.warn('Error al obtener stats:', e)
      return {
        totalCount: 0,
        criticalCount: 0,
        errorCount: 0,
        warningCount: 0,
        infoCount: 0,
        recentErrors24h: 0,
        systemHealth: 'OPTIMO',
        appVersion: `v${import.meta.env.VITE_APP_VERSION || '1.0.0'}`,
        gitCommit: 'main-prod',
        timestamp: new Date().toISOString(),
      }
    }
  },

  async verifyTelemetryPin(pin) {
    const trimmedPin = String(pin || '').trim()
    if (!trimmedPin) return false

    try {
      const res = await fetch(`${API_BASE_URL}/system-logs/verify-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: trimmedPin }),
      })
      if (res.ok) {
        const data = await res.json()
        if (data?.accessToken) {
          try {
            sessionStorage.setItem('spa_telemetry_token', data.accessToken)
          } catch {}
        }
        return !!(data?.valid || data?.success)
      }
      return false
    } catch (e) {
      console.warn('Error al validar PIN de telemetría con el servidor:', e)
      return false
    }
  },

  async createTestLog(data = {}) {
    try {
      const res = await authFetch(`${API_BASE_URL}/system-logs/test-event`, {
        method: 'POST',
        body: JSON.stringify(data),
      })
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      console.warn('Error al crear log de prueba:', e)
      return null
    }
  },

  // ----------------------------------------------------
  // 12. ANUNCIOS & PROMOCIONES WEB
  // ----------------------------------------------------
  async getAnnouncements() {
    return fetchPublicJson('/announcements', 'anuncios')
  },

  async getAdminAnnouncements() {
    try {
      const res = await authFetch(`${API_BASE_URL}/admin/announcements`)
      if (!res.ok) return null
      return await res.json()
    } catch (e) {
      if (e.message?.includes('401')) throw e
      return null
    }
  },

  async createAnnouncement(data) {
    const res = await authFetch(`${API_BASE_URL}/admin/announcements`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
    return parseApiJsonOrThrow(res, 'Error al crear anuncio')
  },

  async toggleAnnouncement(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/announcements/${id}/toggle`, {
      method: 'PUT',
    })
    return parseApiJsonOrThrow(res, 'Error al cambiar estado de anuncio')
  },

  async deleteAnnouncement(id) {
    const res = await authFetch(`${API_BASE_URL}/admin/announcements/${id}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al eliminar anuncio')
  },

  async purgeSystemLogs({ days = 30, all = false } = {}) {
    const params = new URLSearchParams()
    if (all) params.append('all', 'true')
    else params.append('days', String(days))

    const res = await authFetch(`${API_BASE_URL}/system-logs/purge?${params.toString()}`, {
      method: 'DELETE',
    })
    return parseApiJsonOrThrow(res, 'Error al purgar logs')
  }
}

export default api

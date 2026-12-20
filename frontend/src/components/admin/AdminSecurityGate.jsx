import React, { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import { ShieldCheck, Lock, KeyRound, AlertTriangle, Crown, UserCheck, Scissors, CheckCircle2, ChevronRight, ShoppingBag } from 'lucide-react'
import { useAdmin } from '../../context/AdminContext'
import { api } from '../../services/api'
import styles from './AdminSecurityGate.module.css'

export default function AdminSecurityGate({ children }) {
  const { 
    currentUserRole, 
    setCurrentUserRole, 
    currentSpecialistId,
    setCurrentSpecialistId,
    businessConfig,
    teamMembers,
    refreshData
  } = useAdmin()

  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    try {
      const authed = sessionStorage.getItem('spa_admin_authed') === 'true' || localStorage.getItem('spa_admin_authed') === 'true'
      const token = sessionStorage.getItem('spa_admin_token') || localStorage.getItem('spa_admin_token')
      return authed && !!token
    } catch (e) {
      return false
    }
  })

  const [pin, setPin] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [selectedRolePreset, setSelectedRolePreset] = useState('OWNER') // 'OWNER' | 'ADMIN' | 'SPECIALIST'
  const [pendingSpecialistSelect, setPendingSpecialistSelect] = useState(false)
  const [pendingAuthToken, setPendingAuthToken] = useState('')

  useEffect(() => {
    const handleEjection = (e) => {
      setIsAuthenticated(false)
      setErrorMsg(e?.detail?.reason || 'Acceso denegado: Sesión expirada o manipulada.')
      setPin('')
    }
    window.addEventListener('spa_auth_ejected', handleEjection)
    return () => window.removeEventListener('spa_auth_ejected', handleEjection)
  }, [])

  const handleUnlock = async (e) => {
    if (e) e.preventDefault()
    setErrorMsg('')
    const input = pin.replace(/\D/g, '').trim()
    if (!input) {
      setErrorMsg('Ingresa tu clave de 6 dígitos.')
      return
    }
    if (input.length !== 6) {
      setErrorMsg('La clave debe contener exactamente 6 dígitos.')
      return
    }

    setIsSubmitting(true)

    try {
      const res = await api.verifyPin(input)
      if (res && res.valid && res.role && res.accessToken) {
        // Especialista con PIN personal: el servidor ya sabe quién es, entra directo a su agenda.
        if (res.role === 'SPECIALIST' && res.personal && res.teamMemberId) {
          const targetId = String(res.teamMemberId)
          setCurrentSpecialistId(targetId)
          setCurrentUserRole('SPECIALIST')
          try {
            sessionStorage.setItem('spa_admin_token', res.accessToken)
            sessionStorage.setItem('spa_admin_authed', 'true')
            sessionStorage.setItem('spa_admin_role', 'SPECIALIST')
            sessionStorage.setItem('spa_specialist_id', targetId)
            localStorage.setItem('spa_admin_token', res.accessToken)
            localStorage.setItem('spa_admin_authed', 'true')
            localStorage.setItem('spa_admin_current_role', 'SPECIALIST')
            localStorage.setItem('spa_admin_current_specialist_id', targetId)
          } catch (e) {}
          setIsAuthenticated(true)
          setIsSubmitting(false)
          if (refreshData) setTimeout(() => refreshData(), 50)
          return
        }
        if (res.role === 'SPECIALIST') {
          setPendingAuthToken(res.accessToken)
          setPendingSpecialistSelect(true)
          setIsSubmitting(false)
          return
        }

        setCurrentUserRole(res.role)
        try {
          sessionStorage.setItem('spa_admin_token', res.accessToken)
          sessionStorage.setItem('spa_admin_authed', 'true')
          sessionStorage.setItem('spa_admin_role', res.role)
          localStorage.setItem('spa_admin_token', res.accessToken)
          localStorage.setItem('spa_admin_authed', 'true')
          localStorage.setItem('spa_admin_current_role', res.role)
        } catch (e) {}
        setIsAuthenticated(true)
        setIsSubmitting(false)
        if (refreshData) setTimeout(() => refreshData(), 50)
        return
      }

      if (res?.rateLimited) {
        setErrorMsg(res.error || 'Demasiados intentos. Espera unos minutos.')
        setIsSubmitting(false)
        return
      }

      if (res?.networkError) {
        setErrorMsg('No se pudo conectar con el servidor de PostgreSQL. Verifica tu conexión e intenta nuevamente.')
        setIsSubmitting(false)
        return
      }

      setErrorMsg(res?.error || 'PIN de acceso incorrecto o no autorizado.')
      setPin('')
      setIsSubmitting(false)
    } catch (err) {
      console.warn('[SecurityGate] Error de conexión con el servidor de autenticación:', err)
      setErrorMsg('Error de conexión con el servidor. Espera unos segundos e intenta de nuevo.')
      setPin('')
      setIsSubmitting(false)
    }
  }

  const handleSelectSpecialistProfile = async (member) => {
    const targetId = String(member.id)
    if (!pendingAuthToken) {
      setErrorMsg('Sesión inválida. Ingresa nuevamente el PIN.')
      setPendingSpecialistSelect(false)
      return
    }
    setIsSubmitting(true)
    try {
      const bound = await api.bindSpecialistSession(targetId, pendingAuthToken)
      const token = bound.accessToken
      setCurrentSpecialistId(targetId)
      setCurrentUserRole('SPECIALIST')
      try {
        sessionStorage.setItem('spa_admin_token', token)
        sessionStorage.setItem('spa_admin_authed', 'true')
        sessionStorage.setItem('spa_admin_role', 'SPECIALIST')
        sessionStorage.setItem('spa_specialist_id', targetId)
        localStorage.setItem('spa_admin_token', token)
        localStorage.setItem('spa_admin_authed', 'true')
        localStorage.setItem('spa_admin_current_role', 'SPECIALIST')
        localStorage.setItem('spa_admin_current_specialist_id', targetId)
      } catch {}
      setIsAuthenticated(true)
      setPendingSpecialistSelect(false)
      if (refreshData) setTimeout(() => refreshData(), 50)
    } catch (err) {
      setErrorMsg(err.message || 'No se pudo vincular tu perfil de especialista en el servidor.')
      setPendingSpecialistSelect(false)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handlePresetSelect = (roleKey) => {
    setSelectedRolePreset(roleKey)
    setErrorMsg('')
    // No auto-rellenar el PIN para proteger la clave
  }

  if (!isAuthenticated) {
    return (
      <div className={styles.gateWrapper}>
        <motion.div 
          className={styles.gateCard}
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
        >
          {pendingSpecialistSelect ? (
            <div className={styles.specialistSelectContainer}>
              <div className={styles.specialistSelectHeader}>
                <div className={styles.shieldIconCircle}>
                  <Scissors size={28} />
                </div>
                <h2>¿Quién eres hoy?</h2>
                <p>Selecciona tu perfil de especialista para cargar tu agenda personal y ver tus honorarios.</p>
              </div>

              {teamMembers && teamMembers.length > 0 ? (
                <div className={styles.specialistGrid}>
                  {teamMembers.map(member => (
                    <button
                      key={member.id}
                      type="button"
                      className={styles.specialistCardBtn}
                      onClick={() => handleSelectSpecialistProfile(member)}
                    >
                      <div className={styles.specialistAvatar} style={{ borderColor: member.color || '#D4AF37' }}>
                        {member.name ? member.name.charAt(0).toUpperCase() : 'E'}
                      </div>
                      <div className={styles.specialistMeta}>
                        <span className={styles.specialistName}>{member.name}</span>
                        <span className={styles.specialistRole}>{member.role || 'Especialista'}</span>
                        <span className={styles.specialistCommissionBadge}>{member.commissionRate || 40}% Comisión</span>
                      </div>
                      <ChevronRight size={18} className={styles.specialistArrow} />
                    </button>
                  ))}
                </div>
              ) : (
                <div className={styles.emptyTeamWarning}>
                  <AlertTriangle size={24} className={styles.warningIcon} />
                  <h4>Equipo aún no registrado (App Virgen)</h4>
                  <p>Actualmente no hay especialistas registradas en el sistema. La Administradora o la Dueña deben darlas de alta en la sección <strong>Equipo & Nómina</strong>.</p>
                  
                  <div className={styles.emptyActionRow}>
                    <button
                      type="button"
                      className={styles.backToPinBtn}
                      onClick={() => {
                        setPendingSpecialistSelect(false)
                        setPin('')
                      }}
                    >
                      Volver a ingresar clave
                    </button>
                  </div>
                </div>
              )}

              {teamMembers && teamMembers.length > 0 && (
                <button
                  type="button"
                  className={styles.cancelSelectBtn}
                  onClick={() => {
                    setPendingSpecialistSelect(false)
                    setPin('')
                  }}
                >
                  Volver al inicio de sesión
                </button>
              )}
            </div>
          ) : (
            <>
              <div className={styles.shieldHeader}>
                <div className={styles.shieldIconCircle}>
                  <ShieldCheck size={32} />
                </div>
                <h2>Control de Acceso</h2>
                <p>Ingresa tu clave de acceso para ingresar al panel.</p>
              </div>

              {/* ROLE SELECTOR TABS */}
              <div className={styles.roleGuideContainer}>
                <div className={styles.roleTabs}>
                  <button 
                    type="button" 
                    className={`${styles.roleTab} ${selectedRolePreset === 'OWNER' ? styles.tabOwnerActive : ''}`}
                    onClick={() => handlePresetSelect('OWNER')}
                  >
                    <Crown size={14} />
                    <span>Dueña (CEO)</span>
                  </button>

                  <button 
                    type="button" 
                    className={`${styles.roleTab} ${selectedRolePreset === 'ADMIN_SERVICIOS' ? styles.tabServicesActive : ''}`}
                    onClick={() => handlePresetSelect('ADMIN_SERVICIOS')}
                  >
                    <Scissors size={14} />
                    <span>Admin Servicios</span>
                  </button>

                  <button 
                    type="button" 
                    className={`${styles.roleTab} ${selectedRolePreset === 'ADMIN_PRODUCTOS' ? styles.tabProductsActive : ''}`}
                    onClick={() => handlePresetSelect('ADMIN_PRODUCTOS')}
                  >
                    <ShoppingBag size={14} />
                    <span>Admin Productos</span>
                  </button>

                  <button 
                    type="button" 
                    className={`${styles.roleTab} ${selectedRolePreset === 'SPECIALIST' ? styles.tabSpecialistActive : ''}`}
                    onClick={() => handlePresetSelect('SPECIALIST')}
                  >
                    <UserCheck size={14} />
                    <span>Especialista</span>
                  </button>
                </div>

                <div className={styles.roleDescriptionBox}>
                  {selectedRolePreset === 'OWNER' && (
                    <>
                      <strong>👑 Catheryne Ríos (Propietaria)</strong>
                      <p>Control total e irrestricto de agenda, caja, productos, anuncios y configuración general.</p>
                    </>
                  )}
                  {selectedRolePreset === 'ADMIN_SERVICIOS' && (
                    <>
                      <strong>✂️ Administrador de Servicios (Operaciones)</strong>
                      <p>Gestión de citas, agenda, caja diaria, especialistas, clientas y recordatorios.</p>
                    </>
                  )}
                  {selectedRolePreset === 'ADMIN_PRODUCTOS' && (
                    <>
                      <strong>🛍️ Administrador de Productos (Tienda & Marketing)</strong>
                      <p>Control de inventario, catálogo, stock, marcas, precios y gestión de anuncios en la web.</p>
                    </>
                  )}
                  {selectedRolePreset === 'SPECIALIST' && (
                    <>
                      <strong>👩‍⚕️ Especialistas de la Estética</strong>
                      <p>Acceso a tu propia agenda personal y cálculo de tus honorarios correspondientes.</p>
                    </>
                  )}
                </div>
              </div>

              <form onSubmit={handleUnlock} className={styles.pinForm}>
                <div className={styles.inputWrapper}>
                  <Lock size={18} className={styles.lockIcon} />
                  <input
                    type="password"
                    maxLength={6}
                    placeholder="Ingresa tu clave de 6 dígitos..."
                    value={pin}
                    onChange={e => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    autoFocus
                    required
                  />
                </div>

                {errorMsg && (
                  <div className={styles.errorBanner}>
                    <AlertTriangle size={14} />
                    <span>{errorMsg}</span>
                  </div>
                )}

                <button 
                  type="submit" 
                  className={styles.unlockBtn} 
                  disabled={isSubmitting || pin.length !== 6}
                >
                  {isSubmitting ? (
                    <div className={styles.gateSpinner} />
                  ) : (
                    <KeyRound size={16} />
                  )}
                  <span>{isSubmitting ? 'Verificando clave...' : 'Desbloquear Panel'}</span>
                </button>
              </form>
            </>
          )}
        </motion.div>
      </div>
    )
  }

  return children
}

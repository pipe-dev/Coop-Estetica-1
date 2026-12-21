import React, { useState } from 'react'
import { motion } from 'framer-motion'
import { 
  Wallet, 
  ArrowUpRight, 
  ArrowDownRight, 
  TrendingUp, 
  TrendingDown, 
  DollarSign, 
  Calendar, 
  Lock, 
  Unlock, 
  ShieldAlert, 
  CheckCircle2, 
  AlertTriangle, 
  UserCheck, 
  Download, 
  Plus, 
  History, 
  Scale, 
  FileCheck2,
  FileSpreadsheet,
  BookOpen,
  Layers
} from 'lucide-react'
import { useAdmin } from '../../context/AdminContext'
import { api } from '../../services/api'
import { formatCOP, formatCOPInput, parseCOPInput, getLocalDateString, toBogotaDateString } from '../../utils/currencyUtils'
import { exportCajaTransactions } from '../../utils/exportUtils'
import ExecutiveAnalyticsModal from '../../components/admin/ExecutiveAnalyticsModal'
import PlanillaDiariaView from '../../components/admin/caja/PlanillaDiariaView'
import LibroMensualView from '../../components/admin/caja/LibroMensualView'
import FlujoCategoriasView from '../../components/admin/caja/FlujoCategoriasView'
import styles from './AdminCaja.module.css'
import { backdropClose } from '../../utils/backdropClose'
import { notify, promptDialog } from '../../utils/dialogs'

// Cómo se resuelve una diferencia del arqueo. Los valores y para qué caso sirve cada uno son los del servidor
// (cash.service.ts RESOLUTIONS): una opción de faltante no se puede usar con un sobrante y al revés.
const RESOLUTION_OPTIONS = [
  { value: 'Reposición Responsable', only: 'faltante', label: 'La responsable repuso el faltante en efectivo (ya está en la caja)' },
  { value: 'Descuento de Nómina', only: 'faltante', worker: true, label: 'Se descuenta de la próxima nómina de la responsable' },
  { value: 'Asumido por la Estética (Pérdida)', only: 'faltante', label: 'La estética asume la pérdida' },
  { value: 'Gasto Menor No Anotado', only: 'faltante', label: 'Fue un gasto pequeño que no se anotó' },
  { value: 'Ajuste de Sobrante', only: 'sobrante', label: 'El sobrante queda a favor de la caja' },
  { value: 'Pago Olvidado', only: 'sobrante', label: 'Es el pago de una cita que se cobrará en la Agenda (no se anota aquí)' },
  { value: 'Error de Facturación / Digitador', label: 'Error al digitar o vuelto mal entregado' },
]
// Opciones válidas para una diferencia (negativa = faltante). "Descontar de nómina" solo si la responsable es del equipo.
const resolutionOptionsFor = (difference, responsibleIsWorker) => {
  const kind = difference < 0 ? 'faltante' : 'sobrante'
  return RESOLUTION_OPTIONS.filter(o => (!o.only || o.only === kind) && (!o.worker || responsibleIsWorker))
}
const resolutionLabel = (value) => RESOLUTION_OPTIONS.find(o => o.value === value)?.label || value

export default function AdminCaja() {
  const [selectedAnalyticsCard, setSelectedAnalyticsCard] = useState(null)
  const [activeFinancialTab, setActiveFinancialTab] = useState('turno') // 'turno' | 'planilla' | 'mensual' | 'categorias'
  const {
    currentUserRole,
    transactions,
    cashSummary,
    teamMembers,
    cashSessions,
    activeCashSession,
    openCashSession,
    closeCashSession,
    reconcileCashSession,
    addTransaction,
    refreshData
  } = useAdmin()

  // Transaction form states
  const [type, setType] = useState('Ingreso')
  const [amount, setAmount] = useState('')
  const [category, setCategory] = useState('Servicios')
  const [paymentMethod, setPaymentMethod] = useState('Efectivo')
  const [description, setDescription] = useState('')
  const [advanceSpecialistId, setAdvanceSpecialistId] = useState('')
  const [isSavingTx, setIsSavingTx] = useState(false)

  // Open session modal states
  const [showOpenModal, setShowOpenModal] = useState(false)
  const [openResponsibleId, setOpenResponsibleId] = useState(teamMembers[0]?.id || '')
  const [openBase, setOpenBase] = useState('100.000')
  const [openNotes, setOpenNotes] = useState('Apertura de Turno')

  // Close session modal states (Arqueo Ciego)
  const [showCloseModal, setShowCloseModal] = useState(false)
  const [closeStep, setCloseStep] = useState('blind_count') // 'blind_count' | 'audit_reveal'
  const [actualCashInput, setActualCashInput] = useState('')
  const [closeNotes, setCloseNotes] = useState('')
  const [closeResolutionType, setCloseResolutionType] = useState('')
  const [closeResolutionReason, setCloseResolutionReason] = useState('')
  const [closeAuthorizedBy, setCloseAuthorizedBy] = useState('')
  const [isClosing, setIsClosing] = useState(false)

  // Reconciliation modal states
  const [reconcilingSession, setReconcilingSession] = useState(null)
  const [resolutionType, setResolutionType] = useState('')
  const [resolutionReason, setResolutionReason] = useState('')
  const [resolvedBy, setResolvedBy] = useState('')
  const isWorker = (id) => teamMembers.some(m => m.id === id)
  const openReconcile = (session) => {
    setResolutionType('') // se elige a conciencia, nunca viene marcada
    setResolutionReason('')
    setResolvedBy('')
    setReconcilingSession(session)
  }

  // Date helpers en hora local (Colombia)
  const now = new Date()
  const todayStr = getLocalDateString(now)

  const weekStart = new Date(now)
  const daysFromMonday = (now.getDay() + 6) % 7
  weekStart.setDate(now.getDate() - daysFromMonday)
  const weekStartStr = getLocalDateString(weekStart)

  const monthStartStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`

  // Period filter helper normalizando fechas ISO vs YYYY-MM-DD
  const normalizeTxDate = (t) => toBogotaDateString(t?.date) || todayStr
  const validLedgerTx = transactions.filter(t => t.category !== 'Ajuste de Caja')
  const filterByPeriod = (list, startStr) => list.filter(t => normalizeTxDate(t) >= startStr)

  // TODAY (prefer server-side cashSummary so take:300 never truncates)
  const todayTx = validLedgerTx.filter(t => normalizeTxDate(t) === todayStr)
  const todayInflows = cashSummary?.today?.income ?? todayTx.filter(t => t.type === 'Ingreso').reduce((a, t) => a + (Number(t.amount) || 0), 0)
  const todayOutflows = cashSummary?.today?.expenses ?? todayTx.filter(t => t.type === 'Egreso').reduce((a, t) => a + (Number(t.amount) || 0), 0)
  const todayNet = cashSummary?.today?.net ?? (todayInflows - todayOutflows)

  // THIS WEEK
  const weekTx = filterByPeriod(validLedgerTx, weekStartStr)
  const weekInflows = cashSummary?.week?.income ?? weekTx.filter(t => t.type === 'Ingreso').reduce((a, t) => a + (Number(t.amount) || 0), 0)
  const weekOutflows = cashSummary?.week?.expenses ?? weekTx.filter(t => t.type === 'Egreso').reduce((a, t) => a + (Number(t.amount) || 0), 0)
  const weekNet = cashSummary?.week?.net ?? (weekInflows - weekOutflows)

  // THIS MONTH
  const monthTx = filterByPeriod(validLedgerTx, monthStartStr)
  const monthInflows = cashSummary?.month?.income ?? monthTx.filter(t => t.type === 'Ingreso').reduce((a, t) => a + (Number(t.amount) || 0), 0)
  const monthOutflows = cashSummary?.month?.expenses ?? monthTx.filter(t => t.type === 'Egreso').reduce((a, t) => a + (Number(t.amount) || 0), 0)
  const monthNet = cashSummary?.month?.net ?? (monthInflows - monthOutflows)

  // ALL TIME totals
  const totalInflows = cashSummary?.allTime?.income ?? validLedgerTx.filter(t => t.type === 'Ingreso').reduce((acc, t) => acc + (Number(t.amount) || 0), 0)
  const totalOutflows = cashSummary?.allTime?.expenses ?? validLedgerTx.filter(t => t.type === 'Egreso').reduce((acc, t) => acc + (Number(t.amount) || 0), 0)
  const netBalance = cashSummary?.allTime?.net ?? (totalInflows - totalOutflows)

  // Payment method breakdowns (case-insensitive to catch Transferencia Nequi/Bancolombia & Tarjeta Débito/Crédito)
  const isCashPayment = (m) => !m || String(m).toLowerCase().includes('efectivo')
  const isCardPayment = (m) => {
    const lower = String(m || '').toLowerCase()
    return lower.includes('tarjeta') || lower.includes('datáfono') || lower.includes('datafono')
  }

  const cashTotal = cashSummary?.today?.methodTotals?.efectivo ?? validLedgerTx.filter(t => t.type === 'Ingreso' && isCashPayment(t.paymentMethod)).reduce((a, b) => a + (Number(b.amount) || 0), 0)
  const nequiTotal = cashSummary?.today?.methodTotals?.transferencia ?? validLedgerTx.filter(t => t.type === 'Ingreso' && !isCashPayment(t.paymentMethod) && !isCardPayment(t.paymentMethod)).reduce((a, b) => a + (Number(b.amount) || 0), 0)
  const cardTotal = cashSummary?.today?.methodTotals?.tarjeta ?? validLedgerTx.filter(t => t.type === 'Ingreso' && isCardPayment(t.paymentMethod)).reduce((a, b) => a + (Number(b.amount) || 0), 0)

  // Cash calculation strictly scoped to active session transactions
  const activeSessionTx = activeCashSession
    ? (transactions.some(t => t.sessionId === activeCashSession.id)
        ? transactions.filter(t => t.sessionId === activeCashSession.id)
        : (activeCashSession.transactions || []))
    : []

  const activeCashInflows = activeSessionTx
    .filter(t => t.type === 'Ingreso' && isCashPayment(t.paymentMethod))
    .reduce((acc, t) => acc + (Number(t.amount) || 0), 0)

  const activeCashOutflows = activeSessionTx
    .filter(t => t.type === 'Egreso' && isCashPayment(t.paymentMethod))
    .reduce((acc, t) => acc + (Number(t.amount) || 0), 0)

  const expectedCashInBox = (activeCashSession?.initialBase || 0) + activeCashInflows - activeCashOutflows
  const realCashVal = parseCOPInput(actualCashInput)
  const currentDiscrepancy = realCashVal - expectedCashInBox

  const handleAddTransaction = async (e) => {
    e.preventDefault()
    const parsedAmount = parseCOPInput(amount)
    if (!parsedAmount || !description || isSavingTx) return
    const isWorkerPayment = type === 'Egreso' && category === 'Pago a Trabajadora'
    if (isWorkerPayment && !advanceSpecialistId) {
      notify('Elige a qué especialista se le entrega el dinero: se registra como anticipo y se descuenta de su próxima nómina.')
      return
    }

    setIsSavingTx(true)
    try {
      await addTransaction({
        type,
        amount: parsedAmount,
        description,
        category,
        paymentMethod,
        date: getLocalDateString(),
        ...(isWorkerPayment ? { specialistId: advanceSpecialistId } : {})
      })

      setAmount('')
      setDescription('')
      setAdvanceSpecialistId('')
    } catch (err) {
      notify(err?.message || 'Error al guardar el movimiento en Caja.')
    } finally {
      setIsSavingTx(false)
    }
  }

  const handleOpenSubmit = async (e) => {
    e.preventDefault()
    const responsibleObj = teamMembers.find(m => m.id === openResponsibleId)
    try {
      await openCashSession({
        responsibleId: openResponsibleId,
        responsibleName: responsibleObj?.name || 'Responsable',
        initialBase: parseCOPInput(openBase),
        notes: openNotes
      })
      setShowOpenModal(false)
    } catch (err) {
      notify(err?.message || 'No se pudo abrir la sesión de caja.')
    }
  }

  const handleOpenCloseModal = () => {
    setCloseStep('blind_count')
    setActualCashInput('')
    setCloseNotes('')
    setCloseResolutionReason('')
    setCloseResolutionType('')
    setCloseAuthorizedBy('')
    setShowCloseModal(true)
  }

  const handleVerifyBlindCount = (e) => {
    e.preventDefault()
    const parsed = parseCOPInput(actualCashInput)
    if (parsed === undefined || isNaN(parsed) || parsed < 0) {
      notify('Por favor ingresa el valor de efectivo físico contado en caja.')
      return
    }
    // Cómo se resuelve una diferencia es una decisión contable: no viene elegida, la persona la escoge.
    setCloseResolutionType('')
    setCloseStep('audit_reveal')
  }

  const handleFinalizeAuditedClose = async (e) => {
    e.preventDefault()
    if (isClosing) return
    const parsedActual = parseCOPInput(actualCashInput) || 0

    // 1. Cerrar. Si esto falla, el turno sigue abierto y se puede reintentar.
    setIsClosing(true)
    let closedSession
    try {
      closedSession = await closeCashSession({
        actualCash: parsedActual,
        notes: closeNotes
      })
    } catch (err) {
      notify(err?.message || 'No se pudo cerrar el turno de caja. Revisa tu conexión e intenta de nuevo.')
      setIsClosing(false)
      return
    }

    // 2. La caja YA quedó cerrada: desde aquí nunca se vuelve a intentar cerrar.
    const finish = () => {
      setShowCloseModal(false)
      setCloseStep('blind_count')
      setActualCashInput('')
      setCloseNotes('')
      setCloseResolutionReason('')
      setCloseAuthorizedBy('')
      setIsClosing(false)
    }
    // El esperado y la diferencia oficiales vienen del servidor (cierre de caja).
    const serverDiff = Number(closedSession?.difference || 0)
    // La diferencia que la persona veía en pantalla al contar. Si no coincide con la del servidor es porque
    // alguien registró un movimiento mientras tanto: entonces no se resuelve a ciegas.
    const shownDiff = parsedActual - expectedCashInBox
    const sessionId = closedSession?.id || activeCashSession?.id
    const diffText = `${serverDiff < 0 ? 'faltante de -' : 'sobrante de +'}$${Math.abs(serverDiff).toLocaleString()} COP`
    const authorized = closeAuthorizedBy.trim() ? ` (autorizó: ${closeAuthorizedBy.trim()})` : ''
    const reasonText = (closeResolutionReason.trim() || (serverDiff < 0 ? 'Faltante de turno' : 'Sobrante de turno')) + authorized
    const changedMeanwhile = serverDiff !== shownDiff ? ' (distinto de lo que se veía en pantalla: se registró un movimiento mientras contabas)' : ''

    if (serverDiff === 0) {
      notify('🎉 ¡Caja Cerrada con éxito! Cuadre perfecto sin diferencias.')
      finish()
      return
    }

    if (currentUserRole === 'OWNER') {
      // La dueña resuelve en el mismo paso, solo si el servidor confirma la misma diferencia que ella vio y la
      // solución elegida sirve para esa diferencia. Si no, la caja queda cerrada y pendiente de reconciliar.
      const valid = !changedMeanwhile && resolutionOptionsFor(serverDiff, isWorker(closedSession?.responsibleId || activeCashSession?.responsibleId)).some(o => o.value === closeResolutionType)
      if (!valid) {
        notify(`La caja quedó cerrada con ${diffText}${changedMeanwhile}. Resuélvela con "Reconciliar Caja" en la tabla de turnos.`)
        finish()
        return
      }
      try {
        await reconcileCashSession({
          sessionId,
          resolutionType: closeResolutionType,
          amount: Math.abs(serverDiff),
          reason: reasonText,
        })
        notify('¡Cierre y Auditoría finalizados! Se ha registrado el descuadre de forma inmutable en el Historial.')
      } catch (err) {
        notify(`La caja quedó cerrada con ${diffText}, pero la diferencia no se pudo resolver: ${err?.message || 'error de conexión'}. Resuélvela con "Reconciliar Caja" en la tabla de turnos.`)
      }
      finish()
      return
    }

    // Otra persona cerró: su explicación queda guardada para que la dueña la vea al reconciliar.
    if (!closeResolutionType || !closeResolutionReason.trim()) {
      // No vio ninguna diferencia en pantalla (apareció al cerrar), así que no hay explicación que guardar.
      notify(`La caja quedó cerrada con ${diffText}${changedMeanwhile}. Queda "Pendiente Reconciliar" para que la revise la Propietaria.`)
      finish()
      return
    }
    try {
      await api.explainCashDifference(sessionId, `${resolutionLabel(closeResolutionType)}: ${reasonText}`)
      await refreshData()
      notify(`Caja cerrada con ${diffText}. Tu explicación quedó guardada y la diferencia queda "Pendiente Reconciliar" para que la revise la Propietaria.`)
    } catch (err) {
      notify(`Caja cerrada con ${diffText}. No se pudo guardar tu explicación (${err?.message || 'error de conexión'}): avísale a la Propietaria.`)
    }
    finish()
  }

  const handleVoidTx = async (t) => {
    const reason = await promptDialog(`Vas a anular: ${t.description} ($${Number(t.amount || 0).toLocaleString()}).
El movimiento no se borra: se registra el contrario. ¿Por qué?`)
    if (!reason || !reason.trim()) return
    try {
      await api.voidCashTransaction(t.id, reason.trim())
      await refreshData()
    } catch (err) {
      notify(err?.message || 'No se pudo anular el movimiento.')
    }
  }

  const handleReconcileSubmit = async (e) => {
    e.preventDefault()
    if (!reconcilingSession) return

    try {
      const authorized = resolvedBy.trim() ? ` (autorizó: ${resolvedBy.trim()})` : ''
      await reconcileCashSession({
        sessionId: reconcilingSession.id,
        resolutionType,
        amount: Math.abs(reconcilingSession.difference || 0),
        reason: (resolutionReason.trim() || `Saneamiento de descuadre de $${Math.abs(reconcilingSession.difference || 0).toLocaleString()} COP`) + authorized,
      })

      setReconcilingSession(null)
      setResolutionReason('')
    } catch (err) {
      notify(err?.message || 'Solo la Propietaria (OWNER) puede reconciliar descuadres de caja.')
    }
  }

  return (
    <div className={styles.cajaContainer}>
      
      {/* NAVEGACIÓN POR PESTAÑAS DE LA SUITE FINANCIERA */}
      <div className={styles.tabsNavRow}>
        <button
          type="button"
          className={`${styles.tabBtn} ${activeFinancialTab === 'turno' ? styles.tabActive : ''}`}
          onClick={() => setActiveFinancialTab('turno')}
        >
          <Wallet size={16} />
          <span>Arqueo y Turno Actual</span>
        </button>

        <button
          type="button"
          className={`${styles.tabBtn} ${activeFinancialTab === 'planilla' ? styles.tabActive : ''}`}
          onClick={() => setActiveFinancialTab('planilla')}
        >
          <FileSpreadsheet size={16} />
          <span>Planilla Diaria de Liquidación</span>
        </button>

        <button
          type="button"
          className={`${styles.tabBtn} ${activeFinancialTab === 'mensual' ? styles.tabActive : ''}`}
          onClick={() => setActiveFinancialTab('mensual')}
        >
          <BookOpen size={16} />
          <span>Libro Mensual de Tesorería</span>
        </button>

        <button
          type="button"
          className={`${styles.tabBtn} ${activeFinancialTab === 'categorias' ? styles.tabActive : ''}`}
          onClick={() => setActiveFinancialTab('categorias')}
        >
          <Layers size={16} />
          <span>Flujo por Categorías</span>
        </button>
      </div>

      {activeFinancialTab === 'planilla' && <PlanillaDiariaView />}
      {activeFinancialTab === 'mensual' && <LibroMensualView />}
      {activeFinancialTab === 'categorias' && <FlujoCategoriasView />}

      {activeFinancialTab === 'turno' && (
        <>
          {/* CASH BOX SESSION CONTROL BANNER */}
          <div className={`${styles.sessionBanner} ${activeCashSession ? styles.bannerOpen : styles.bannerClosed}`}>
        <div className={styles.bannerLeft}>
          <div className={styles.bannerIconBox}>
            {activeCashSession ? <UserCheck size={22} /> : <ShieldAlert size={22} />}
          </div>
          <div>
            {activeCashSession ? (
              <>
                <h3 className={styles.bannerTitle}>Caja Abierta — Responsable: <span className={styles.goldHighlight}>{activeCashSession.responsibleName}</span></h3>
                <p className={styles.bannerMeta}>Base Inicial: ${activeCashSession.initialBase.toLocaleString()} COP | Abierta en: {activeCashSession.openedAt}</p>
              </>
            ) : (
              <>
                <h3 className={styles.bannerTitle}>Caja Cerrada — Requiere Apertura</h3>
                <p className={styles.bannerMeta}>Asigna un responsable de turno para iniciar operaciones y evitar pérdidas de dinero.</p>
              </>
            )}
          </div>
        </div>

        <div className={styles.bannerActions}>
          <button
            type="button"
            className={styles.exportExcelBtn}
            onClick={() => exportCajaTransactions(transactions, 'General')}
            title="Descargar reporte contable completo en Excel / CSV"
          >
            <Download size={15} />
            <span>Exportar Caja (Excel)</span>
          </button>

          {activeCashSession ? (
            <button className={styles.closeCashBtn} onClick={handleOpenCloseModal}>
              <Lock size={16} />
              <span>Arqueo Ciego & Cierre</span>
            </button>
          ) : (
            <button className={styles.openCashBtn} onClick={() => setShowOpenModal(true)}>
              <Unlock size={16} />
              <span>Abrir Nuevo Turno de Caja</span>
            </button>
          )}
        </div>
      </div>

      {/* FINANCIAL SUMMARY CARDS — HOY, SEMANA, MES + BALANCE */}
      <div className={styles.summaryGrid}>

        {/* HOY */}
        <div className={`${styles.summaryCard} ${styles.clickableCard}`} onClick={() => setSelectedAnalyticsCard('ingresos_hoy')}>
          <div className={styles.cardHeader}>
            <span>Ingresos Hoy</span>
            <div className={`${styles.badge} ${styles.greenBadge}`}>
              <ArrowUpRight size={18} />
            </div>
          </div>
          <div className={styles.cardValue}>${todayInflows.toLocaleString()} <span className={styles.currency}>COP</span></div>
          <span className={styles.subtext}>Egresos: ${todayOutflows.toLocaleString()}</span>
          <div className={styles.profitRow}>
            <span className={styles.profitLabel}>Ganancia Neta Hoy</span>
            <span className={`${styles.profitValue} ${todayNet >= 0 ? styles.positiveProfit : styles.negativeProfit}`}>
              ${todayNet.toLocaleString()}
            </span>
          </div>
        </div>

        {/* SEMANA */}
        <div className={`${styles.summaryCard} ${styles.clickableCard}`} onClick={() => setSelectedAnalyticsCard('ingresos_semana')}>
          <div className={styles.cardHeader}>
            <span>Ingresos Semana</span>
            <div className={`${styles.badge} ${styles.blueBadge}`}>
              <ArrowUpRight size={18} />
            </div>
          </div>
          <div className={styles.cardValue}>${weekInflows.toLocaleString()} <span className={styles.currency}>COP</span></div>
          <span className={styles.subtext}>Egresos: ${weekOutflows.toLocaleString()}</span>
          <div className={styles.profitRow}>
            <span className={styles.profitLabel}>Ganancia Neta Semana</span>
            <span className={`${styles.profitValue} ${weekNet >= 0 ? styles.positiveProfit : styles.negativeProfit}`}>
              ${weekNet.toLocaleString()}
            </span>
          </div>
        </div>

        {/* MES */}
        <div className={`${styles.summaryCard} ${styles.clickableCard}`} onClick={() => setSelectedAnalyticsCard('ingresos_mes')}>
          <div className={styles.cardHeader}>
            <span>Ingresos del Mes</span>
            <div className={`${styles.badge} ${styles.purpleBadge}`}>
              <ArrowUpRight size={18} />
            </div>
          </div>
          <div className={styles.cardValue}>${monthInflows.toLocaleString()} <span className={styles.currency}>COP</span></div>
          <span className={styles.subtext}>Egresos: ${monthOutflows.toLocaleString()}</span>
          <div className={styles.profitRow}>
            <span className={styles.profitLabel}>Ganancia Neta Mes</span>
            <span className={`${styles.profitValue} ${monthNet >= 0 ? styles.positiveProfit : styles.negativeProfit}`}>
              ${monthNet.toLocaleString()}
            </span>
          </div>
        </div>

        {/* BALANCE TOTAL */}
        <div className={`${styles.summaryCard} ${styles.clickableCard}`} onClick={() => setSelectedAnalyticsCard('balance')}>
          <div className={styles.cardHeader}>
            <span>Balance Neto en Caja</span>
            <div className={`${styles.badge} ${styles.goldBadge}`}>
              <Wallet size={18} />
            </div>
          </div>
          <div className={styles.cardValue}>${netBalance.toLocaleString()} <span className={styles.currency}>COP</span></div>
          <div className={styles.methodBreakdown}>
            <span>💵 Efectivo: ${cashTotal.toLocaleString()}</span>
            <span>📱 Nequi: ${nequiTotal.toLocaleString()}</span>
            <span>💳 Tarjeta: ${cardTotal.toLocaleString()}</span>
          </div>
        </div>
      </div>

      {/* EXPANDED ANALYTICS MODAL */}
      <ExecutiveAnalyticsModal
        cardType={selectedAnalyticsCard}
        onClose={() => setSelectedAnalyticsCard(null)}
        transactions={transactions}
      />

      {/* NEW TRANSACTION FORM & HISTORY GRID */}
      <div className={styles.contentGrid}>
        
        {/* LEFT: REGISTER TRANSACTION FORM */}
        <div className={styles.formCard}>
          <h3>Registrar Movimiento de Caja</h3>
          
          <form onSubmit={handleAddTransaction} className={styles.txForm}>
            <div className={styles.typeSelector}>
              <button
                type="button"
                className={`${styles.typeBtn} ${type === 'Ingreso' ? styles.typeIngresoActive : ''}`}
                onClick={() => { setType('Ingreso'); setCategory('Servicios'); }}
              >
                + Ingreso
              </button>
              <button
                type="button"
                className={`${styles.typeBtn} ${type === 'Egreso' ? styles.typeEgresoActive : ''}`}
                onClick={() => { setType('Egreso'); setCategory('Insumos'); }}
              >
                - Egreso / Gasto
              </button>
            </div>

            <div className={styles.formGroup}>
              <label>Monto ($ COP)</label>
              <input
                type="text"
                placeholder="Ej. 120.000"
                value={amount}
                onChange={e => setAmount(formatCOPInput(e.target.value))}
                required
              />
            </div>

            <div className={styles.formGroup}>
              <label>Categoría</label>
              <select value={category} onChange={e => setCategory(e.target.value)}>
                {type === 'Ingreso' ? (
                  <>
                    <option value="Servicios">Servicios de Estética</option>
                    <option value="Venta de Productos">Venta de Productos</option>
                    <option value="Gift Cards">Gift Cards / Bonos</option>
                    <option value="Otros Ingresos">Otros Ingresos</option>
                  </>
                ) : (
                  <>
                    <option value="Insumos">Insumos & Materiales</option>
                    <option value="Pago a Trabajadora">Pago / Comisión a Trabajadora</option>
                    <option value="Servicios Públicos">Servicios Públicos / Arriendo</option>
                    <option value="Otros Gastos">Otros Gastos Operativos</option>
                  </>
                )}
              </select>
            </div>

            {type === 'Egreso' && category === 'Pago a Trabajadora' && (
              <div className={styles.formGroup}>
                <label>Especialista que recibe (anticipo)</label>
                <select value={advanceSpecialistId} onChange={e => setAdvanceSpecialistId(e.target.value)} required>
                  <option value="">Elige…</option>
                  {teamMembers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </div>
            )}

            <div className={styles.formGroup}>
              <label>Método de Pago</label>
              <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
                <option value="Efectivo">💵 Efectivo</option>
                <option value="Nequi">📱 Nequi / Daviplata</option>
                <option value="Tarjeta / Datáfono">💳 Tarjeta / Datáfono</option>
                <option value="Transferencia">🏦 Transferencia Bancaria</option>
              </select>
            </div>

            <div className={styles.formGroup}>
              <label>Descripción / Detalle</label>
              <input
                type="text"
                placeholder="Ej. Compra de esmaltes semipermanentes"
                value={description}
                onChange={e => setDescription(e.target.value)}
                required
              />
            </div>

            <button type="submit" className={styles.submitBtn}>
              <Plus size={16} />
              <span>Guardar Transacción</span>
            </button>
          </form>
        </div>

        {/* RIGHT: TRANSACTIONS TABLE */}
        <div className={styles.tableCard}>
          <div className={styles.tableHeader}>
            <h4>Historial de Movimientos</h4>
          </div>

          <div className={styles.tableWrapper}>
            <table className={styles.txTable}>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Tipo</th>
                  <th>Método</th>
                  <th>Descripción</th>
                  <th>Monto</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {transactions.map(t => (
                  <tr key={t.id}>
                    <td>{toBogotaDateString(t.date)}</td>
                    <td>
                      <span className={`${styles.typePill} ${t.type === 'Ingreso' ? styles.pillIngreso : styles.pillEgreso}`}>
                        {t.type}
                      </span>
                    </td>
                    <td><span className={styles.methodTag}>{t.paymentMethod || 'Efectivo'}</span></td>
                    <td>{t.description}</td>
                    <td className={t.type === 'Ingreso' ? styles.inflowAmount : styles.outflowAmount}>
                      {t.type === 'Ingreso' ? '+' : '-'}${Number(t.amount || 0).toLocaleString()}
                    </td>
                    <td>
                      {t.reversalOfId ? (<small>Anulación</small>) : t.reversedBy ? (<small>Anulado</small>) : (currentUserRole === 'OWNER' && !t.appointmentId && !/Nómina|Ajuste/.test(t.category || '')) ? (
                        <button type="button" onClick={() => handleVoidTx(t)} style={{ background: 'transparent', color: '#ff8a7a', border: '1px solid #ff8a7a', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontSize: '0.75rem' }}>Anular</button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

      </div>

      {/* CASH SESSIONS AUDIT HISTORY TABLE */}
      <div className={styles.auditCard}>
        <div className={styles.auditHeader}>
          <div className={styles.auditTitleGroup}>
            <History size={18} className={styles.goldIcon} />
            <h4>Historial Auditado de Turnos & Asistente Anti-Descuadre</h4>
          </div>
          <span className={styles.auditBadge}>Control de Pérdidas & Reconciliación</span>
        </div>

        <div className={styles.tableWrapper}>
          <table className={styles.txTable}>
            <thead>
              <tr>
                <th>Responsable</th>
                <th>Apertura</th>
                <th>Cierre</th>
                <th>Base Inicial</th>
                <th>Efectivo Esperado</th>
                <th>Efectivo Contado</th>
                <th>Diferencia / Descuadre</th>
                <th>Estado Auditoría</th>
                <th>Acción / Reconciliación</th>
              </tr>
            </thead>
            <tbody>
              {cashSessions.map(session => {
                const countedCash = session.actualCash !== undefined && session.actualCash !== null
                  ? session.actualCash
                  : session.realCash
                return (
                <tr key={session.id}>
                  <td><strong>{session.responsibleName}</strong></td>
                  <td>{toBogotaDateString(session.openedAt) || session.openedAt}</td>
                  <td>{session.closedAt ? (toBogotaDateString(session.closedAt) || session.closedAt) : '— En Curso'}</td>
                  <td>${Number(session.initialBase || 0).toLocaleString()} COP</td>
                  <td>{session.expectedCash !== undefined && session.expectedCash !== null ? `$${Number(session.expectedCash).toLocaleString()} COP` : '—'}</td>
                  <td>{countedCash !== undefined && countedCash !== null ? `$${Number(countedCash).toLocaleString()} COP` : '—'}</td>
                  <td>
                    {session.difference !== undefined && session.difference !== null ? (
                      <span className={session.difference === 0 ? styles.diffPerfect : session.difference < 0 ? styles.diffNegative : styles.diffPositive}>
                        {session.difference === 0 ? '✓ $0 (Cuadrada)' : session.difference < 0 ? `⚠️ -${Math.abs(session.difference).toLocaleString()} COP` : `+${Number(session.difference).toLocaleString()} COP`}
                      </span>
                    ) : '—'}
                  </td>
                  <td>
                    <span className={session.status === 'Abierta' ? styles.statusOpenTag : session.isReconciled ? styles.statusReconciledTag : styles.statusPendingTag}>
                      {session.status === 'Abierta' ? 'En Curso' : session.reconciliationStatus || (session.difference === 0 ? 'Cuadrada Perfecta' : 'Pendiente Reconciliar')}
                    </span>
                  </td>
                  <td>
                    {session.status === 'Cerrada' && session.difference !== 0 && !session.isReconciled ? (
                      currentUserRole === 'OWNER' ? (
                        <button className={styles.reconcileActionBtn} onClick={() => openReconcile(session)}>
                          <Scale size={14} />
                          <span>Reconciliar Caja</span>
                        </button>
                      ) : (
                        <span className={styles.noActionTag} title="Solo la Propietaria puede reconciliar descuadres">Solo Propietaria</span>
                      )
                    ) : session.isReconciled && session.resolutionType ? (
                      <span className={styles.resolvedInfoTag} title={session.resolutionReason}>
                        <FileCheck2 size={12} />
                        <span>{session.resolutionType}</span>
                      </span>
                    ) : (
                      <span className={styles.noActionTag}>—</span>
                    )}
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}

      {/* OPEN CASH MODAL */}
      {showOpenModal && (
        <div className={styles.modalOverlay} {...backdropClose(() => setShowOpenModal(false))}>
          <div className={styles.modalCard} onClick={e => e.stopPropagation()}>
            <h3>Abrir Turno de Caja</h3>
            
            <form onSubmit={handleOpenSubmit} className={styles.modalForm}>
              <div className={styles.formGroup}>
                <label>Selecciona la Persona Responsable</label>
                <select value={openResponsibleId} onChange={e => setOpenResponsibleId(e.target.value)}>
                  {teamMembers.map(m => (
                    <option key={m.id} value={m.id}>{m.name} ({m.role})</option>
                  ))}
                </select>
              </div>

              <div className={styles.formGroup}>
                <label>Base Inicial en Efectivo ($ COP)</label>
                <input
                  type="text"
                  placeholder="Ej. 100.000"
                  value={openBase}
                  onChange={e => setOpenBase(formatCOPInput(e.target.value))}
                  required
                />
              </div>

              <div className={styles.formGroup}>
                <label>Observaciones de Apertura</label>
                <input
                  type="text"
                  placeholder="Ej. Billetes de baja denominación entregados"
                  value={openNotes}
                  onChange={e => setOpenNotes(e.target.value)}
                />
              </div>

              <div className={styles.modalBtnGroup}>
                <button type="button" className={styles.cancelBtn} onClick={() => setShowOpenModal(false)}>
                  Cancelar
                </button>
                <button type="submit" className={styles.submitBtn}>
                  Confirmar Apertura
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CLOSE CASH MODAL (ARQUEO CIEGO & AUDITORÍA) */}
      {showCloseModal && activeCashSession && (
        <div className={styles.modalOverlay} {...backdropClose(() => setShowCloseModal(false))}>
          <div className={styles.modalCard} onClick={e => e.stopPropagation()}>
            
            {/* STEP 1: CONTEO CIEGO (SIN PISTAS DE SALDO) */}
            {closeStep === 'blind_count' && (
              <>
                <div>
                  <h3>🔒 Arqueo Ciego de Caja</h3>
                  <p className={styles.modalSub}>Responsable que entrega el turno: <strong>{activeCashSession.responsibleName}</strong></p>
                </div>

                <div className={styles.blindNoticeBox}>
                  <ShieldAlert size={20} className={styles.blindIcon} />
                  <span>
                    <strong>Protocolo de Seguridad Anti-Fraude:</strong> Realiza el conteo físico de todos los billetes y monedas en la gaveta. Por seguridad, el sistema no revelará el saldo esperado hasta que registres tu conteo.
                  </span>
                </div>

                <form onSubmit={handleVerifyBlindCount} className={styles.modalForm}>
                  <div className={styles.blindHeroInputGroup}>
                    <label className={styles.blindHeroLabel}>Efectivo Físico Contado en Caja ($ COP) *</label>
                    <input
                      type="text"
                      className={styles.blindBigInput}
                      placeholder="Ej. 180.000"
                      value={actualCashInput}
                      onChange={e => setActualCashInput(formatCOPInput(e.target.value))}
                      required
                      autoFocus
                    />
                  </div>

                  <div className={styles.formGroup}>
                    <label>Notas de Entrega / Desglose de Billetes</label>
                    <input
                      type="text"
                      placeholder="Ej. 2 billetes de 50k, 4 de 20k..."
                      value={closeNotes}
                      onChange={e => setCloseNotes(e.target.value)}
                    />
                  </div>

                  <div className={styles.modalBtnGroup}>
                    <button type="button" className={styles.cancelBtn} onClick={() => setShowCloseModal(false)}>
                      Cancelar
                    </button>
                    <button type="submit" className={styles.verifyCountBtn}>
                      <span>🔍 Verificar Conteo & Revelar Arqueo</span>
                    </button>
                  </div>
                </form>
              </>
            )}

            {/* STEP 2: REVELACIÓN DEL ARQUEO & RECONCILIACIÓN OBLIGATORIA */}
            {closeStep === 'audit_reveal' && (
              <>
                <div>
                  <h3>📋 Acta de Auditoría & Cierre de Caja</h3>
                  <p className={styles.modalSub}>Turno de: <strong>{activeCashSession.responsibleName}</strong></p>
                </div>

                {/* CALCULATION SUMMARY */}
                <div className={styles.auditCalculationBox}>
                  <div className={styles.calcRow}>
                    <span>Base Inicial de Turno:</span>
                    <span>+${activeCashSession.initialBase.toLocaleString()} COP</span>
                  </div>
                  <div className={styles.calcRow}>
                    <span>Ventas en Efectivo del Turno:</span>
                    <span>+${activeCashInflows.toLocaleString()} COP</span>
                  </div>
                  <div className={styles.calcRow}>
                    <span>Egresos en Efectivo del Turno:</span>
                    <span>-${activeCashOutflows.toLocaleString()} COP</span>
                  </div>
                  <div className={`${styles.calcRow} ${styles.calcTotalRow}`}>
                    <span>Efectivo Esperado según Sistema:</span>
                    <span>${expectedCashInBox.toLocaleString()} COP</span>
                  </div>
                  <div className={styles.calcRow} style={{ color: 'var(--color-gold)', fontWeight: 700 }}>
                    <span>Efectivo Declarado por Trabajadora:</span>
                    <span>${(realCashVal || 0).toLocaleString()} COP</span>
                  </div>
                </div>

                {/* DISCREPANCY RESULT ALERT BANNER */}
                {currentDiscrepancy === 0 && (
                  <div className={`${styles.diffAlertCard} ${styles.diffAlertGreen}`}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                      <CheckCircle2 size={18} />
                      <span>🎉 ¡CAJA CUADRADA PERFECTAMENTE!</span>
                    </div>
                    <span style={{ fontSize: '0.78rem' }}>No se detectaron faltantes ni sobrantes de efectivo. La gaveta coincide exactamente con los registros.</span>
                  </div>
                )}

                {currentDiscrepancy < 0 && (
                  <div className={`${styles.diffAlertCard} ${styles.diffAlertRed}`}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                      <AlertTriangle size={18} />
                      <span>⚠️ ALERTA: FALTANTE DE DINERO EN CAJA</span>
                    </div>
                    <div className={styles.diffHeroAmount}>
                      -${Math.abs(currentDiscrepancy).toLocaleString()} COP
                    </div>
                    <span style={{ fontSize: '0.78rem' }}>Por seguridad, es obligatorio justificar este faltante y asignar el método de saneamiento.</span>
                  </div>
                )}

                {currentDiscrepancy > 0 && (
                  <div className={`${styles.diffAlertCard} ${styles.diffAlertGold}`}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                      <CheckCircle2 size={18} />
                      <span>🟡 SOBRANTE DE DINERO EN CAJA</span>
                    </div>
                    <div className={styles.diffHeroAmount}>
                      +${currentDiscrepancy.toLocaleString()} COP
                    </div>
                    <span style={{ fontSize: '0.78rem' }}>Por seguridad, es obligatorio explicar este sobrante y elegir cómo se resuelve.</span>
                  </div>
                )}

                {/* FINAL FORM WITH MANDATORY RECONCILIATION IF DISCREPANCY */}
                <form onSubmit={handleFinalizeAuditedClose} className={styles.modalForm}>
                  {currentDiscrepancy !== 0 && (
                    <>
                      <div className={styles.formGroup}>
                        <label>Solución / Método de Saneamiento del Descuadre *</label>
                        <select value={closeResolutionType} onChange={e => setCloseResolutionType(e.target.value)} required>
                          <option value="" disabled>Elige qué pasó con la diferencia…</option>
                          {resolutionOptionsFor(currentDiscrepancy, isWorker(activeCashSession?.responsibleId)).map(o => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                        {currentUserRole !== 'OWNER' && (
                          <span style={{ display: 'block', fontSize: '0.75rem', color: '#A0A0A0', marginTop: 4 }}>
                            Tu explicación queda guardada con tu nombre; la Propietaria decide cómo se resuelve.
                          </span>
                        )}
                      </div>

                      <div className={styles.formGroup}>
                        <label>Justificación / Explicación del Descuadre *</label>
                        <input
                          type="text"
                          placeholder="Ej. La especialista repondrá los $10.000 en su liquidación de nómina"
                          value={closeResolutionReason}
                          onChange={e => setCloseResolutionReason(e.target.value)}
                          maxLength={160}
                          required
                        />
                      </div>

                      <div className={styles.formGroup}>
                        <label>Autorizado por (opcional)</label>
                        <input
                          type="text"
                          placeholder="Quién autorizó, si fue otra persona"
                          value={closeAuthorizedBy}
                          onChange={e => setCloseAuthorizedBy(e.target.value)}
                          maxLength={50}
                        />
                      </div>
                    </>
                  )}

                  <div className={styles.modalBtnGroup}>
                    <button
                      type="submit"
                      disabled={isClosing}
                      className={currentDiscrepancy === 0 ? styles.closeSubmitBtnGreen : styles.closeSubmitBtn}
                    >
                      <Lock size={16} />
                      <span>
                        {currentDiscrepancy === 0
                          ? 'Finalizar Cierre Cuadrado'
                          : 'Finalizar Cierre & Grabar Descuadre en Auditoría'}
                      </span>
                    </button>
                  </div>
                </form>
              </>
            )}

          </div>
        </div>
      )}

      {/* RECONCILIATION ANTI-DISCREPANCY MODAL */}
      {reconcilingSession && (
        <div className={styles.modalOverlay} {...backdropClose(() => setReconcilingSession(null))}>
          <div className={styles.modalCard} onClick={e => e.stopPropagation()}>
            <h3>Asistente de Reconciliación Anti-Descuadre</h3>
            <p className={styles.modalSub}>
              Resolución de {(reconcilingSession.difference || 0) < 0 ? 'un faltante' : 'un sobrante'} de <strong>${Math.abs(reconcilingSession.difference || 0).toLocaleString()} COP</strong> del turno de <strong>{reconcilingSession.responsibleName}</strong>.
            </p>
            {reconcilingSession.differenceNote && (
              <p className={styles.modalSub} style={{ background: 'rgba(212,175,55,0.08)', border: '1px solid rgba(212,175,55,0.3)', borderRadius: 8, padding: '8px 10px' }}>
                Explicación de quien cerró: <em>{reconcilingSession.differenceNote}</em>
              </p>
            )}

            <form onSubmit={handleReconcileSubmit} className={styles.modalForm}>
              <div className={styles.formGroup}>
                <label>Método de Saneamiento / Solución del Descuadre</label>
                <select value={resolutionType} onChange={e => setResolutionType(e.target.value)} required>
                  <option value="" disabled>Elige qué pasó con la diferencia…</option>
                  {resolutionOptionsFor(reconcilingSession.difference || 0, isWorker(reconcilingSession.responsibleId)).map(o => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>

              <div className={styles.formGroup}>
                <label>Detalle / Justificación Auditable</label>
                <input
                  type="text"
                  placeholder="Ej. La trabajadora repuso el faltante de $20.000 COP en efectivo al cerrar"
                  value={resolutionReason}
                  onChange={e => setResolutionReason(e.target.value)}
                  maxLength={160}
                  required
                />
              </div>

              <div className={styles.formGroup}>
                <label>Persona que Autoriza el Saneamiento (opcional)</label>
                <input
                  type="text"
                  placeholder="Queda registrado a tu nombre; escribe aquí si autorizó otra persona"
                  value={resolvedBy}
                  onChange={e => setResolvedBy(e.target.value)}
                  maxLength={50}
                />
              </div>

              <div className={styles.modalBtnGroup}>
                <button type="button" className={styles.cancelBtn} onClick={() => setReconcilingSession(null)}>
                  Cancelar
                </button>
                <button type="submit" className={styles.reconcileSubmitBtn}>
                  Cuadrar & Saneada en Historial
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  )
}

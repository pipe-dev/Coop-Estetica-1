import React, { useState, useEffect, useCallback } from 'react'
import { motion } from 'framer-motion'
import { Users, DollarSign, Plus, CheckCircle2, Award, Shield, Settings2, Sparkles, TrendingUp, Download } from 'lucide-react'
import { useAdmin } from '../../context/AdminContext'
import { api } from '../../services/api'
import { getLocalDateString, toBogotaDateString } from '../../utils/currencyUtils'
import { exportPayrollReport } from '../../utils/exportUtils'
import styles from './AdminEquipo.module.css'
import { backdropClose } from '../../utils/backdropClose'
import { notify, confirmDialog, promptDialog } from '../../utils/dialogs'
import TeamMemberModal from '../../components/admin/TeamMemberModal'

export default function AdminEquipo() {
  const {
    teamMembers = [],
    appointments = [],
    transactions = [],
    payrollRecords = [],
    settlePayroll,
    addTeamMember,
    updateTeamMember
  } = useAdmin()
  
  const [editingMember, setEditingMember] = useState(null)
  const [showAddModal, setShowAddModal] = useState(false)
  const [name, setName] = useState('')
  const [role, setRole] = useState('')
  const [commissionRate, setCommissionRate] = useState(40)
  const [color, setColor] = useState('#D4AF37')

  // Modal para editar comisión con PIN Maestro (PUT de equipo requiere ownerPin)
  const [showCommissionPinModal, setShowCommissionPinModal] = useState(false)
  const [commissionEditMember, setCommissionEditMember] = useState(null)
  const [commissionNewRate, setCommissionNewRate] = useState('')
  const [commissionOwnerPin, setCommissionOwnerPin] = useState('')

  // La nómina pendiente la calcula el servidor: descuenta anticipos, citas anuladas y saldos anteriores.
  const [pendingMap, setPendingMap] = useState({})
  const [pendingError, setPendingError] = useState('')
  const [isPaying, setIsPaying] = useState(false)

  const loadPending = useCallback(async () => {
    try {
      const res = await api.getPendingPayroll()
      const next = {}
      ;(res?.specialists || []).forEach(p => { next[p.specialistId] = p })
      setPendingMap(next)
      setPendingError('')
    } catch (err) {
      setPendingError('No se pudo calcular la nómina. Revisa tu conexión y recarga: no pagues hasta que se vea.')
    }
  }, [])

  useEffect(() => {
    if (teamMembers.length > 0) loadPending()
  }, [teamMembers.length, payrollRecords.length, appointments.length, transactions.length, loadPending])

  const calculateCommissionForMember = (memberId) => {
    if (pendingError && Object.keys(pendingMap).length === 0) {
      return { finishedCount: 0, totalGenerated: 0, grossCommission: 0, pendingAdvances: 0, commissionAmount: 0, salonRetention: 0, carried: 0, unavailable: true }
    }
    // Sin movimientos pendientes el servidor no la lista: no hay nada que pagar.
    const p = pendingMap[memberId] || { services: [], grossRevenue: 0, commissionEarned: 0, advancesDeducted: 0, reversalsDeducted: 0, previousBalance: 0, toPay: 0, carriedBalance: 0 }
    return {
      finishedCount: p.services.length,
      totalGenerated: p.grossRevenue,
      grossCommission: p.commissionEarned,
      pendingAdvances: p.advancesDeducted,
      reversals: p.reversalsDeducted,
      previousBalance: p.previousBalance,
      commissionAmount: p.toPay,
      salonRetention: Math.max(0, p.grossRevenue - p.commissionEarned),
      carried: p.carriedBalance,
      unavailable: false,
    }
  }

  // Summary metrics across all team members
  const allStats = teamMembers.map(m => calculateCommissionForMember(m.id))
  const totalBilledAll = allStats.reduce((acc, s) => acc + s.totalGenerated, 0)
  const totalPayrollAll = allStats.reduce((acc, s) => acc + s.commissionAmount, 0)
  const totalCompletedApps = allStats.reduce((acc, s) => acc + s.finishedCount, 0)

  const handlePayWorker = async (member, stats) => {
    if (isPaying) return
    if (stats.unavailable) {
      notify('Todavía no se pudo calcular esta nómina. Espera un momento o recarga la página.')
      return
    }
    if (stats.finishedCount === 0 && stats.pendingAdvances <= 0 && stats.commissionAmount <= 0) {
      notify(`No hay servicios pendientes de liquidación para ${member.name}.`)
      return
    }

    const lines = [
      `Comisiones: $${stats.grossCommission.toLocaleString()} COP`,
      stats.reversals ? `Citas anuladas ya pagadas: -$${stats.reversals.toLocaleString()} COP` : null,
      stats.pendingAdvances ? `Anticipos: -$${stats.pendingAdvances.toLocaleString()} COP` : null,
      stats.previousBalance ? `Saldo anterior: ${stats.previousBalance < 0 ? '-' : '+'}$${Math.abs(stats.previousBalance).toLocaleString()} COP` : null,
      stats.carried ? `Queda pendiente para la próxima nómina: $${stats.carried.toLocaleString()} COP` : null,
    ].filter(Boolean).join('\n')

    if (await confirmDialog(`¿Pagar $${stats.commissionAmount.toLocaleString()} COP a ${member.name}?\n\n${lines}`)) {
      setIsPaying(true)
      try {
        await settlePayroll({
          specialistId: member.id,
          periodEnd: getLocalDateString(),
          paymentMethod: 'Efectivo',
          expectedNet: stats.commissionAmount,
        })
        notify(`Nómina de ${member.name} pagada y registrada.`)
        loadPending()
      } catch (err) {
        notify(err?.message || 'No se pudo completar la liquidación de nómina.')
        loadPending()
      } finally {
        setIsPaying(false)
      }
    }
  }

  const handleVoidLastPayroll = async (member) => {
    const last = payrollRecords
      .filter(r => r.specialistId === member.id && r.status !== 'Anulado')
      .sort((a, b) => new Date(b.authorizedAt || b.periodEnd).getTime() - new Date(a.authorizedAt || a.periodEnd).getTime())[0]
    if (!last) {
      notify('No hay una liquidación para anular.')
      return
    }
    const reason = await promptDialog(`Vas a anular la última nómina de ${member.name} ($${Number(last.netCommissionTotal || 0).toLocaleString()} COP).\nEl pago queda registrado y se hace el movimiento contrario. ¿Por qué?`)
    if (!reason || !reason.trim()) return
    try {
      await api.voidPayroll(last.id, reason.trim())
      notify('Nómina anulada. Las citas vuelven a estar pendientes de pago.')
      window.location.reload()
    } catch (err) {
      notify(err?.message || 'No se pudo anular la nómina.')
    }
  }
  const handleAddMemberSubmit = async (e) => {
    e.preventDefault()
    if (!name || !role) return

    try {
      await addTeamMember({
        name,
        role,
        commissionRate: parseFloat(commissionRate) ?? 40,
        color: color || '#D4AF37',
        active: true
      })

      setName('')
      setRole('')
      setCommissionRate(40)
      setShowAddModal(false)
    } catch (err) {
      notify(err?.message || 'Error al registrar especialista.')
    }
  }

  const handleCommissionPinSubmit = async (e) => {
    e.preventDefault()
    if (!commissionEditMember) return
    const parsed = parseFloat(commissionNewRate)
    if (!isFinite(parsed) || parsed < 0 || parsed > 100) {
      notify('Ingresa un porcentaje válido entre 0 y 100.')
      return
    }
    if (!commissionOwnerPin.trim()) {
      notify('Ingresa el PIN Maestro de la Dueña para autorizar el cambio de comisión.')
      return
    }

    try {
      await updateTeamMember(commissionEditMember.id, { commissionRate: parsed }, commissionOwnerPin.trim())
      setCommissionEditMember(null)
      setCommissionNewRate('')
      setCommissionOwnerPin('')
      setShowCommissionPinModal(false)
      notify(`Comisión de ${commissionEditMember.name} actualizada a ${parsed}%.`)
    } catch (err) {
      notify(err?.message || 'No se pudo actualizar la comisión. Verifica el PIN Maestro e intenta nuevamente.')
    }
  }

  return (
    <div className={styles.equipoContainer}>
      
      {/* HEADER ROW */}
      <div className={styles.topRow}>
        <p className={styles.subtext}>Administra los porcentajes de comisión, liquidación directa a caja y altas de especialistas.</p>

        <div className={styles.headerBtns}>
          <button
            type="button"
            className={styles.exportPayrollBtn}
            onClick={() => exportPayrollReport(teamMembers, pendingMap)}
            title="Descargar reporte de nómina y comisiones en Excel / CSV"
          >
            <Download size={15} />
            <span>Exportar Nómina</span>
          </button>

          <button className={styles.addMemberBtn} onClick={() => setShowAddModal(true)}>
            <Plus size={16} />
            <span>Agregar Especialista</span>
          </button>
        </div>
      </div>

      {/* TOP SUMMARY STATS */}
      <div className={styles.summaryStatsGrid}>
        <div className={styles.metricCard}>
          <span className={styles.metricLabel}>Especialistas Activas</span>
          <span className={styles.metricValue}>{teamMembers.filter(m => m.active !== false).length}</span>
        </div>

        <div className={styles.metricCard}>
          <span className={styles.metricLabel}>Citas Pagadas Realizadas</span>
          <span className={styles.metricValue}>{totalCompletedApps} Citas</span>
        </div>

        <div className={styles.metricCard}>
          <span className={styles.metricLabel}>Total Facturado Bruto</span>
          <span className={styles.metricValue}>${totalBilledAll.toLocaleString()} COP</span>
        </div>

        <div className={styles.metricCard}>
          <span className={styles.metricLabel}>Nómina Total a Liquidar</span>
          <span className={styles.metricValueGold}>${totalPayrollAll.toLocaleString()} COP</span>
        </div>
      </div>

      {pendingError && <p style={{ color: '#ffb4a8', margin: '8px 0' }}>{pendingError}</p>}

      {/* WORKERS GRID */}
      <div className={styles.workersGrid}>
        {teamMembers.map(member => {
          const stats = calculateCommissionForMember(member.id)

          return (
            <div key={member.id} className={styles.workerCard}>
              <div className={styles.cardHeader}>
                <div
                  className={styles.avatarCircle}
                  style={{
                    borderColor: member.color || 'var(--color-gold)',
                    color: member.color || 'var(--color-gold)'
                  }}
                >
                  {member.name.charAt(0)}
                </div>
                <div className={styles.headerInfo}>
                  <h4 className={styles.workerName}>{member.name}{member.active === false ? ' (inactiva)' : ''}</h4>
                  <span className={styles.workerRole}>{member.role}</span>
                </div>
                
                <div className={styles.rateBadgeRow}>
                  <span className={styles.commissionBadge}>{member.commissionRate}%</span>
                  <button
                    type="button"
                    className={styles.editRateBtn}
                    title="Modificar porcentaje de comisión"
                    onClick={() => {
                      setCommissionEditMember(member)
                      setCommissionNewRate(String(member.commissionRate))
                      setCommissionOwnerPin('')
                      setShowCommissionPinModal(true)
                    }}
                  >
                    Editar %
                  </button>
                </div>
              </div>

              <div className={styles.statsBox}>
                <div className={styles.statRow}>
                  <span>Citas Pagadas Atendidas:</span>
                  <strong>{stats.finishedCount} Citas</strong>
                </div>

                <div className={styles.statRow}>
                  <span>Total Facturado Bruto:</span>
                  <strong className={styles.goldText}>${stats.totalGenerated.toLocaleString()} COP</strong>
                </div>

                <div className={styles.divider} />

                <div className={styles.payHighlightBox}>
                  <span className={styles.payLabel}>Pago Neto a Entregar (Nómina):</span>
                  <span className={styles.payAmount}>${stats.commissionAmount.toLocaleString()} <small>COP</small></span>
                </div>

                <div className={styles.salonRetentionRow}>
                  <span>Retención Neta para la Estética:</span>
                  <span>${stats.salonRetention.toLocaleString()} COP</span>
                </div>
              </div>

              <div className={styles.cardFooter}>
                <button type="button" className={styles.editRateBtn} onClick={() => setEditingMember(member)} title="Datos, días y horario de atención, ausencias">
                  Datos, horario y ausencias
                </button>
                <button
                  type="button"
                  className={styles.payBtn}
                  onClick={() => handlePayWorker(member, stats)}
                  disabled={stats.commissionAmount === 0 || isPaying || stats.unavailable}
                >
                  <DollarSign size={16} />
                  <span>Liquidar & Pagar Nómina</span>
                </button>
                <button type="button" className={styles.editRateBtn} onClick={() => handleVoidLastPayroll(member)} title="Deshace la última liquidación de esta especialista">
                  Anular última liquidación
                </button>
              </div>
            </div>
          )
        })}
      </div>

      {editingMember && <TeamMemberModal key={editingMember.id} member={editingMember} onClose={() => setEditingMember(null)} />}

      {/* ADD MEMBER MODAL */}
      {showAddModal && (
        <div className={styles.modalOverlay} {...backdropClose(() => setShowAddModal(false))}>
          <div className={styles.modalCard} onClick={e => e.stopPropagation()}>
            <h3>Agregar Nueva Especialista</h3>
            
            <form onSubmit={handleAddMemberSubmit} className={styles.modalForm}>
              <div className={styles.formGroup}>
                <label>Nombre Completo</label>
                <input
                  type="text"
                  placeholder="Ej. Laura Restrepo"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  required
                />
              </div>

              <div className={styles.formRow}>
                <div className={styles.formGroup}>
                  <label>Especialidad / Rol</label>
                  <input
                    type="text"
                    placeholder="Ej. Cosmiatra & Maquilladora"
                    value={role}
                    onChange={e => setRole(e.target.value)}
                    required
                  />
                </div>

                <div className={styles.formGroup}>
                  <label>% Comisión</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    placeholder="Ej. 40"
                    value={commissionRate}
                    onChange={e => setCommissionRate(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className={styles.formGroup}>
                <label>Color Identificador de Agenda</label>
                <select value={color} onChange={e => setColor(e.target.value)}>
                  <option value="#D4AF37">Dorado Luxury (#D4AF37)</option>
                  <option value="#EC4899">Rosa Glam (#EC4899)</option>
                  <option value="#8B5CF6">Morado Lavanda (#8B5CF6)</option>
                  <option value="#3B82F6">Azul Zafiro (#3B82F6)</option>
                  <option value="#10B981">Verde Esmeralda (#10B981)</option>
                </select>
              </div>

              <div className={styles.modalBtnGroup}>
                <button type="button" className={styles.closeBtn} onClick={() => setShowAddModal(false)}>
                  Cancelar
                </button>
                <button type="submit" className={styles.saveBtn}>
                  Guardar Especialista
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL DE COMISIÓN CON PIN MAESTRO */}
      {showCommissionPinModal && commissionEditMember && (
        <div className={styles.modalOverlay} {...backdropClose(() => setShowCommissionPinModal(false))}>
          <div className={styles.modalCard} onClick={e => e.stopPropagation()}>
            <h3>Autorizar Cambio de Comisión</h3>
            <p className={styles.modalSubtitle}>
              Cambiar el porcentaje de comisión de <strong>{commissionEditMember.name}</strong> requiere el PIN Maestro de la Dueña.
            </p>

            <form onSubmit={handleCommissionPinSubmit} className={styles.modalForm}>
              <div className={styles.formGroup}>
                <label>Nuevo % de Comisión</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  placeholder="Ej. 40"
                  value={commissionNewRate}
                  onChange={e => setCommissionNewRate(e.target.value)}
                  required
                />
              </div>

              <div className={styles.formGroup}>
                <label>PIN Maestro de la Dueña</label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="PIN Maestro (6 números)"
                  value={commissionOwnerPin}
                  onChange={e => setCommissionOwnerPin(e.target.value)}
                  maxLength={8}
                  autoFocus
                  required
                />
                <span style={{ fontSize: '0.75rem', color: '#b45309', display: 'block', marginTop: '4px' }}>
                  Solo la Dueña (OWNER) puede modificar la comisión de una especialista.
                </span>
              </div>

              <div className={styles.modalBtnGroup}>
                <button type="button" className={styles.closeBtn} onClick={() => setShowCommissionPinModal(false)}>
                  Cancelar
                </button>
                <button type="submit" className={styles.saveBtn}>
                  Guardar Comisión
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

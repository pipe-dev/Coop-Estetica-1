import React, { useState } from 'react'
import { motion } from 'framer-motion'
import { Users, DollarSign, Plus, CheckCircle2, Award, Shield, Settings2, Sparkles, TrendingUp, Download } from 'lucide-react'
import { useAdmin } from '../../context/AdminContext'
import { getLocalDateString, toBogotaDateString } from '../../utils/currencyUtils'
import { exportPayrollReport } from '../../utils/exportUtils'
import styles from './AdminEquipo.module.css'
import { backdropClose } from '../../utils/backdropClose'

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

  // Calculate PENDING commissions per specialist excluding settled periods & deducting recent advances
  const calculateCommissionForMember = (memberId, rate = 40) => {
    const memberPayrolls = payrollRecords
      .filter(r => r.specialistId === memberId)
      .sort((a, b) => new Date(b.periodEnd || b.authorizedAt).getTime() - new Date(a.periodEnd || a.authorizedAt).getTime())

    const latestPayroll = memberPayrolls[0]
    const lastSettledDate = latestPayroll?.periodEnd ? toBogotaDateString(latestPayroll.periodEnd) : null
    const lastSettledTs = latestPayroll?.authorizedAt ? new Date(latestPayroll.authorizedAt).getTime() : 0

    const validApps = appointments.filter(a => {
      if (a.specialistId !== memberId) return false
      if (a.status !== 'Pagada' && a.status !== 'Finalizada') return false
      if (lastSettledDate && a.date && a.date <= lastSettledDate) return false
      return true
    })

    const totalGenerated = validApps.reduce((acc, a) => acc + (Number(a.price) || 0), 0)
    const grossCommission = validApps.reduce((acc, a) => {
      const comm = a.commissionAmount !== undefined && a.commissionAmount !== null
        ? Number(a.commissionAmount)
        : Math.round(((Number(a.price) || 0) * rate) / 100)
      return acc + comm
    }, 0)

    const pendingAdvances = transactions
      .filter(t => {
        if (t.specialistId !== memberId || t.category !== 'Anticipo Especialista') return false
        const txTs = t.date ? new Date(t.date).getTime() : 0
        return txTs > lastSettledTs
      })
      .reduce((acc, t) => acc + (Number(t.amount) || 0), 0)

    const commissionAmount = Math.max(0, grossCommission - pendingAdvances)
    const salonRetention = Math.max(0, totalGenerated - grossCommission)

    return {
      finishedCount: validApps.length,
      totalGenerated,
      grossCommission,
      pendingAdvances,
      commissionAmount,
      salonRetention
    }
  }

  // Summary metrics across all team members
  const allStats = teamMembers.map(m => calculateCommissionForMember(m.id, m.commissionRate))
  const totalBilledAll = allStats.reduce((acc, s) => acc + s.totalGenerated, 0)
  const totalPayrollAll = allStats.reduce((acc, s) => acc + s.commissionAmount, 0)
  const totalCompletedApps = allStats.reduce((acc, s) => acc + s.finishedCount, 0)

  const handlePayWorker = async (member, stats) => {
    if (stats.finishedCount === 0 || (stats.commissionAmount <= 0 && stats.pendingAdvances <= 0)) {
      alert(`No hay servicios pendientes de liquidación para ${member.name}.`)
      return
    }

    const advanceNote = stats.pendingAdvances > 0
      ? `\n(Descontando $${stats.pendingAdvances.toLocaleString()} COP de anticipos previos)`
      : ''

    if (window.confirm(`¿Confirmar liquidación de nómina por $${stats.commissionAmount.toLocaleString()} COP netos a favor de ${member.name}?${advanceNote}`)) {
      try {
        await settlePayroll({
          specialistId: member.id,
          periodEnd: getLocalDateString(),
          paymentMethod: 'Efectivo'
        })
        alert(`¡Liquidación de Nómina por $${stats.commissionAmount.toLocaleString()} COP registrada y auditada exitosamente para ${member.name}!`)
      } catch (err) {
        alert(err?.message || 'No se pudo completar la liquidación de nómina en PostgreSQL.')
      }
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
      alert(err?.message || 'Error al registrar especialista.')
    }
  }

  const handleCommissionPinSubmit = async (e) => {
    e.preventDefault()
    if (!commissionEditMember) return
    const parsed = parseFloat(commissionNewRate)
    if (!isFinite(parsed) || parsed < 0 || parsed > 100) {
      alert('Ingresa un porcentaje válido entre 0 y 100.')
      return
    }
    if (!commissionOwnerPin.trim()) {
      alert('Ingresa el PIN Maestro de la Dueña para autorizar el cambio de comisión.')
      return
    }

    try {
      await updateTeamMember(commissionEditMember.id, { commissionRate: parsed }, commissionOwnerPin.trim())
      setCommissionEditMember(null)
      setCommissionNewRate('')
      setCommissionOwnerPin('')
      setShowCommissionPinModal(false)
      alert(`Comisión de ${commissionEditMember.name} actualizada a ${parsed}%.`)
    } catch (err) {
      alert(err?.message || 'No se pudo actualizar la comisión. Verifica el PIN Maestro e intenta nuevamente.')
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
            onClick={() => exportPayrollReport(teamMembers, appointments)}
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
          <span className={styles.metricValue}>{teamMembers.length}</span>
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

      {/* WORKERS GRID */}
      <div className={styles.workersGrid}>
        {teamMembers.map(member => {
          const stats = calculateCommissionForMember(member.id, member.commissionRate)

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
                  <h4 className={styles.workerName}>{member.name}</h4>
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
                <button
                  type="button"
                  className={styles.payBtn}
                  onClick={() => handlePayWorker(member, stats)}
                  disabled={stats.commissionAmount === 0}
                >
                  <DollarSign size={16} />
                  <span>Liquidar & Pagar Nómina</span>
                </button>
              </div>
            </div>
          )
        })}
      </div>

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
                  type="text"
                  placeholder="Ej. 202626"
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

import React, { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { AlertTriangle, X, ShieldAlert, Ban, Calendar, User, Clock } from 'lucide-react'
import { useAdmin } from '../../context/AdminContext'
import styles from './CancelAppointmentModal.module.css'
import { backdropClose } from '../../utils/backdropClose'
import { notify } from '../../utils/dialogs'

export default function CancelAppointmentModal({ appointment, onClose }) {
  const { teamMembers = [], cancelAppointment, currentUserRole } = useAdmin()

  const [reason, setReason] = useState('Clienta canceló con anticipación')
  const [details, setDetails] = useState('')
  const [responsibleName, setResponsibleName] = useState(teamMembers[0]?.name || 'Administración')
  const [isSubmitting, setIsSubmitting] = useState(false)
  // PIN Maestro requerido solo cuando se anula una cita ya pagada (contra-asiento)
  const [ownerPin, setOwnerPin] = useState('')
  const [showOwnerPin, setShowOwnerPin] = useState(false)

  if (!appointment) return null

  const isPaid = appointment.status === 'Pagada'

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!reason || isSubmitting) return

    // Si la cita está pagada, la dueña debe autenticar con PIN Maestro para crear el contra-asiento.
    if (isPaid && !ownerPin.trim()) {
      setShowOwnerPin(true)
      notify('Esta cita ya fue pagada. Para anularla escribe el PIN Maestro; el cobro no se borra, se registra el movimiento contrario.')
      return
    }

    setIsSubmitting(true)
    try {
      await cancelAppointment(appointment.id, {
        reason,
        // El servidor registra a nombre de quien inició sesión; el responsable elegido se guarda dentro del detalle.
        details: [responsibleName ? `Responsable: ${responsibleName}` : '', details.trim()].filter(Boolean).join(' · '),
        responsibleName,
        ...(ownerPin.trim() ? { ownerPin: ownerPin.trim() } : {}),
      })

      notify(`¡Cita de "${appointment.clientName}" anulada correctamente! Se ha registrado el evento de auditoría en el Historial.`)
      onClose()
    } catch (err) {
      notify(err?.message || 'No se pudo anular la cita en el servidor. Verifica permisos y conexión.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <AnimatePresence>
      <div className={styles.modalOverlay} {...backdropClose(onClose)}>
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 15 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 15 }}
          transition={{ type: 'spring', damping: 25, stiffness: 300 }}
          className={styles.modalCard}
          onClick={e => e.stopPropagation()}
        >
          {/* HEADER */}
          <div className={styles.modalHeader}>
            <div className={styles.headerTitleGroup}>
              <div className={styles.warningBadge}>
                <ShieldAlert size={22} />
              </div>
              <div>
                <h3 className={styles.modalTitle}>Anulación Auditada de Cita</h3>
                <p className={styles.modalSubtitle}>Esta acción quedará grabada en el historial inmutable de auditoría</p>
              </div>
            </div>

            <button type="button" className={styles.closeBtn} onClick={onClose}>
              <X size={20} />
            </button>
          </div>

          {/* BODY */}
          <div className={styles.modalBody}>
            {/* APPOINTMENT SUMMARY CARD */}
            <div className={styles.appSummaryCard}>
              <div className={styles.summaryRow}>
                <span>Clienta:</span>
                <strong>{appointment.clientName} ({appointment.clientPhone || 'Sin teléfono'})</strong>
              </div>
              <div className={styles.summaryRow}>
                <span>Servicio:</span>
                <strong>{appointment.serviceName}</strong>
              </div>
              <div className={styles.summaryRow}>
                <span>Especialista:</span>
                <strong>{appointment.specialistName}</strong>
              </div>
              <div className={styles.summaryRow}>
                <span>Horario:</span>
                <span>{appointment.date} • {appointment.time}</span>
              </div>
              <div className={styles.summaryRow}>
                <span>Valor del Servicio:</span>
                <span className={styles.priceTag}>${(appointment.price || 0).toLocaleString()} COP</span>
              </div>
            </div>

            {/* AUDIT NOTICE */}
            <div className={styles.auditNoticeBox}>
              <AlertTriangle size={18} />
              <span>Para prevenir cobros no registrados o fraude, es obligatorio especificar el motivo real y el responsable.</span>
            </div>

            {/* FORM */}
            <form id="cancelAppForm" onSubmit={handleSubmit} className={styles.modalForm}>
              <div className={styles.formGroup}>
                <label>Motivo Principal de la Anulación *</label>
                <select value={reason} onChange={e => setReason(e.target.value)} required>
                  <option value="Clienta canceló con anticipación">Clienta canceló con anticipación</option>
                  <option value="No asistió a la cita (No-Show / Inasistencia)">No asistió a la cita (No-Show / Inasistencia)</option>
                  <option value="Reprogramación de fecha y hora">Reprogramación de fecha y hora</option>
                  <option value="Emergencia / Fuerza mayor de la Estética">Emergencia / Fuerza mayor de la Estética</option>
                  <option value="Error involuntario al agendar">Error involuntario al agendar</option>
                  <option value="Otro motivo justificado">Otro motivo justificado</option>
                </select>
              </div>

              <div className={styles.formGroup}>
                <label>Responsable que Autoriza la Anulación *</label>
                <select value={responsibleName} onChange={e => setResponsibleName(e.target.value)} required>
                  {teamMembers.map(m => (
                    <option key={m.id} value={m.name}>{m.name} ({m.role})</option>
                  ))}
                  <option value="Administración General">Administración General</option>
                </select>
              </div>

              <div className={styles.formGroup}>
                <label>Explicación Detallada / Justificación (Opcional)</label>
                <textarea
                  placeholder="Ej. La clienta avisó por WhatsApp 2 horas antes debido a lluvia fuerte..."
                  value={details}
                  onChange={e => setDetails(e.target.value)}
                />
              </div>

              {isPaid && (
                <div className={styles.formGroup}>
                  <label>PIN Maestro de la Dueña (requerido para anular cita pagada y generar contra-asiento)</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="PIN Maestro (6 números)"
                    value={ownerPin}
                    onChange={e => setOwnerPin(e.target.value)}
                    maxLength={8}
                    autoFocus
                    required
                  />
                  <span style={{ fontSize: '0.75rem', color: '#b45309', display: 'block', marginTop: '4px' }}>
                    Anular una cita pagada exige el PIN Maestro. El cobro original no se borra: se registra el movimiento contrario "Anulación de Servicio".
                  </span>
                </div>
              )}
            </form>
          </div>

          {/* FOOTER */}
          <div className={styles.modalFooter}>
            <button type="button" className={styles.cancelBtn} onClick={onClose}>
              Conservar Cita
            </button>
            <button type="submit" form="cancelAppForm" className={styles.confirmCancelBtn}>
              <Ban size={16} />
              <span>Confirmar Anulación Auditada</span>
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  )
}

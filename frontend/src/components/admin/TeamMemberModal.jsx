import { useCallback, useEffect, useState } from 'react'
import { useAdmin } from '../../context/AdminContext'
import { api } from '../../services/api'
import { backdropClose } from '../../utils/backdropClose'
import { notify, confirmDialog } from '../../utils/dialogs'
import styles from '../../pages/admin/AdminEquipo.module.css'

const DAYS = [
  { v: 1, t: 'Lun' }, { v: 2, t: 'Mar' }, { v: 3, t: 'Mié' }, { v: 4, t: 'Jue' },
  { v: 5, t: 'Vie' }, { v: 6, t: 'Sáb' }, { v: 0, t: 'Dom' },
]
const COLORS = ['#D4AF37', '#EC4899', '#8B5CF6', '#3B82F6', '#10B981', '#F97316', '#EF4444']

const toClock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const fromClock = (v) => {
  const [h, m] = String(v || '0:0').split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' })

/** Datos, días y horario de atención, ausencias y baja de una especialista. Todo se guarda en el servidor. */
export default function TeamMemberModal({ member, onClose }) {
  const { updateTeamMember, deleteTeamMember } = useAdmin()
  const [name, setName] = useState(member.name || '')
  const [role, setRole] = useState(member.role || '')
  const [phone, setPhone] = useState(member.phone || '')
  const [email, setEmail] = useState(member.email || '')
  const [color, setColor] = useState(member.color || '#D4AF37')
  const [active, setActive] = useState(member.active !== false)
  const [days, setDays] = useState(Array.isArray(member.workDays) ? member.workDays : [0, 1, 2, 3, 4, 5, 6])
  const [ownHours, setOwnHours] = useState(member.workStart != null || member.workEnd != null)
  const [start, setStart] = useState(toClock(member.workStart ?? 480))
  const [end, setEnd] = useState(toClock(member.workEnd ?? 1140))
  const [saving, setSaving] = useState(false)

  const [leaves, setLeaves] = useState([])
  const [offFrom, setOffFrom] = useState(today())
  const [offTo, setOffTo] = useState(today())
  const [offReason, setOffReason] = useState('Vacaciones')
  const [offBusy, setOffBusy] = useState(false)

  const loadLeaves = useCallback(async () => {
    try {
      const all = await api.getTimeOff()
      setLeaves((Array.isArray(all) ? all : []).filter((l) => l.specialistId === member.id))
    } catch (err) {
      notify(err?.message || 'No se pudieron cargar las ausencias.')
    }
  }, [member.id])

  useEffect(() => { loadLeaves() }, [loadLeaves])

  const toggleDay = (v) => setDays((prev) => (prev.includes(v) ? prev.filter((d) => d !== v) : [...prev, v]))

  const save = async (e) => {
    e.preventDefault()
    if (saving) return
    if (name.trim().length < 2) return notify('Escribe el nombre de la especialista.')
    if (days.length === 0) return notify('Elige al menos un día de atención, o desactívala si no atiende.')
    if (ownHours && fromClock(end) <= fromClock(start)) return notify('La hora de salida debe ser después de la de entrada.')
    setSaving(true)
    try {
      const saved = await updateTeamMember(member.id, {
        name: name.trim(),
        role: role.trim(),
        phone,
        email: email.trim(),
        color,
        active,
        workDays: days,
        workStart: ownHours ? fromClock(start) : null,
        workEnd: ownHours ? fromClock(end) : null,
      })
      const conflicts = saved?.scheduleConflicts || 0
      if (conflicts > 0) {
        notify(`Guardado. Atención: hay ${conflicts} cita(s) futuras de ${name.trim()} que quedaron en un día u hora en que ya no atiende. Muévelas o anúlalas desde la Agenda.`)
      }
      onClose()
    } catch (err) {
      notify(err?.message || 'No se pudo guardar.')
    } finally {
      setSaving(false)
    }
  }

  const addLeave = async (e) => {
    e.preventDefault()
    if (offBusy) return
    if (offTo < offFrom) return notify('La fecha de regreso no puede ser antes de la de inicio.')
    setOffBusy(true)
    try {
      const res = await api.createTimeOff({ specialistId: member.id, startDate: offFrom, endDate: offTo, reason: offReason })
      if (res?.affectedAppointments > 0) {
        notify(`Ausencia guardada. Ojo: ${member.name} ya tiene ${res.affectedAppointments} cita(s) en esas fechas. Muévelas o anúlalas desde la Agenda.`)
      }
      await loadLeaves()
    } catch (err) {
      notify(err?.message || 'No se pudo guardar la ausencia.')
    } finally {
      setOffBusy(false)
    }
  }

  const removeLeave = async (leave) => {
    if (!(await confirmDialog(`¿Quitar la ausencia del ${leave.startDate} al ${leave.endDate}?`))) return
    try {
      await api.deleteTimeOff(leave.id)
      await loadLeaves()
    } catch (err) {
      notify(err?.message || 'No se pudo quitar la ausencia.')
    }
  }

  const remove = async () => {
    if (!(await confirmDialog(`¿Eliminar a ${member.name} del equipo? Sus citas y pagos pasados se conservan. Si solo no va a atender por un tiempo, mejor desactívala o registra una ausencia.`))) return
    try {
      await deleteTeamMember(member.id)
      onClose()
    } catch (err) {
      notify(err?.message || 'No se pudo eliminar.')
    }
  }

  const chip = (on) => ({
    padding: '8px 12px', borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: '0.8rem',
    border: `1px solid ${on ? '#D4AF37' : 'rgba(255,255,255,0.15)'}`,
    background: on ? 'rgba(212,175,55,0.18)' : 'transparent', color: on ? '#D4AF37' : '#A0A0A0',
  })
  const section = { marginTop: 18, paddingTop: 14, borderTop: '1px solid rgba(255,255,255,0.08)' }

  return (
    <div className={styles.modalOverlay} {...backdropClose(onClose)}>
      <div className={styles.modalCard} onClick={(e) => e.stopPropagation()} style={{ maxHeight: '90vh', overflowY: 'auto', maxWidth: 560 }}>
        <h3>Datos, horario y ausencias de {member.name}</h3>

        <form onSubmit={save} className={styles.modalForm}>
          <div className={styles.formRow}>
            <div className={styles.formGroup}>
              <label>Nombre</label>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
            </div>
            <div className={styles.formGroup}>
              <label>Especialidad / rol</label>
              <input type="text" value={role} onChange={(e) => setRole(e.target.value)} maxLength={80} />
            </div>
          </div>
          <div className={styles.formRow}>
            <div className={styles.formGroup}>
              <label>Teléfono</label>
              <input type="text" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />
            </div>
            <div className={styles.formGroup}>
              <label>Correo (le llegan los avisos de citas)</label>
              <input type="email" pattern="[^\s@]+@[^\s@]+\.[^\s@]+" title="Escribe el correo completo, por ejemplo ana@gmail.com" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={100} />
            </div>
          </div>

          <div className={styles.formGroup}>
            <label>Color en la agenda</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {COLORS.map((c) => (
                <button key={c} type="button" onClick={() => setColor(c)} aria-label={c}
                  style={{ width: 28, height: 28, borderRadius: '50%', background: c, cursor: 'pointer', border: color === c ? '3px solid #fff' : '2px solid transparent' }} />
              ))}
            </div>
          </div>

          <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '8px 0', cursor: 'pointer' }}>
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span>Activa (si la desactivas, deja de aparecer para reservar; su historial se conserva)</span>
          </label>

          <div style={section}>
            <strong>Días que atiende</strong>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
              {DAYS.map((d) => (
                <button key={d.v} type="button" style={chip(days.includes(d.v))} onClick={() => toggleDay(d.v)}>{d.t}</button>
              ))}
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12, cursor: 'pointer' }}>
              <input type="checkbox" checked={ownHours} onChange={(e) => setOwnHours(e.target.checked)} />
              <span>Tiene un horario distinto al del negocio</span>
            </label>
            {ownHours && (
              <div className={styles.formRow} style={{ marginTop: 8 }}>
                <div className={styles.formGroup}><label>Entra a las</label><input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></div>
                <div className={styles.formGroup}><label>Sale a las</label><input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
              </div>
            )}
            <small style={{ color: '#A0A0A0', display: 'block', marginTop: 6 }}>
              Estos días y horas solo limitan la página pública. Desde la Agenda siempre puedes agendar un turno extra.
            </small>
          </div>

          <div className={styles.modalBtnGroup} style={{ marginTop: 16 }}>
            <button type="button" className={styles.closeBtn} onClick={onClose}>Cerrar</button>
            <button type="submit" className={styles.saveBtn} disabled={saving}>{saving ? 'Guardando…' : 'Guardar cambios'}</button>
          </div>
        </form>

        <div style={section}>
          <strong>Ausencias (vacaciones, incapacidad, permisos)</strong>
          {leaves.length === 0 ? (
            <p style={{ color: '#A0A0A0', fontSize: '0.85rem', margin: '8px 0' }}>No tiene ausencias registradas.</p>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0' }}>
              {leaves.map((l) => (
                <li key={l.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '6px 0', fontSize: '0.85rem' }}>
                  <span>{l.startDate === l.endDate ? l.startDate : `${l.startDate} al ${l.endDate}`} · {l.reason}</span>
                  <button type="button" onClick={() => removeLeave(l)} style={{ background: 'none', border: 'none', color: '#ffb4a8', cursor: 'pointer' }}>Quitar</button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={addLeave} className={styles.formRow} style={{ alignItems: 'flex-end' }}>
            <div className={styles.formGroup}><label>Desde</label><input type="date" value={offFrom} min={today()} onChange={(e) => { setOffFrom(e.target.value); if (offTo < e.target.value) setOffTo(e.target.value) }} required /></div>
            <div className={styles.formGroup}><label>Hasta (incluido)</label><input type="date" value={offTo} min={offFrom} onChange={(e) => setOffTo(e.target.value)} required /></div>
            <div className={styles.formGroup}>
              <label>Motivo</label>
              <select value={offReason} onChange={(e) => setOffReason(e.target.value)}>
                {['Vacaciones', 'Incapacidad', 'Permiso', 'Capacitación', 'Otro'].map((r) => <option key={r}>{r}</option>)}
              </select>
            </div>
            <button type="submit" className={styles.saveBtn} disabled={offBusy}>{offBusy ? '…' : 'Agregar'}</button>
          </form>
        </div>

        <div style={section}>
          <button type="button" onClick={remove} style={{ background: 'none', border: '1px solid rgba(239,68,68,0.5)', color: '#ffb4a8', padding: '8px 14px', borderRadius: 10, cursor: 'pointer' }}>
            Eliminar especialista
          </button>
        </div>
      </div>
    </div>
  )
}

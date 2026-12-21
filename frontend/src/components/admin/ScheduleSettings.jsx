import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import { api } from '../../services/api'
import styles from '../../pages/admin/AdminConfiguracion.module.css'
import { notify } from '../../utils/dialogs'

const toClock = (minutes) => {
  const m = Math.max(0, Math.min(24 * 60, Number(minutes) || 0))
  const h = Math.floor(m / 60)
  return `${String(h === 24 ? 23 : h).padStart(2, '0')}:${String(h === 24 ? 59 : m % 60).padStart(2, '0')}`
}
const fromClock = (value) => {
  const [h, m] = String(value || '0:0').split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

const STEPS = [10, 15, 20, 30, 45, 60]
const NOTICES = [
  { v: 0, t: 'Sin anticipación (hasta el último minuto)' },
  { v: 30, t: '30 minutos antes' },
  { v: 60, t: '1 hora antes' },
  { v: 120, t: '2 horas antes' },
  { v: 240, t: '4 horas antes' },
  { v: 720, t: '12 horas antes' },
  { v: 1440, t: '1 día antes' },
]

// Horario con el que la página pública ofrece horas. Lo que se guarda aquí lo usa el servidor al calcular
// las horas libres y al validar cada reserva.
export default function ScheduleSettings() {
  const [loadError, setLoadError] = useState('')
  const [open, setOpen] = useState('08:00')
  const [close, setClose] = useState('19:00')
  const [step, setStep] = useState(30)
  const [notice, setNotice] = useState(0)
  const [advance, setAdvance] = useState(120)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    let live = true
    api.getSchedule()
      .then((cfg) => {
        if (!live || !cfg) return
        setOpen(toClock(cfg.openMinute))
        setClose(toClock(cfg.closeMinute))
        setStep(cfg.slotStep)
        setNotice(cfg.minNoticeMinutes)
        setAdvance(cfg.maxAdvanceDays)
        setLoadError('')
      })
      .catch((err) => { if (live) setLoadError(err?.message || 'No se pudo cargar el horario actual.') })
    return () => { live = false }
  }, [])

  const touch = (setter) => (e) => {
    setDirty(true)
    setDone(false)
    setter(e.target.value)
  }

  const save = async (e) => {
    e.preventDefault()
    if (saving) return
    const openMinute = fromClock(open)
    const closeMinute = fromClock(close)
    if (closeMinute - openMinute < 30) {
      notify('La hora de cierre debe ser al menos 30 minutos después de la de apertura.')
      return
    }
    const days = Number(advance)
    if (!Number.isInteger(days) || days < 1 || days > 730) {
      notify('Los días de anticipación máxima deben ser un número entre 1 y 730.')
      return
    }
    setSaving(true)
    try {
      await api.updateSchedule({
        openMinute,
        closeMinute,
        slotStep: Number(step),
        minNoticeMinutes: Number(notice),
        maxAdvanceDays: days,
      })
      setDirty(false)
      setDone(true)
    } catch (err) {
      notify(err?.message || 'No se pudo guardar el horario.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} className={styles.configGrid}>
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <div className={styles.iconCircle}><Clock size={18} /></div>
          <div>
            <h3>Horario de reservas</h3>
            <p>Las horas que ofrece la página para agendar. Cada especialista puede tener además sus propios días y horario (en Equipo).</p>
          </div>
        </div>

        <div className={styles.formRow}>
          <div className={styles.formGroup}>
            <label>Abrimos a las</label>
            <input type="time" value={open} onChange={touch(setOpen)} required />
          </div>
          <div className={styles.formGroup}>
            <label>Cerramos a las</label>
            <input type="time" value={close} onChange={touch(setClose)} required />
          </div>
        </div>

        <div className={styles.formRow}>
          <div className={styles.formGroup}>
            <label>Intervalo entre horas ofrecidas</label>
            <select value={step} onChange={touch(setStep)}>
              {STEPS.map((s) => <option key={s} value={s}>Cada {s} minutos</option>)}
            </select>
            <small className={styles.hint}>
              Además de estas horas, la página ofrece siempre la hora justo cuando termina otra cita, para que no queden minutos sueltos.
            </small>
          </div>
          <div className={styles.formGroup}>
            <label>Anticipación mínima para reservar</label>
            <select value={notice} onChange={touch(setNotice)}>
              {NOTICES.map((n) => <option key={n.v} value={n.v}>{n.t}</option>)}
            </select>
          </div>
        </div>

        <div className={styles.formGroup}>
          <label>Hasta cuántos días adelante se puede reservar</label>
          <input type="number" min="1" max="730" value={advance} onChange={touch(setAdvance)} required />
        </div>

        {loadError && <div className={styles.errorBanner}><span>{loadError} No guardes hasta que cargue.</span></div>}
        {done && <div className={styles.successBanner}><span>Horario guardado. Ya lo usa la página de reservas.</span></div>}

        <button type="submit" disabled={saving || !dirty || Boolean(loadError)} className={styles.saveMainBtn} style={{ marginTop: 12 }}>
          {saving ? 'Guardando…' : 'Guardar horario'}
        </button>
      </div>
    </form>
  )
}

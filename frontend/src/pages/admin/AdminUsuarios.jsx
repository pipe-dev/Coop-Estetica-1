import React, { useCallback, useEffect, useState } from 'react'
import { KeyRound, UserPlus, ShieldCheck, Power, Save } from 'lucide-react'
import { api } from '../../services/api'
import { useAdmin } from '../../context/AdminContext'

const ROLES = [
  { value: 'OWNER', label: 'Propietaria' },
  { value: 'ADMIN_SERVICIOS', label: 'Administración de servicios' },
  { value: 'ADMIN_PRODUCTOS', label: 'Administración de productos' },
  { value: 'SPECIALIST', label: 'Especialista' },
]

const card = { background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(212,175,55,0.2)', borderRadius: 14, padding: 18, marginBottom: 16 }
const input = { background: '#111', color: '#fff', border: '1px solid rgba(255,255,255,0.18)', borderRadius: 8, padding: '9px 11px', fontSize: '0.9rem', width: '100%', boxSizing: 'border-box' }
const label = { fontSize: '0.75rem', color: '#bbb', display: 'block', marginBottom: 4 }
const btn = { background: '#D4AF37', color: '#111', border: 'none', borderRadius: 8, padding: '9px 14px', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }
const btnGhost = { ...btn, background: 'transparent', color: '#D4AF37', border: '1px solid rgba(212,175,55,0.5)' }

export default function AdminUsuarios() {
  const { teamMembers = [], currentUserRole } = useAdmin()
  const canManage = currentUserRole === 'OWNER' || currentUserRole === 'ADMIN_SERVICIOS'
  const roleOptions = ROLES.filter(r => currentUserRole === 'OWNER' || r.value !== 'OWNER')
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ name: '', role: 'SPECIALIST', teamMemberId: '', pin: '' })
  const [pinEdit, setPinEdit] = useState({}) // id -> nuevo PIN

  const load = useCallback(async () => {
    try {
      setUsers(await api.getUsers())
      setError('')
    } catch (e) {
      setError(e?.message || 'No se pudo cargar la lista.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { if (canManage) load() }, [canManage, load])

  if (!canManage) {
    return <div style={{ color: '#fff', padding: 24 }}>No tienes permiso para administrar usuarios.</div>
  }

  const run = async (action, okMessage) => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(okMessage)
      await load()
    } catch (e) {
      setError(e?.message || 'No se pudo completar la acción.')
    } finally {
      setBusy(false)
    }
  }

  const submitNew = (e) => {
    e.preventDefault()
    if (!/^\d{6}$/.test(form.pin)) { setError('El PIN debe tener exactamente 6 números.'); return }
    run(async () => {
      await api.createUser({
        name: form.name,
        role: form.role,
        pin: form.pin,
        ...(form.role === 'SPECIALIST' ? { teamMemberId: form.teamMemberId } : {}),
      })
      setForm({ name: '', role: form.role, teamMemberId: '', pin: '' })
    }, 'Usuario creado. Esa persona ya entra con su PIN personal.')
  }

  const saveNewPin = (user) => {
    const pin = pinEdit[user.id] || ''
    if (!/^\d{6}$/.test(pin)) { setError('El PIN nuevo debe tener exactamente 6 números.'); return }
    run(async () => {
      await api.updateUser(user.id, { pin })
      setPinEdit(prev => ({ ...prev, [user.id]: '' }))
    }, `Nuevo PIN guardado para ${user.name}. Si estaba conectada, deberá entrar de nuevo.`)
  }

  const toggleActive = (user) =>
    run(() => api.updateUser(user.id, { active: !user.active }),
      user.active ? `${user.name} quedó desactivada: ya no puede entrar.` : `${user.name} quedó activa.`)

  return (
    <div style={{ color: '#fff', maxWidth: 900 }}>
      <div style={{ ...card, display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <ShieldCheck size={22} color="#D4AF37" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ fontSize: '0.88rem', lineHeight: 1.5, color: '#ddd' }}>
          Cada persona entra con su <strong>PIN personal de 6 números</strong>. Así el historial muestra quién hizo cada cosa.
          Cuando un rol ya tiene personas con PIN propio, el PIN compartido de ese rol deja de abrir.
          El PIN nunca se guarda en claro: ni tú ni nadie puede verlo después, solo cambiarlo.
        </div>
      </div>

      {error && <div style={{ ...card, borderColor: '#c0392b', color: '#ffb4a8' }}>{error}</div>}
      {notice && <div style={{ ...card, borderColor: '#27ae60', color: '#a8f0c4' }}>{notice}</div>}

      <form onSubmit={submitNew} style={card}>
        <h3 style={{ margin: '0 0 12px', display: 'flex', alignItems: 'center', gap: 8, fontSize: '1rem' }}>
          <UserPlus size={18} color="#D4AF37" /> Nueva persona con PIN propio
        </h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <div>
            <label style={label}>Nombre</label>
            <input style={input} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} maxLength={80} required />
          </div>
          <div>
            <label style={label}>Qué puede hacer</label>
            <select style={input} value={form.role} onChange={e => setForm({ ...form, role: e.target.value, teamMemberId: '' })}>
              {roleOptions.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </div>
          {form.role === 'SPECIALIST' && (
            <div>
              <label style={label}>Quién del equipo es</label>
              <select style={input} value={form.teamMemberId} onChange={e => setForm({ ...form, teamMemberId: e.target.value })} required>
                <option value="">Elige…</option>
                {teamMembers.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
          )}
          <div>
            <label style={label}>PIN (6 números)</label>
            <input
              style={input} type="password" inputMode="numeric" autoComplete="new-password" maxLength={6}
              value={form.pin} onChange={e => setForm({ ...form, pin: e.target.value.replace(/\D/g, '') })} required
            />
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <button type="submit" style={btn} disabled={busy}><UserPlus size={15} /> Crear usuario</button>
        </div>
      </form>

      <div style={card}>
        <h3 style={{ margin: '0 0 12px', fontSize: '1rem' }}>Personas con acceso</h3>
        {loading && <div style={{ color: '#aaa' }}>Cargando…</div>}
        {!loading && users.length === 0 && (
          <div style={{ color: '#aaa', fontSize: '0.9rem' }}>Aún no hay personas con PIN propio. Mientras tanto siguen abriendo el PIN Maestro y los PIN compartidos.</div>
        )}
        {users.filter(u => currentUserRole === 'OWNER' || u.role !== 'OWNER').map(user => (
          <div key={user.id} style={{ borderTop: '1px solid rgba(255,255,255,0.08)', padding: '12px 0', opacity: user.active ? 1 : 0.55 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
              <div>
                <strong>{user.name}</strong>{' '}
                <span style={{ color: '#D4AF37', fontSize: '0.8rem' }}>· {user.roleName}</span>
                {user.teamMemberName && <span style={{ color: '#bbb', fontSize: '0.8rem' }}> · {user.teamMemberName}</span>}
                <div style={{ fontSize: '0.75rem', color: '#999' }}>
                  {user.active ? 'Activa' : 'Desactivada'} · último ingreso: {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString('es-CO', { timeZone: 'America/Bogota' }) : 'nunca'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  style={{ ...input, width: 130 }} type="password" inputMode="numeric" autoComplete="new-password" maxLength={6}
                  placeholder="PIN nuevo" value={pinEdit[user.id] || ''}
                  onChange={e => setPinEdit(prev => ({ ...prev, [user.id]: e.target.value.replace(/\D/g, '') }))}
                />
                <button type="button" style={btnGhost} disabled={busy} onClick={() => saveNewPin(user)}><KeyRound size={14} /> Cambiar PIN</button>
                <button type="button" style={btnGhost} disabled={busy} onClick={() => toggleActive(user)}>
                  <Power size={14} /> {user.active ? 'Desactivar' : 'Activar'}
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div style={{ fontSize: '0.75rem', color: '#888', display: 'flex', alignItems: 'center', gap: 6 }}>
        <Save size={12} /> Todo cambio queda en el Historial.
      </div>
    </div>
  )
}

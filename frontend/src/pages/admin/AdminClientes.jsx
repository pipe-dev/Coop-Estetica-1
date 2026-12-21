import React, { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import { Users, Phone, Plus, Search, Calendar, DollarSign, FileText, Star, Clock, UserPlus, ExternalLink, Download, Edit2, Trash2 } from 'lucide-react'
import { FaWhatsapp } from 'react-icons/fa6'
import { useAdmin } from '../../context/AdminContext'
import api from '../../services/api'
import { exportClientsDirectory } from '../../utils/exportUtils'
import { getLocalDateString } from '../../utils/currencyUtils'
import styles from './AdminClientes.module.css'
import { backdropClose } from '../../utils/backdropClose'
import { notify, confirmDialog } from '../../utils/dialogs'

export default function AdminClientes() {
  const { clients, appointments, addClient, updateClient, deleteClient } = useAdmin()
  const [searchTerm, setSearchTerm] = useState('')
  const [remoteSearchClients, setRemoteSearchClients] = useState(null)
  const [selectedClientForHistory, setSelectedClientForHistory] = useState(null)
  
  // Add / Edit client modal
  const [showAddModal, setShowAddModal] = useState(false)
  const [editingClient, setEditingClient] = useState(null)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [notes, setNotes] = useState('')

  const todayStr = getLocalDateString()

  // Debounced backend search so directories > 300 clients remain fully searchable
  useEffect(() => {
    const q = searchTerm.trim()
    if (!q) {
      setRemoteSearchClients(null)
      return
    }
    const timer = setTimeout(async () => {
      try {
        const res = await api.getClients(q, 300)
        if (Array.isArray(res)) {
          setRemoteSearchClients(res)
        }
      } catch (e) {}
    }, 300)
    return () => clearTimeout(timer)
  }, [searchTerm])

  const sourceClients = searchTerm.trim() && Array.isArray(remoteSearchClients)
    ? remoteSearchClients
    : clients

  // Calculate stats for each client
  const enrichedClients = sourceClients.map(client => {
    const backendApps = Array.isArray(client.appointments) ? client.appointments : []
    const localApps = appointments.filter(a => 
      (a.clientName && client.name && a.clientName.toLowerCase() === client.name.toLowerCase()) || 
      (a.clientPhone && client.phone && a.clientPhone.replace(/\D/g, '') === client.phone.replace(/\D/g, ''))
    )
    const appMap = new Map()
    ;[...backendApps, ...localApps].forEach(a => { if (a?.id) appMap.set(a.id, a) })
    const clientApps = Array.from(appMap.values())

    const completedApps = clientApps.filter(a => a.status === 'Pagada')
    const totalSpent = completedApps.reduce((acc, a) => acc + (a.price || 0), 0)
    
    const sortedApps = [...clientApps].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    const lastVisit = sortedApps[0]?.date || (client.registeredAt ? String(client.registeredAt).slice(0, 10) : 'Sin visitas')

    return {
      ...client,
      totalVisits: clientApps.length,
      completedVisits: completedApps.length,
      totalSpent,
      lastVisit,
      appointmentHistory: sortedApps
    }
  })

  // Filter clients
  const filteredClients = enrichedClients.filter(c => {
    const term = searchTerm.trim().toLowerCase()
    if (!term) return true
    return (c.name && c.name.toLowerCase().includes(term)) ||
      (c.phone && c.phone.includes(term)) ||
      (c.notes && c.notes.toLowerCase().includes(term))
  })

  const openAddClientModal = () => {
    setEditingClient(null)
    setName('')
    setPhone('')
    setEmail('')
    setNotes('')
    setShowAddModal(true)
  }

  const openEditClientModal = (client) => {
    setEditingClient(client)
    setName(client.name || '')
    setPhone(client.phone || '')
    setEmail(client.email || '')
    setNotes(client.notes || '')
    setShowAddModal(true)
  }

  const handleDeleteClient = async (client) => {
    if (!await confirmDialog(`¿Estás segura de eliminar a "${client.name}" del directorio CRM?`)) return
    try {
      await deleteClient(client.id)
      if (remoteSearchClients) {
        setRemoteSearchClients(prev => (prev || []).filter(c => c.id !== client.id))
      }
    } catch (err) {
      notify(err?.message || 'Error al eliminar clienta.')
    }
  }

  const handleAddSubmit = async (e) => {
    e.preventDefault()
    if (!name.trim() || !phone.trim()) {
      notify('El nombre y teléfono de la clienta son obligatorios.')
      return
    }

    try {
      if (editingClient) {
        const updated = await updateClient(editingClient.id, {
          name: name.trim(),
          phone: phone.trim(),
          email: email.trim(),
          notes: notes.trim()
        })
        if (remoteSearchClients && updated) {
          setRemoteSearchClients(prev => (prev || []).map(c => c.id === editingClient.id ? { ...c, ...updated } : c))
        }
      } else {
        await addClient({
          name: name.trim(),
          phone: phone.trim(),
          email: email.trim() || '',
          notes: notes.trim() || '',
          registeredAt: todayStr
        })
      }

      setEditingClient(null)
      setName('')
      setPhone('')
      setEmail('')
      setNotes('')
      setShowAddModal(false)
    } catch (err) {
      notify(err?.message || 'Error al guardar ficha de la clienta.')
    }
  }

  return (
    <div className={styles.container}>
      {/* HEADER */}
      <div className={styles.header}>
        <p className={styles.subtitle}>Gestión de clientes, historial de visitas, llamadas directas y contacto por WhatsApp</p>

        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.exportBtn}
            onClick={() => exportClientsDirectory(clients, appointments)}
            title="Descargar directorio completo de clientas en Excel / CSV"
          >
            <Download size={15} />
            <span>Exportar Clientas</span>
          </button>

          <button className={styles.addBtn} onClick={openAddClientModal}>
            <UserPlus size={16} />
            <span>Registrar Nueva Clienta</span>
          </button>
        </div>
      </div>

      {/* SEARCH BAR */}
      <div className={styles.searchRow}>
        <div className={styles.searchBox}>
          <Search size={18} className={styles.searchIcon} />
          <input
            type="text"
            placeholder="Buscar por nombre, teléfono o notas clínicas..."
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
          />
        </div>
        <span className={styles.totalBadge}>{filteredClients.length} Clientas Registradas</span>
      </div>

      {/* CLIENTS GRID */}
      <div className={styles.clientsGrid}>
        {filteredClients.length === 0 ? (
          <div className={styles.emptyState}>
            <Users size={40} className={styles.emptyIcon} />
            <p>No se encontraron clientas con el criterio de búsqueda.</p>
          </div>
        ) : (
          filteredClients.map(client => {
            // Clean phone for WhatsApp (+57 Colombia prefix)
            const cleanPhoneDigits = client.phone.replace(/\D/g, '')
            const fullPhoneCO = cleanPhoneDigits.startsWith('57') ? cleanPhoneDigits : `57${cleanPhoneDigits}`
            const waMessage = encodeURIComponent(`Hola ${client.name}, te saludamos de Catheryne Ríos Estética. ¡Esperamos que estés teniendo un excelente día! 🌸`)
            const waUrl = `https://wa.me/${fullPhoneCO}?text=${waMessage}`
            const telUrl = `tel:+${fullPhoneCO}`

            return (
              <motion.div
                key={client.id}
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                className={styles.clientCard}
              >
                {/* CARD HEADER */}
                <div className={styles.cardHeader}>
                  <div className={styles.avatarCircle}>
                    {client.name.charAt(0).toUpperCase()}
                  </div>

                  <div className={styles.clientTitleInfo}>
                    <div className={styles.nameRow}>
                      <h3>{client.name}</h3>
                      {client.totalSpent >= 200000 && (
                        <span className={styles.vipBadge}>
                          <Star size={11} />
                          <span>VIP</span>
                        </span>
                      )}
                    </div>
                    <span className={styles.phoneText}>📞 {client.phone}</span>
                  </div>
                </div>

                {/* STATS ROW */}
                <div className={styles.statsRow}>
                  <div className={styles.statBox}>
                    <span className={styles.statLabel}>Visitas</span>
                    <span className={styles.statVal}>{client.completedVisits} citas</span>
                  </div>

                  <div className={styles.statBox}>
                    <span className={styles.statLabel}>Total Invertido</span>
                    <span className={styles.statValGold}>${client.totalSpent.toLocaleString()} COP</span>
                  </div>

                  <div className={styles.statBox}>
                    <span className={styles.statLabel}>Última Visita</span>
                    <span className={styles.statVal}>{client.lastVisit}</span>
                  </div>
                </div>

                {/* NOTES BOX */}
                {client.notes && (
                  <div className={styles.notesBox}>
                    <FileText size={13} className={styles.notesIcon} />
                    <span>{client.notes}</span>
                  </div>
                )}

                {/* DIRECT ACTION BUTTONS (LLAMAR & WHATSAPP) */}
                <div className={styles.cardActions}>
                  <a
                    href={telUrl}
                    className={styles.callBtn}
                    title={`Llamar directamente a ${client.name}`}
                  >
                    <Phone size={15} />
                    <span>Llamar</span>
                  </a>

                  <a
                    href={waUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.waBtn}
                    title={`Enviar WhatsApp directo a ${client.name}`}
                  >
                    <FaWhatsapp size={15} />
                    <span>WhatsApp</span>
                  </a>

                  <button
                    className={styles.historyBtn}
                    onClick={() => setSelectedClientForHistory(client)}
                    title="Ver expediente e historial de citas"
                  >
                    <Clock size={15} />
                    <span>Historial</span>
                  </button>

                  <button
                    type="button"
                    className={styles.historyBtn}
                    onClick={() => openEditClientModal(client)}
                    title="Editar datos de la clienta"
                    style={{ borderColor: 'rgba(212, 175, 55, 0.35)', color: '#D4AF37' }}
                  >
                    <Edit2 size={14} />
                  </button>

                  <button
                    type="button"
                    className={styles.historyBtn}
                    onClick={() => handleDeleteClient(client)}
                    title="Eliminar ficha del directorio"
                    style={{ borderColor: 'rgba(239, 68, 68, 0.35)', color: '#EF4444' }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </motion.div>
            )
          })
        )}
      </div>

      {/* ADD / EDIT CLIENT MODAL */}
      {showAddModal && (
        <div className={styles.modalOverlay} {...backdropClose(() => setShowAddModal(false))}>
          <div className={styles.modalCard} onClick={e => e.stopPropagation()}>
            <h3>{editingClient ? `Editar Clienta: ${editingClient.name}` : 'Registrar Nueva Clienta'}</h3>
            
            <form onSubmit={handleAddSubmit} className={styles.modalForm}>
              <div className={styles.formGroup}>
                <label>Nombre Completo de la Clienta</label>
                <input
                  type="text"
                  placeholder="Ej. Ana María Suárez"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  required
                />
              </div>

              <div className={styles.formGroup}>
                <label>Teléfono WhatsApp</label>
                <input
                  type="text"
                  placeholder="Ej. 3001234567"
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  required
                />
              </div>

              <div className={styles.formGroup}>
                <label>Correo Electrónico (Opcional)</label>
                <input
                  type="email"
                  pattern="[^\s@]+@[^\s@]+\.[^\s@]+"
                  title="Escribe el correo completo, por ejemplo anamaria@gmail.com"
                  placeholder="Ej. anamaria@email.com"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                />
              </div>

              <div className={styles.formGroup}>
                <label>Notas Clínicas / Preferencias de Piel y Tratamiento</label>
                <textarea
                  placeholder="Ej. Piel sensible, prefiere tonos claros en uñas, alérgica a fragancias fuertes."
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  rows={3}
                />
              </div>

              <div className={styles.modalBtnGroup}>
                <button type="button" className={styles.cancelBtn} onClick={() => setShowAddModal(false)}>
                  Cancelar
                </button>
                <button type="submit" className={styles.submitBtn}>
                  Guardar Clienta
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CLIENT HISTORY EXPEDIENT MODAL */}
      {selectedClientForHistory && (
        <div className={styles.modalOverlay} {...backdropClose(() => setSelectedClientForHistory(null))}>
          <div className={styles.modalCard} onClick={e => e.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div>
                <h3>Expediente de {selectedClientForHistory.name}</h3>
                <p className={styles.modalSub}>📞 {selectedClientForHistory.phone} • Total Invertido: ${selectedClientForHistory.totalSpent.toLocaleString()} COP</p>
              </div>
            </div>

            <div className={styles.expedientSection}>
              <h4>Historial de Citas & Servicios ({selectedClientForHistory.appointmentHistory.length})</h4>

              {selectedClientForHistory.appointmentHistory.length === 0 ? (
                <p className={styles.noHistoryText}>No registra citas previas agendadas en el sistema.</p>
              ) : (
                <div className={styles.historyList}>
                  {selectedClientForHistory.appointmentHistory.map(app => (
                    <div key={app.id} className={styles.historyItem}>
                      <div className={styles.historyItemHeader}>
                        <span className={styles.historyService}>{app.serviceName}</span>
                        <span className={styles.historyPrice}>${(app.price || 0).toLocaleString()} COP</span>
                      </div>
                      <div className={styles.historyMeta}>
                        <span>📅 {app.date} • ⏰ {app.time}</span>
                        <span>👩‍🎨 {app.specialistName}</span>
                        <span className={styles.historyStatus}>{app.status}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className={styles.modalBtnGroup}>
              <button className={styles.closeBtn} onClick={() => setSelectedClientForHistory(null)}>
                Cerrar Expediente
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

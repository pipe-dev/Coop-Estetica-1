import { useCallback, useEffect, useState } from 'react'
import { useAdmin } from '../../context/AdminContext'
import { api } from '../../services/api'
import { backdropClose } from '../../utils/backdropClose'
import { notify, promptDialog } from '../../utils/dialogs'
import styles from '../../pages/admin/AdminProductos.module.css'

const when = (iso) => {
  try {
    return new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

/** Últimas ventas de productos. Anular una venta devuelve el producto al inventario y deja el contra-asiento en caja. */
export default function ProductSalesModal({ onClose }) {
  const { refreshData } = useAdmin()
  const [sales, setSales] = useState(null)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState('')

  const load = useCallback(async () => {
    try {
      const rows = await api.getProductSales()
      setSales(Array.isArray(rows) ? rows : [])
      setError('')
    } catch (err) {
      setError(err?.message || 'No se pudieron cargar las ventas.')
    }
  }, [])

  useEffect(() => { load() }, [load])

  const voidSale = async (sale) => {
    if (busyId) return
    const reason = await promptDialog(`¿Por qué se anula la venta de "${sale.description}"? El producto vuelve al inventario.`)
    if (!reason || !reason.trim()) return
    setBusyId(sale.id)
    try {
      await api.voidProductSale(sale.id, reason.trim())
      notify('Venta anulada. El producto volvió al inventario.')
      await Promise.all([load(), refreshData?.()])
    } catch (err) {
      notify(err?.message || 'No se pudo anular la venta.')
    } finally {
      setBusyId('')
    }
  }

  return (
    <div className={styles.modalOverlay} {...backdropClose(onClose)}>
      <div className={styles.modalCard} onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640, maxHeight: '88vh', overflowY: 'auto' }}>
        <h3>Ventas recientes de productos</h3>
        <p style={{ color: '#A0A0A0', fontSize: '0.85rem', margin: '4px 0 12px' }}>
          Si una venta se registró mal, anúlala aquí: el producto vuelve al inventario y la anulación queda registrada con tu nombre.
          Si se pagó en efectivo, hace falta un turno de caja abierto.
        </p>

        {error && <p style={{ color: '#ffb4a8' }}>{error}</p>}
        {sales === null && !error && <p>Cargando…</p>}
        {sales && sales.length === 0 && <p style={{ color: '#A0A0A0' }}>Todavía no hay ventas de productos.</p>}

        {sales && sales.length > 0 && (
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {sales.map((s) => (
              <li key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.08)', opacity: s.voided ? 0.5 : 1 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: '0.9rem', wordBreak: 'break-word' }}>{s.description}</div>
                  <div style={{ color: '#A0A0A0', fontSize: '0.78rem' }}>
                    {when(s.date)} · {s.paymentMethod} · ${Number(s.amount).toLocaleString()} COP{s.createdBy ? ` · ${s.createdBy}` : ''}
                  </div>
                </div>
                {s.voided ? (
                  <span style={{ color: '#A0A0A0', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>Anulada</span>
                ) : (
                  <button type="button" className={styles.cancelBtn} disabled={Boolean(busyId)} onClick={() => voidSale(s)} style={{ whiteSpace: 'nowrap' }}>
                    {busyId === s.id ? '…' : 'Anular'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className={styles.modalBtnGroup} style={{ marginTop: 14 }}>
          <button type="button" className={styles.cancelBtn} onClick={onClose}>Cerrar</button>
        </div>
      </div>
    </div>
  )
}

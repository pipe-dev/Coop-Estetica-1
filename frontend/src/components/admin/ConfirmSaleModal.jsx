import React, { useState } from 'react'
import { motion } from 'framer-motion'
import { CheckCircle2, DollarSign, Calculator, AlertTriangle, CreditCard, Banknote, Smartphone, Share2, Printer, Check, ArrowRight } from 'lucide-react'
import { FaWhatsapp } from 'react-icons/fa6'
import { formatCOPInput, parseCOPInput, getLocalDateString } from '../../utils/currencyUtils'
import { useAdmin } from '../../context/AdminContext'
import styles from './ConfirmSaleModal.module.css'
import { backdropClose } from '../../utils/backdropClose'
import { notify } from '../../utils/dialogs'

export default function ConfirmSaleModal({ appointment, onClose, onConfirm }) {
  const { currentUserRole } = useAdmin()
  const totalPrice = appointment?.price || 0
  const [paymentMethod, setPaymentMethod] = useState('Efectivo')
  const [cashReceived, setCashReceived] = useState(formatCOPInput(totalPrice))
  const [notes, setNotes] = useState('')
  const [saleCompletedData, setSaleCompletedData] = useState(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  // Comisión Flexible de la Especialista
  const defaultRate = appointment?.commissionRate !== undefined 
    ? appointment.commissionRate 
    : (appointment?.specialistRate || 40)
  
  const [commissionMode, setCommissionMode] = useState('percent') // 'percent' | 'amount'
  const [commissionRate, setCommissionRate] = useState(String(defaultRate))
  const [commissionAmount, setCommissionAmount] = useState(
    formatCOPInput(Math.round((totalPrice * defaultRate) / 100))
  )
  // PIN Maestro requerido solo cuando la dueña (OWNER) modifica la comisión manualmente
  const [ownerPin, setOwnerPin] = useState('')
  const [showOwnerPin, setShowOwnerPin] = useState(false)

  const defaultSupply = appointment?.supplyCost !== undefined && appointment?.supplyCost !== null
    ? appointment.supplyCost
    : (appointment?.service?.supplyCost || 0)
  const [supplyCost, setSupplyCost] = useState(formatCOPInput(defaultSupply))

  if (!appointment) return null
  const parsedSupplyCost = parseCOPInput(supplyCost) || 0

  const parsedCommAmount = parseCOPInput(commissionAmount)
  const esteticaGross = Math.max(0, totalPrice - parsedCommAmount)
  const esteticaMargin = Math.max(0, esteticaGross - parsedSupplyCost)

  const handleRateChange = (newRateStr) => {
    setCommissionRate(newRateStr)
    const r = parseFloat(newRateStr) || 0
    setCommissionAmount(formatCOPInput(Math.round((totalPrice * r) / 100)))
  }

  const handleAmountChange = (newAmtStr) => {
    setCommissionAmount(formatCOPInput(newAmtStr))
    const amt = parseCOPInput(newAmtStr)
    const calcRate = totalPrice > 0 ? Number(((amt / totalPrice) * 100).toFixed(1)) : 0
    setCommissionRate(String(calcRate))
  }

  const handleSelectQuickChip = (pct) => {
    handleRateChange(String(pct))
    setCommissionMode('percent')
  }

  const receivedVal = parseCOPInput(cashReceived)
  const changeToGive = receivedVal - totalPrice

  const handleQuickAddCash = (amountToAdd) => {
    if (amountToAdd === 'exact') {
      setCashReceived(formatCOPInput(totalPrice))
    } else {
      const curr = parseCOPInput(cashReceived)
      setCashReceived(formatCOPInput(curr + amountToAdd))
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (isSubmitting) return

    if (paymentMethod === 'Efectivo' && receivedVal < totalPrice) {
      notify(`Monto recibido insuficiente. Faltan $${(totalPrice - receivedVal).toLocaleString()} COP para completar el pago.`)
      return
    }

    const parsedRate = parseFloat(commissionRate) || 0
    if (parsedRate < 0 || parsedRate > 100 || parsedCommAmount < 0 || parsedCommAmount > totalPrice) {
      notify(`La comisión ($${parsedCommAmount.toLocaleString()} COP / ${parsedRate}%) no puede superar el valor total cobrado ($${totalPrice.toLocaleString()} COP).`)
      return
    }

    // Si la comisión se desvió del porcentaje por defecto, solo la Dueña (OWNER) puede hacerlo y debe validar su PIN Maestro.
    const defaultComm = Math.round((totalPrice * defaultRate) / 100)
    const isCommissionOverride = parsedCommAmount !== defaultComm || parsedRate !== defaultRate
    if (isCommissionOverride && !ownerPin.trim()) {
      setShowOwnerPin(true)
      notify('Cambiaste la comisión de esta cita. Para guardarla escribe el PIN Maestro.')
      return
    }

    const receiptNo = `REC-${Date.now().toString().slice(-6)}`

    setIsSubmitting(true)
    try {
      // Wait for PostgreSQL transaction confirmation before displaying digital receipt
      await onConfirm({
        appointmentId: appointment.id,
        paymentMethod,
        totalPrice,
        cashReceived: paymentMethod === 'Efectivo' ? receivedVal : totalPrice,
        changeToGive: paymentMethod === 'Efectivo' ? Math.max(0, changeToGive) : 0,
        notes,
        receiptNo,
        commissionRate: parsedRate,
        commissionAmount: parsedCommAmount,
        supplyCost: parsedSupplyCost,
        aestheticAmount: esteticaGross,
        ...(isCommissionOverride ? { ownerPin: ownerPin.trim() } : {}),
      })

      // Advance to Step 2: Digital Receipt & WhatsApp Dispatch
      setSaleCompletedData({
        receiptNo,
        paymentMethod,
        totalPrice,
        notes,
        commissionRate: parsedRate,
        commissionAmount: parsedCommAmount,
        supplyCost: parsedSupplyCost,
        aestheticAmount: esteticaGross,
        date: getLocalDateString(),
        time: new Date().toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit' })
      })
    } catch (err) {
      notify(err?.message || 'No se pudo registrar el cobro en Caja. Verifica tu conexión e intenta nuevamente.')
    } finally {
      setIsSubmitting(false)
    }
  }

  // Generates clean WhatsApp formatted message link
  const getWhatsAppLink = () => {
    if (!saleCompletedData) return '#'
    const rawPhone = (appointment.clientPhone || '').replace(/\D/g, '')
    const fullPhone = rawPhone.length === 10 ? `57${rawPhone}` : rawPhone

    const message = `✨ *COMPROBANTE OFICIAL DE PAGO* ✨
🏢 *Catheryne Ríos Estética*
──────────────────────────
🧾 *Recibo N°:* ${saleCompletedData.receiptNo}
👤 *Clienta:* ${appointment.clientName}
💆 *Servicio:* ${appointment.serviceName}
👩‍⚕️ *Especialista:* ${appointment.specialistName}
💰 *Total Pagado:* $${saleCompletedData.totalPrice.toLocaleString()} COP
💳 *Medio de Pago:* ${saleCompletedData.paymentMethod}
🗓️ *Fecha:* ${saleCompletedData.date} • ${saleCompletedData.time}
──────────────────────────
¡Muchas gracias por tu visita y confianza! 💖
Esperamos verte pronto para seguir realzando tu belleza y bienestar.`

    const encoded = encodeURIComponent(message)
    return fullPhone ? `https://wa.me/${fullPhone}?text=${encoded}` : `https://api.whatsapp.com/send?text=${encoded}`
  }

  return (
    <div className={styles.modalOverlay} {...backdropClose(onClose)}>
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 20 }}
        className={styles.modalCard}
        onClick={e => e.stopPropagation()}
      >
        {/* STEP 1: PAYMENT FORM & CASH CALCULATOR */}
        {!saleCompletedData ? (
          <>
            <div className={styles.modalHeader}>
              <div className={styles.iconCircle}>
                <Calculator size={20} />
              </div>
              <div>
                <h3>Confirmar Cobro de Venta</h3>
                <p className={styles.clientSub}>{appointment.clientName} • {appointment.serviceName}</p>
              </div>
            </div>

            <div className={styles.totalDisplayBox}>
              <span className={styles.totalLabel}>Total a cobrar</span>
              <span className={styles.totalAmount}>${totalPrice.toLocaleString()} <small>COP</small></span>
            </div>

            <form onSubmit={handleSubmit} className={styles.modalForm}>
              {/* PAYMENT METHOD */}
              <div className={styles.formGroup}>
                <label>Método de Pago</label>
                <div className={styles.paymentMethodGrid}>
                  <button
                    type="button"
                    className={`${styles.methodBtn} ${paymentMethod === 'Efectivo' ? styles.activeMethod : ''}`}
                    onClick={() => setPaymentMethod('Efectivo')}
                  >
                    <Banknote size={18} />
                    <span>Efectivo</span>
                  </button>

                  <button
                    type="button"
                    className={`${styles.methodBtn} ${paymentMethod === 'Nequi' ? styles.activeMethod : ''}`}
                    onClick={() => setPaymentMethod('Nequi')}
                  >
                    <Smartphone size={18} />
                    <span>Nequi / Daviplata</span>
                  </button>

                  <button
                    type="button"
                    className={`${styles.methodBtn} ${paymentMethod === 'Tarjeta' ? styles.activeMethod : ''}`}
                    onClick={() => setPaymentMethod('Tarjeta')}
                  >
                    <CreditCard size={18} />
                    <span>Tarjeta</span>
                  </button>
                </div>
              </div>

              {/* CASH RECEIVED & CHANGE CALCULATOR */}
              {paymentMethod === 'Efectivo' && (
                <div className={styles.cashCalculatorSection}>
                  <div className={styles.formGroup}>
                    <label>Efectivo recibido ($ COP)</label>
                    <input
                      type="text"
                      className={styles.cashInput}
                      placeholder="0"
                      value={cashReceived}
                      onChange={e => setCashReceived(formatCOPInput(e.target.value))}
                      autoFocus
                      required
                    />
                  </div>

                  {/* QUICK CASH BUTTONS */}
                  <div className={styles.quickCashRow}>
                    <button type="button" onClick={() => handleQuickAddCash('exact')} className={styles.quickCashBtn}>
                      Exacto
                    </button>
                    <button type="button" onClick={() => handleQuickAddCash(50000)} className={styles.quickCashBtn}>
                      +$50.000
                    </button>
                    <button type="button" onClick={() => handleQuickAddCash(100000)} className={styles.quickCashBtn}>
                      +$100.000
                    </button>
                    <button type="button" onClick={() => handleQuickAddCash(200000)} className={styles.quickCashBtn}>
                      +$200.000
                    </button>
                  </div>

                  {/* LIVE CHANGE BANNER */}
                  <div className={`${styles.changeBanner} ${changeToGive >= 0 ? styles.changePositive : styles.changeNegative}`}>
                    {changeToGive >= 0 ? (
                      <>
                        <CheckCircle2 size={18} />
                        <div className={styles.changeInfoGroup}>
                          <span className={styles.changeTitle}>Vueltos a entregar:</span>
                          <span className={styles.changeAmount}>${changeToGive.toLocaleString()} COP</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <AlertTriangle size={18} />
                        <div className={styles.changeInfoGroup}>
                          <span className={styles.changeTitle}>Faltan:</span>
                          <span className={styles.changeAmount}>${Math.abs(changeToGive).toLocaleString()} COP</span>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}

              {/* FLEXIBLE COMMISSION SECTION */}
              <div className={styles.commissionSection}>
                <div className={styles.commissionHeader}>
                  <span className={styles.commissionTitle}>
                    ✂️ Comisión: <strong>{appointment.specialistName || 'Especialista'}</strong>
                  </span>
                  <div className={styles.modeToggleGroup}>
                    <button
                      type="button"
                      className={`${styles.modeToggleBtn} ${commissionMode === 'percent' ? styles.activeModeBtn : ''}`}
                      onClick={() => setCommissionMode('percent')}
                    >
                      % Porcentaje
                    </button>
                    <button
                      type="button"
                      className={`${styles.modeToggleBtn} ${commissionMode === 'amount' ? styles.activeModeBtn : ''}`}
                      onClick={() => setCommissionMode('amount')}
                    >
                      $ Valor Fijo
                    </button>
                  </div>
                </div>

                {/* QUICK PERCENTAGE CHIPS */}
                <div className={styles.commissionChipsRow}>
                  {[30, 35, 40, 45, 50].map(pct => (
                    <button
                      key={pct}
                      type="button"
                      className={`${styles.commChip} ${commissionRate === String(pct) ? styles.activeChip : ''}`}
                      onClick={() => handleSelectQuickChip(pct)}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>

                {/* INPUT FIELD ACCORDING TO MODE */}
                <div className={styles.commissionInputRow}>
                  {commissionMode === 'percent' ? (
                    <div style={{ flex: 1 }}>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.5"
                        value={commissionRate}
                        onChange={e => handleRateChange(e.target.value)}
                        placeholder="Porcentaje de comisión (0-100)"
                        style={{ width: '100%' }}
                      />
                    </div>
                  ) : (
                    <div style={{ flex: 1 }}>
                      <input
                        type="text"
                        value={commissionAmount}
                        onChange={e => handleAmountChange(e.target.value)}
                        placeholder="Valor fijo en pesos ($ COP)"
                        style={{ width: '100%' }}
                      />
                    </div>
                  )}
                </div>

                {/* LIVE EARNINGS / MARGIN BANNER */}
                <div className={styles.liveMarginBanner}>
                  <div>
                    👩‍⚕️ Ganancia ({commissionRate}%):{' '}
                    <span className={styles.specialistEarning}>${parsedCommAmount.toLocaleString()} COP</span>
                  </div>
                  {parsedSupplyCost > 0 && (
                    <div>
                      💅 Insumos:{' '}
                      <span style={{ color: '#F59E0B', fontWeight: 700 }}>${parsedSupplyCost.toLocaleString()} COP</span>
                    </div>
                  )}
                  <div>
                    🏢 Estética (Neto):{' '}
                    <span className={styles.esteticaMargin}>${esteticaMargin.toLocaleString()} COP</span>
                  </div>
                </div>
              </div>

              {/* COSTO DE INSUMOS DEDUCIBLE */}
              <div className={styles.formGroup} style={{ marginTop: '10px' }}>
                <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>💅 Costo de Insumos ($ COP)</span>
                  <span style={{ fontSize: '0.72rem', color: '#F59E0B' }}>Deducible en liquidación</span>
                </label>
                <input
                  type="text"
                  placeholder="Ej. 2.000 (Opcional)"
                  value={supplyCost}
                  onChange={e => setSupplyCost(formatCOPInput(e.target.value))}
                />
              </div>

              <div className={styles.formGroup}>
                <label>Notas (Opcional)</label>
                <input
                  type="text"
                  placeholder="Ej. Descuento aplicado, propina, etc."
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                />
              </div>

              {showOwnerPin && (
                <div className={styles.formGroup}>
                  <label>PIN Maestro de la Dueña (requerido para modificar comisión)</label>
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
                </div>
              )}

              <div className={styles.modalBtnGroup}>
                <button type="button" className={styles.cancelBtn} onClick={onClose}>
                  Cancelar
                </button>
                <button
                  type="submit"
                  className={styles.confirmBtn}
                  disabled={isSubmitting || (paymentMethod === 'Efectivo' && changeToGive < 0)}
                >
                  <CheckCircle2 size={16} />
                  <span>{isSubmitting ? 'Registrando Cobro...' : 'Cobrar & Generar Recibo'}</span>
                </button>
              </div>
            </form>
          </>
        ) : (
          /* STEP 2: DIGITAL RECEIPT & WHATSAPP SEND */
          <div className={styles.receiptContainer}>
            <div className={styles.modalHeader}>
              <div className={styles.iconCircleSuccess}>
                <Check size={24} />
              </div>
              <div>
                <h3>¡Cobro Registrado con Éxito!</h3>
                <p className={styles.successSub}>Acreditado en caja • Cita marcada como pagada</p>
              </div>
            </div>

            {/* DIGITAL RECEIPT TICKET */}
            <div className={styles.receiptCard}>
              <div className={styles.receiptBrandHeader}>
                <h4 className={styles.receiptBrandName}>Catheryne Ríos Estética</h4>
                <span className={styles.receiptBrandSub}>Belleza, Cuidado & Bienestar Integral</span>
                <span className={styles.receiptNumberBadge}>{saleCompletedData.receiptNo}</span>
              </div>

              <div className={styles.receiptDetailsList}>
                <div className={styles.receiptDetailRow}>
                  <span>Clienta:</span>
                  <strong>{appointment.clientName}</strong>
                </div>

                <div className={styles.receiptDetailRow}>
                  <span>Teléfono:</span>
                  <span>{appointment.clientPhone || 'No registrado'}</span>
                </div>

                <div className={styles.receiptDetailRow}>
                  <span>Servicio:</span>
                  <strong>{appointment.serviceName}</strong>
                </div>

                <div className={styles.receiptDetailRow}>
                  <span>Especialista:</span>
                  <span>{appointment.specialistName}</span>
                </div>

                <div className={styles.receiptDetailRow}>
                  <span>Medio de Pago:</span>
                  <span>{saleCompletedData.paymentMethod}</span>
                </div>

                <div className={styles.receiptTotalRow}>
                  <span className={styles.receiptTotalLabel}>Total Pagado:</span>
                  <span className={styles.receiptTotalValue}>${saleCompletedData.totalPrice.toLocaleString()} COP</span>
                </div>
              </div>
            </div>

            {/* WHATSAPP ACTION BUTTON */}
            <a
              href={getWhatsAppLink()}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.whatsappActionBtn}
            >
              <FaWhatsapp size={18} />
              <span>Enviar Recibo Oficial por WhatsApp</span>
            </a>

            {/* SECONDARY ACTIONS */}
            <div className={styles.receiptSecondaryActions}>
              <button
                type="button"
                className={styles.printBtn}
                onClick={() => window.print()}
              >
                <Printer size={15} />
                <span>Imprimir</span>
              </button>

              <button
                type="button"
                className={styles.doneBtn}
                onClick={onClose}
              >
                <span>Listo / Finalizar</span>
              </button>
            </div>
          </div>
        )}
      </motion.div>
    </div>
  )
}

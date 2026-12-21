import React, { useState, useEffect, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { 
  Sparkles, 
  Send, 
  Mic, 
  X, 
  RotateCcw, 
  CheckCircle2, 
  Bot, 
  User, 
  Calendar, 
  DollarSign, 
  Package, 
  Volume2, 
  VolumeX, 
  Square
} from 'lucide-react'
import { useAdmin } from '../../context/AdminContext'
import { sendChatMessageToCopilot, cleanAndNormalizeVoiceText } from '../../services/aiCopilotService'
import { authFetch, getApiBaseUrl } from '../../services/api'
import { getLocalDateString } from '../../utils/currencyUtils'
import styles from './AdminAiCopilot.module.css'
import { notify } from '../../utils/dialogs'

/**
 * Limpia etiquetas Markdown, emojis y bloques técnicos para una locución fluida,
 * humana y natural, pronunciando precios y números en pesos colombianos.
 */
function extractPlainTextForSpeech(content) {
  if (!content) return ''
  return content
    // Eliminar bloques de acción y código
    .replace(/```action[\s\S]*?```/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    // Eliminar etiquetas HTML
    .replace(/<[^>]*>/g, '')
    // Convertir enlaces markdown en texto normal
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Pronunciación natural de precios colombianos ($150.000 COP -> 150.000 pesos)
    .replace(/\$\s*([\d.]+)\s*(?:COP|cop)?/gi, '$1 pesos')
    .replace(/\bCOP\b/gi, 'pesos')
    // Eliminar símbolos de markdown
    .replace(/[*_~`#|>]/g, '')
    // Eliminar todos los emojis Unicode para que el lector no pronuncie descripciones extrañas
    .replace(/\p{Extended_Pictographic}/gu, '')
    // Viñetas a pausas naturales
    .replace(/^[ \t]*[•\-+*]\s+/gm, '')
    // Saltos de línea a pausas suaves con punto
    .replace(/\n+/g, '. ')
    .replace(/\s+/g, ' ')
    .trim()
}



function formatInline(text) {
  if (!text) return ''
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|__[^_]+__|_{1}[^_]+_{1})/g)
  return parts.map((part, i) => {
    if (!part) return null
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return <code key={i} className={styles.msgInlineCode}>{part.slice(1, -1)}</code>
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>
    }
    if (part.startsWith('__') && part.endsWith('__') && part.length >= 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>
    }
    if ((part.startsWith('*') && part.endsWith('*') && part.length >= 2) ||
        (part.startsWith('_') && part.endsWith('_') && part.length >= 2)) {
      return <em key={i}>{part.slice(1, -1)}</em>
    }
    return part
  })
}

function renderFormattedMessage(content) {
  if (!content) return null

  const lines = content.split('\n')
  const elements = []
  let currentList = []
  let listType = null // 'ul' | 'ol'
  let currentTable = []

  const flushList = () => {
    if (currentList.length > 0) {
      if (listType === 'ol') {
        elements.push(<ol key={`ol-${elements.length}`} className={styles.msgList}>{currentList}</ol>)
      } else {
        elements.push(<ul key={`ul-${elements.length}`} className={styles.msgList}>{currentList}</ul>)
      }
      currentList = []
      listType = null
    }
  }

  const flushTable = () => {
    if (currentTable.length > 0) {
      const rows = currentTable
      const isSeparator = (r) => /^\|(\s*:?-+:?\s*\|)+$/.test(r.trim())
      
      let headerRow = null
      let bodyRows = []

      if (rows.length >= 2 && isSeparator(rows[1])) {
        headerRow = rows[0].split('|').slice(1, -1).map(c => c.trim())
        bodyRows = rows.slice(2).map(r => r.split('|').slice(1, -1).map(c => c.trim()))
      } else {
        bodyRows = rows.map(r => r.split('|').slice(1, -1).map(c => c.trim()))
      }

      elements.push(
        <div key={`tbl-wrap-${elements.length}`} className={styles.msgTableWrap}>
          <table className={styles.msgTable}>
            {headerRow && (
              <thead>
                <tr>
                  {headerRow.map((h, hi) => (
                    <th key={hi}>{formatInline(h)}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{formatInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      currentTable = []
    }
  }

  lines.forEach((line, index) => {
    const trimmed = line.trim()

    // 1. Markdown Table Row
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 2) {
      flushList()
      currentTable.push(trimmed)
      return
    }
    flushTable()

    // 2. Headings (#, ##, ###, ####)
    if (trimmed.startsWith('#### ')) {
      flushList()
      elements.push(
        <h6 key={`h4-${index}`} className={styles.msgHeading4}>
          {formatInline(trimmed.slice(5))}
        </h6>
      )
      return
    }
    if (trimmed.startsWith('### ')) {
      flushList()
      elements.push(
        <h5 key={`h3-${index}`} className={styles.msgHeading3}>
          {formatInline(trimmed.slice(4))}
        </h5>
      )
      return
    }
    if (trimmed.startsWith('## ')) {
      flushList()
      elements.push(
        <h4 key={`h2-${index}`} className={styles.msgHeading2}>
          {formatInline(trimmed.slice(3))}
        </h4>
      )
      return
    }
    if (trimmed.startsWith('# ')) {
      flushList()
      elements.push(
        <h3 key={`h1-${index}`} className={styles.msgHeading1}>
          {formatInline(trimmed.slice(2))}
        </h3>
      )
      return
    }

    // 3. Horizontal Dividers
    if (/^(---|___|\*\*\*)$/.test(trimmed)) {
      flushList()
      elements.push(<div key={`div-${index}`} className={styles.msgDivider} />)
      return
    }

    // 4. Blockquotes
    if (trimmed.startsWith('> ')) {
      flushList()
      elements.push(
        <blockquote key={`quote-${index}`} className={styles.msgBlockquote}>
          {formatInline(trimmed.slice(2))}
        </blockquote>
      )
      return
    }

    // 5. Bullet list item
    if (trimmed.startsWith('- ') || (trimmed.startsWith('* ') && !trimmed.endsWith('*'))) {
      if (listType !== 'ul') flushList()
      listType = 'ul'
      const itemText = trimmed.slice(2)
      currentList.push(
        <li key={`li-${index}`} className={styles.msgListItem}>
          {formatInline(itemText)}
        </li>
      )
      return
    }

    // 6. Numbered list item
    const numMatch = trimmed.match(/^(\d+)\.\s+(.*)$/)
    if (numMatch) {
      if (listType !== 'ol') flushList()
      listType = 'ol'
      currentList.push(
        <li key={`li-${index}`} className={styles.msgListItem}>
          {formatInline(numMatch[2])}
        </li>
      )
      return
    }

    flushList()

    if (!trimmed) {
      elements.push(<div key={`spacer-${index}`} className={styles.msgSpacer} />)
    } else {
      elements.push(
        <p key={`p-${index}`} className={styles.msgParagraph}>
          {formatInline(line)}
        </p>
      )
    }
  })

  flushList()
  flushTable()
  return <div className={styles.formattedMsg}>{elements}</div>
}

const INITIAL_GREETING = {
  role: 'assistant',
  content: `¡Claro, Catheryne! Soy tu copiloto integral para gestionar la estética sin fricciones.\n\n` +
           `Aquí tienes mis **4 pilares de acción inmediata**:\n\n` +
           `1. **Agenda Inteligente**: Creo citas validando automáticamente clienta, servicio, especialista y disponibilidad para evitar dobles reservas.\n` +
           `2. **Control Financiero**: Registro ingresos y gastos en tiempo real, calculando tu balance neto diario al instante.\n` +
           `3. **Gestión de Equipo e Inventario**: Administro especialistas, comisiones, stock de productos y catálogo de servicios.\n` +
           `4. **CRM y Fidelización**: Registro clientas, historial de tratamientos y fechas clave para mantenerlas activas.\n\n` +
           `**Dato clave:** Actualmente tu sistema está "en blanco" (sin especialistas, servicios ni citas). Para empezar, lo ideal es que primero registremos a tu equipo y carguemos el catálogo de servicios.\n\n` +
           `¿Deseas que iniciemos un breve tutorial interactivo para mostrarte todo mi potencial, o prefieres que agreguemos a tu primera especialista directamente?`,
  timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

const getDynamicSuggestions = (messages) => {
  const lastMsg = messages[messages.length - 1]?.content?.toLowerCase() || ''

  if (messages.length <= 1) {
    return [
      'Iniciar tutorial del copiloto',
      '¿Qué puedes hacer por mí?',
      'Registrar especialista en equipo',
      'Cargar servicio al catálogo'
    ]
  }

  if (lastMsg.includes('tutorial') || lastMsg.includes('recorrido') || lastMsg.includes('potencial') || lastMsg.includes('cómo te uso') || lastMsg.includes('pruébame')) {
    return [
      'Pruébame: Agrega a Camila con 50% comisión',
      'Pruébame: Registra gasto de 35000 por insumos',
      'Pruébame: Crea servicio Limpieza Facial por 120000',
      '¿Cómo va el balance de caja hoy?'
    ]
  }

  if (lastMsg.includes('paso 1: flujo de caja') || lastMsg.includes('5 pilares') || lastMsg.includes('4 pilares')) {
    return [
      '1. Explícame el Control Financiero',
      '2. Explícame la Gestión de Equipo',
      '¿Cómo va el reporte de caja de hoy?'
    ]
  }

  if (lastMsg.includes('paso 1: control de caja') || lastMsg.includes('¿lista para pasar al paso 2')) {
    return [
      '2. Explícame la Gestión de Equipo',
      '¿Cómo registro un gasto en caja?',
      '¿Cómo va el balance neto hoy?'
    ]
  }

  if (lastMsg.includes('paso 2: liquidación') || lastMsg.includes('¿avanzamos al paso 3')) {
    return [
      '3. Explícame cómo Agendar Citas por Voz',
      '¿Cuánto se le debe pagar a las especialistas hoy?',
      '¿Cómo se configuran las comisiones?'
    ]
  }

  if (lastMsg.includes('paso 3: agenda') || lastMsg.includes('¿continuamos con el paso 4')) {
    return [
      '4. Explícame el Inventario y Boutique',
      '¿Qué citas tenemos programadas para hoy?',
      'Agendar una cita rápida'
    ]
  }

  if (lastMsg.includes('paso 4: inventario') || lastMsg.includes('¿vamos al paso 5')) {
    return [
      '5. Explícame el CRM de Clientas',
      '¿Qué productos tenemos en stock?',
      'Crea un producto nuevo'
    ]
  }

  return [
    '¿Cómo va el reporte de caja de hoy?',
    '¿Qué citas tenemos programadas para hoy?',
    'Registrar especialista en equipo',
    'Cargar servicio al catálogo'
  ]
}

export default function AdminAiCopilot() {
  const adminState = useAdmin()
  const {
    currentUserRole,
    addAppointment,
    addProduct,
    addClosedDate,
    addTransaction,
    addTeamMember,
    addService,
    addCategory,
    addClient,
    cancelAppointment,
    updateClient,
    teamMembers = [],
    serviceCategories = [],
    refreshData
  } = adminState

  const [isOpen, setIsOpen] = useState(() => {
    try {
      return sessionStorage.getItem('spa_copilot_is_open') === 'true'
    } catch (e) {
      return false
    }
  })

  // Memoria continua persistente de interacciones con Catheryne AI
  const [messages, setMessages] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_copilot_chat_history')
      if (saved) {
        const parsed = JSON.parse(saved)
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Limpiar emojis de mensajes previos para consistencia
          return parsed.map(m => {
            if (typeof m.content === 'string') {
              let clean = m.content
                .replace(/1\.\s*📅\s*\*\*Agenda Inteligente\*\*/g, '1. **Agenda Inteligente**')
                .replace(/2\.\s*📊\s*\*\*Control Financiero\*\*/g, '2. **Control Financiero**')
                .replace(/3\.\s*👥\s*\*\*Gestión de Equipo e Inventario\*\*/g, '3. **Gestión de Equipo e Inventario**')
                .replace(/4\.\s*📇\s*\*\*CRM y Fidelización\*\*/g, '4. **CRM y Fidelización**')
                .replace(/💡\s*\*\*Dato clave:\*\*/g, '**Dato clave:**')
                .replace(/📅\s*Agenda Inteligente/g, 'Agenda Inteligente')
                .replace(/📊\s*Control Financiero/g, 'Control Financiero')
                .replace(/👥\s*Gestión de Equipo/g, 'Gestión de Equipo')
                .replace(/📇\s*CRM y Fidelización/g, 'CRM y Fidelización')
                .replace(/💡\s*Dato clave/g, 'Dato clave')
              return { ...m, content: clean }
            }
            return m
          })
        }
      }
    } catch (e) {
      console.warn('Error recuperando memoria de Catheryne AI:', e)
    }
    return [INITIAL_GREETING]
  })

  // Sincronización continua de la memoria conversacional en localStorage (hasta 50 mensajes)
  useEffect(() => {
    try {
      if (messages && messages.length > 0) {
        localStorage.setItem('spa_copilot_chat_history', JSON.stringify(messages.slice(-50)))
      }
    } catch (e) {
      console.warn('Error guardando memoria en localStorage:', e)
    }
  }, [messages])

  // Preservar estado abierto/cerrado del drawer al navegar entre secciones del admin
  useEffect(() => {
    try {
      sessionStorage.setItem('spa_copilot_is_open', isOpen ? 'true' : 'false')
    } catch (e) {}
  }, [isOpen])

  const [inputText, setInputText] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isListening, setIsListening] = useState(false)
  const [voiceInterim, setVoiceInterim] = useState('')
  const [lastActionExecuted, setLastActionExecuted] = useState(null)

  // ESTADO DE VOZ DE LECTURA (TTS 100% GRATUITO, ULTRA-HUMANO Y AUTOMÁTICO POR DEFECTO)
  const [isVoiceEnabled, setIsVoiceEnabled] = useState(() => {
    try {
      const saved = localStorage.getItem('spa_copilot_voice_enabled')
      // ¡HABLA AUTOMÁTICAMENTE POR DEFECTO!
      return saved === null ? true : saved === 'true'
    } catch (e) {
      return true
    }
  })
  const [speakingMessageIndex, setSpeakingMessageIndex] = useState(null)
  const synthRef = useRef(typeof window !== 'undefined' ? window.speechSynthesis : null)
  const messagesContainerRef = useRef(null)
  const latestAssistantMsgRef = useRef(null)
  const messagesEndRef = useRef(null)
  const recognitionRef = useRef(null)
  const activeUtteranceRef = useRef(null)
  const audioRef = useRef(null)

  // Alternar voz automática (mute / unmute general)
  const toggleVoiceEnabled = () => {
    setIsVoiceEnabled(prev => {
      const next = !prev
      try {
        localStorage.setItem('spa_copilot_voice_enabled', next ? 'true' : 'false')
      } catch (e) {}
      if (!next) {
        stopSpeaking()
      }
      return next
    })
  }

  // Detener locución (tanto audio streaming como speech synthesis local)
  const stopSpeaking = () => {
    if (audioRef.current) {
      try {
        audioRef.current.pause()
        audioRef.current.currentTime = 0
      } catch (e) {}
    }
    if (synthRef.current) {
      try {
        synthRef.current.cancel()
      } catch (e) {}
    }
    activeUtteranceRef.current = null
    setSpeakingMessageIndex(null)
  }

  // Reproducir mensaje con la voz oficial estandarizada: Microsoft Catalina Online (Natural) a 1.0x
  const speakMessage = async (content, index) => {
    // Si ya está hablando este mensaje específico, alternar (detener)
    if (speakingMessageIndex === index) {
      stopSpeaking()
      return
    }

    stopSpeaking()

    const textToSpeak = extractPlainTextForSpeech(content)
    if (!textToSpeak) return

    // 1. Detección nativa: ¿El navegador cuenta con Microsoft Catalina localmente (Edge en PC/Mac)?
    const nativeCatalina = typeof window !== 'undefined' && window.speechSynthesis
      ? (window.speechSynthesis.getVoices() || []).find(v => v.name && v.name.toLowerCase().includes('catalina'))
      : null

    // 2. Si está en Edge y tiene Catalina nativa: síntesis local ultra-rápida (0ms latencia, $0 costo de red)
    if (nativeCatalina) {
      try {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume()
        }

        const utterance = new SpeechSynthesisUtterance(textToSpeak)
        activeUtteranceRef.current = utterance
        utterance.voice = nativeCatalina
        utterance.lang = nativeCatalina.lang || 'es-CL'
        utterance.pitch = 1.0
        utterance.rate = 1.0

        utterance.onstart = () => setSpeakingMessageIndex(index)
        utterance.onend = () => {
          setSpeakingMessageIndex(null)
          activeUtteranceRef.current = null
        }
        utterance.onerror = () => {
          setSpeakingMessageIndex(null)
          activeUtteranceRef.current = null
        }

        setTimeout(() => {
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume()
          }
          synthRef.current?.speak(utterance)
        }, 35)
        return
      } catch (err) {
        console.warn('Fallo en síntesis nativa de Edge, pasando a streaming HD:', err)
      }
    }

    // 3. En Safari (iPhone / iPad / Mac), Google Chrome y otros: Streaming HD de Microsoft Catalina Neural
    try {
      if (!audioRef.current && typeof Audio !== 'undefined') {
        audioRef.current = new Audio()
      }
      const audio = audioRef.current
      if (audio) {
        const ttsUrl = `${getApiBaseUrl()}/ai/tts?text=${encodeURIComponent(textToSpeak)}&voice=es-CL-CatalinaNeural`
        const res = await authFetch(ttsUrl)
        if (!res.ok) {
          setSpeakingMessageIndex(null)
          return
        }
        const audioBlob = await res.blob()
        const objectUrl = URL.createObjectURL(audioBlob)
        audio.src = objectUrl
        audio.playbackRate = 1.0
        audio.onplay = () => setSpeakingMessageIndex(index)
        audio.onended = () => {
          URL.revokeObjectURL(objectUrl)
          setSpeakingMessageIndex(null)
        }
        audio.onerror = (e) => {
          URL.revokeObjectURL(objectUrl)
          console.warn('Error en streaming cloud TTS:', e)
          setSpeakingMessageIndex(null)
        }
        audio.play().catch(err => {
          console.warn('Autoplay pendiente de interacción en Safari:', err)
          setSpeakingMessageIndex(null)
        })
      }
    } catch (e) {
      console.warn('Error iniciando streaming audio:', e)
      setSpeakingMessageIndex(null)
    }
  }

  // Scroll inteligente y cómodo:
  // - Si el usuario envió mensaje o la IA está pensando -> scroll al final.
  // - Si la IA responde -> scroll exactamente al INICIO de la respuesta para leer desde la primera línea.
  useEffect(() => {
    if (!isOpen) return

    const lastMsg = messages[messages.length - 1]
    const isAssistant = lastMsg && lastMsg.role === 'assistant'

    if (isLoading) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
      return
    }

    if (isAssistant) {
      const timer = setTimeout(() => {
        if (latestAssistantMsgRef.current && messagesContainerRef.current) {
          const container = messagesContainerRef.current
          const el = latestAssistantMsgRef.current
          const targetScrollTop = el.offsetTop - container.offsetTop - 12
          container.scrollTo({
            top: Math.max(0, targetScrollTop),
            behavior: 'smooth'
          })
        } else {
          messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
        }
      }, 70)
      return () => clearTimeout(timer)
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, isOpen, isLoading])

  // Atajo de teclado: Ctrl + K o Cmd + K
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault()
        setIsOpen(prev => !prev)
      }
      if (e.key === 'Escape' && isOpen) {
        stopSpeaking()
        setIsOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen])

  // ----------------------------------------------------
  // ENVIAR MENSAJE AL COPILOTO
  // ----------------------------------------------------
  const handleSendMessage = async (textToSend) => {
    const query = textToSend || inputText
    if (!query.trim() || isLoading) return

    stopSpeaking()

    // Pre-desbloqueo de audio para Safari en iPhone/iPad (gesto directo del usuario)
    if (typeof Audio !== 'undefined') {
      if (!audioRef.current) {
        audioRef.current = new Audio()
      }
      try {
        audioRef.current.load()
      } catch (e) {}
    }

    const userMsg = {
      role: 'user',
      content: query.trim(),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }

    setMessages(prev => [...prev, userMsg])
    setInputText('')
    setIsLoading(true)

    try {
      const response = await sendChatMessageToCopilot(
        [...messages, userMsg],
        adminState
      )

      const botMsg = {
        role: 'assistant',
        content: response.text,
        action: response.action,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      }

      const targetIndex = messages.length + 1
      setMessages(prev => [...prev, botMsg])

      // Si la voz está activada, iniciar locución automática de Catheryne AI
      if (isVoiceEnabled && botMsg.content) {
        setTimeout(() => {
          speakMessage(botMsg.content, targetIndex)
        }, 150)
      }

      // Si el modelo emitió una acción, ejecutarla en el sistema
      if (response.action) {
        executeAction(response.action)
      }

      // Si el backend ejecutó una mutación en PostgreSQL, refrescar datos en vivo
      if (response.didMutate && refreshData) {
        refreshData()
      }
    } catch (error) {
      setMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          content: 'Ocurrió un error temporal al procesar tu solicitud. Por favor intenta de nuevo.',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }
      ])
    } finally {
      setIsLoading(false)
    }
  }

  // ----------------------------------------------------
  // EJECUTOR DE ACCIONES EN LA BASE DE DATOS / ESTADO
  // ----------------------------------------------------
  // Las acciones van al servidor: si alguna falla se avisa (antes se mostraba como hecha aunque no se guardara).
  const safely = (promise, what) => Promise.resolve(promise).catch(err => notify(`No se pudo ${what}: ${err?.message || 'error de conexión'}`))

  const executeAction = (actionObj) => {
    if (!actionObj) return
    const { action, data } = actionObj

    // 1. PILAR 2: CONTROL FINANCIERO (Ingresos y Egresos)
    if (action === 'CREATE_TRANSACTION' && data) {
      if (!data.id) {
        safely(addTransaction({
          type: data.type || 'Egreso',
          amount: parseFloat(data.amount) || 0,
          description: data.description || 'Movimiento de caja',
          category: data.category || (data.type === 'Ingreso' ? 'Servicios' : 'Insumos'),
          paymentMethod: data.paymentMethod || 'Efectivo',
          date: data.date || getLocalDateString()
        }), 'registrar el movimiento de caja')
      }
      setLastActionExecuted({
        type: `Transacción (${data.type || 'Movimiento'})`,
        details: `${data.description || 'Movimiento de caja'} - $${(parseFloat(data.amount) || 0).toLocaleString()} COP`
      })
    }

    // 2. PILAR 3: GESTIÓN DE EQUIPO (Especialistas)
    if (action === 'CREATE_SPECIALIST' && data) {
      if (!data.id) {
        safely(addTeamMember({
          name: data.name,
          role: data.role || 'Especialista',
          commissionRate: parseFloat(data.commissionRate) || 45,
          phone: data.phone || '',
          experience: data.experience || '3 años',
          bio: data.bio || ''
        }), 'registrar a la especialista')
      }
      setLastActionExecuted({
        type: 'Especialista Registrada',
        details: `${data.name} (${data.role || 'Especialista'}, ${data.commissionRate || 45}% comisión)`
      })
    }

    // 3. PILAR 3: CATÁLOGO DE SERVICIOS
    if (action === 'CREATE_SERVICE' && data) {
      if (!data.id) {
        const catName = (data.categoryName || '').toLowerCase()
        const targetCat = serviceCategories.find(c => c.name.toLowerCase().includes(catName)) || serviceCategories[0]
        const catId = targetCat?.id || (serviceCategories[0]?.id || 'cat-general')
        safely(addService(catId, {
          name: data.name,
          price: parseFloat(data.price) || 50000,
          duration: parseInt(data.duration, 10) || 60,
          description: data.description || ''
        }), 'crear el servicio')
      }
      setLastActionExecuted({
        type: 'Servicio Creado',
        details: `${data.name} ($${(parseFloat(data.price) || 0).toLocaleString()} COP, ${data.duration || 60} min)`
      })
    }

    // 4. PILAR 4: CRM Y FIDELIZACIÓN (Clientas)
    if (action === 'CREATE_CLIENT' && data) {
      if (!data.id) {
        safely(addClient({
          name: data.name,
          phone: data.phone,
          email: data.email || '',
          notes: data.notes || ''
        }), 'registrar a la clienta')
      }
      setLastActionExecuted({
        type: 'Clienta Registrada',
        details: `${data.name} (Tel: ${data.phone})${data.notes ? ` - ${data.notes}` : ''}`
      })
    }

    // 5. PILAR 1: CANCELACIÓN DE CITA (El backend ya ejecutó la cancelación si data.id existe; evitar doble llamada)
    if (action === 'CANCEL_APPOINTMENT' && data) {
      if (!data.id && data.appointmentId) {
        safely(cancelAppointment(data.appointmentId, {
          reason: data.cancelReason || data.reason || 'Cancelada por Catheryne AI',
          responsibleName: 'Catheryne AI'
        }), 'cancelar la cita')
      }
      setLastActionExecuted({
        type: 'Cita Cancelada',
        details: `Cita de ${data.clientName || 'la clienta'} cancelada en agenda.`
      })
    }

    // 6. PILAR 1: AGENDA INTELIGENTE (Agendamiento)
    if (action === 'CREATE_APPOINTMENT' && data) {
      if (data.id) {
        setLastActionExecuted({
          type: 'Cita Agendada',
          details: `${data.clientName} - ${data.serviceName} (${data.date} a las ${data.time}) con ${data.specialistName}`
        })
      } else {
        const allServices = serviceCategories.flatMap(c => c.services || [])

        if (!teamMembers || teamMembers.length === 0) {
          setMessages(prev => [
            ...prev,
            {
              role: 'assistant',
              content: '⚠️ **No se pudo procesar la cita**: Actualmente no hay especialistas registradas en el sistema. Por favor registra a tu equipo en la sección de Especialistas antes de agendar.',
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            }
          ])
          return
        }

        const requestedSpName = (data.specialistName || '').trim().toLowerCase()
        const matchedSp = teamMembers.find(t => t.name.toLowerCase().includes(requestedSpName))

        if (!matchedSp) {
          const teamNames = teamMembers.map(t => t.name).join(', ')
          setMessages(prev => [
            ...prev,
            {
              role: 'assistant',
              content: `⚠️ **No se pudo procesar la cita**: No encontramos a ninguna especialista llamada **"${data.specialistName || 'desconocida'}"** en tu equipo.\n\nEspecialistas disponibles: **${teamNames}**.`,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            }
          ])
          return
        }

        const requestedSrvName = (data.serviceName || '').trim().toLowerCase()
        const isInvalidSrv = !requestedSrvName || requestedSrvName.includes('no especificado') || requestedSrvName === 'tratamiento estética' || requestedSrvName === 'indefinido'
        const matchedSrv = allServices.find(s => s.name.toLowerCase().includes(requestedSrvName))

        if (isInvalidSrv || !matchedSrv) {
          setMessages(prev => [
            ...prev,
            {
              role: 'assistant',
              content: '⚠️ **No se pudo procesar la cita**: Falta especificar qué servicio o tratamiento del catálogo se va a realizar.',
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            }
          ])
          return
        }

        const newAppointment = {
          clientName: data.clientName || 'Clienta',
          clientPhone: data.clientPhone || '3000000000',
          serviceId: matchedSrv.id,
          serviceName: matchedSrv.name,
          specialistId: matchedSp.id,
          specialistName: matchedSp.name,
          date: data.date || getLocalDateString(),
          time: data.time || '10:00 AM',
          price: matchedSrv.price || 0,
          status: 'Reservada'
        }

        safely(addAppointment(newAppointment), 'agendar la cita')
        setLastActionExecuted({
          type: 'Cita Agendada',
          details: `${newAppointment.clientName} - ${newAppointment.serviceName} (${newAppointment.date} a las ${newAppointment.time}) con ${newAppointment.specialistName}`
        })
      }
    }

    // 7. INVENTARIO & BOUTIQUE
    if (action === 'CREATE_PRODUCT' && data) {
      if (!data.id) {
        safely(addProduct({
          name: data.name,
          price: parseFloat(data.price) || 50000,
          stock: parseInt(data.stock, 10) || 10,
          category: data.category || 'facial',
          brand: 'Catheryne Ríos Luxury'
        }), 'crear el producto')
      }
      setLastActionExecuted({
        type: 'Producto Creado',
        details: `${data.name} ($${(parseFloat(data.price) || 0).toLocaleString()} COP, ${data.stock || 10} unidades)`
      })
    }

    // 8. CIERRES & FESTIVOS
    if (action === 'BLOCK_DATE' && data) {
      if (!data.id) {
        safely(addClosedDate({
          date: data.date,
          reason: data.reason || 'Cierre Administrativo',
          type: data.type || 'Festivo'
        }), 'bloquear la fecha')
      }
      setLastActionExecuted({
        type: 'Fecha Bloqueada',
        details: `${data.date} (${data.reason})`
      })
    }

    if (refreshData) {
      setTimeout(() => refreshData(), 250)
    }
  }

  // ----------------------------------------------------
  // ENTRADA DE VOZ ROBUSTA CON RETROALIMENTACIÓN EN VIVO
  // ----------------------------------------------------
  const handleVoiceInput = () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRecognition) {
      notify('🎙️ En iPhone / Safari por red local (HTTP), Apple restringe el micrófono web directo por seguridad.\n\n💡 Tip Pro: Toca el campo de texto y pulsa el botón de micrófono del teclado de tu iPhone para dictarle a Catheryne en tiempo real.')
      return
    }

    // Si ya está escuchando, el clic finaliza el dictado y envía de inmediato
    if (isListening) {
      try {
        recognitionRef.current?.stop()
      } catch (e) {
        console.warn('Error deteniendo dictado:', e)
      }
      setIsListening(false)
      setVoiceInterim('')
      if (inputText.trim()) {
        handleSendMessage(inputText.trim())
      }
      return
    }

    try {
      const recognition = new SpeechRecognition()
      recognitionRef.current = recognition
      recognition.lang = 'es-CO'
      recognition.interimResults = true
      recognition.continuous = false
      recognition.maxAlternatives = 2

      recognition.onstart = () => {
        setIsListening(true)
        setVoiceInterim('Escuchando... habla claramente')
      }

      recognition.onresult = (event) => {
        let interim = ''
        let final = ''

        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const res = event.results[i]
          if (res.isFinal) {
            final += res[0].transcript + ' '
          } else {
            interim += res[0].transcript
          }
        }

        const raw = (final + interim).trim()
        if (raw) {
          const normalized = cleanAndNormalizeVoiceText(raw)
          setVoiceInterim(normalized)
          setInputText(normalized)
        }
      }

      recognition.onerror = (event) => {
        console.warn('[VOICE] Estado dictado:', event.error)
        setIsListening(false)
        setVoiceInterim('')
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          notify('🎙️ Safari en red local HTTP restringe el micrófono web por seguridad de iOS.\n\n💡 Tip Pro: Toca el campo de texto y pulsa el botón de micrófono del teclado de tu iPhone (Dictado de iOS). ¡Es instantáneo y 100% preciso!')
        }
      }

      recognition.onend = () => {
        setIsListening(false)
        setVoiceInterim('')
        setInputText(prev => cleanAndNormalizeVoiceText(prev))
      }

      recognition.start()
    } catch (e) {
      console.warn('Error iniciando dictado:', e)
      setIsListening(false)
      setVoiceInterim('')
    }
  }

  const handleResetChat = () => {
    stopSpeaking()
    setMessages([INITIAL_GREETING])
    setLastActionExecuted(null)
    try {
      localStorage.removeItem('spa_copilot_chat_history')
    } catch (e) {}
  }

  // Restricción de seguridad por rol: ÚNICAMENTE visible y accesible para la Dueña (OWNER)
  if (currentUserRole !== 'OWNER') {
    return null
  }

  return (
    <>
      {/* BOTÓN FLOTANTE DORADO (DUEÑA / OWNER) */}
      <button 
        type="button" 
        className={styles.floatingTrigger}
        onClick={() => setIsOpen(true)}
        title="Abrir Copiloto IA de Administración (Ctrl+K)"
        aria-label="Abrir Copiloto IA de Administración"
      >
        <Sparkles size={18} className={styles.sparkleIcon} />
        <span className={styles.desktopBrandName}>Catheryne AI</span>
        <span className={styles.triggerBadge}>IA 120B</span>
        <span className={styles.shortcutHint}>Ctrl+K</span>
        <span className={styles.mobileIaText}>IA</span>
      </button>

      {/* MODAL / DRAWER LATERAL */}
      <AnimatePresence>
        {isOpen && (
          <>
            {/* OVERLAY */}
            <motion.div 
              className={styles.overlay}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsOpen(false)}
            />

            {/* DRAWER */}
            <motion.aside 
              className={styles.drawer}
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 280 }}
            >
              {/* HEADER */}
              <div className={styles.header}>
                <div className={styles.headerLeft}>
                  <div className={styles.aiAvatar}>
                    <Bot size={22} />
                    <div className={styles.onlineDot} />
                  </div>
                  <div>
                    <h3 className={styles.headerTitle}>Catheryne AI</h3>
                    <p className={styles.headerSubtitle}>
                      <span>Copiloto Ejecutiva</span>
                      <span className={styles.modelBadge}>IA Estética</span>
                    </p>
                  </div>
                </div>

                <div className={styles.headerActions}>
                  {/* BOTÓN DE VOZ DE LECTURA NATIVO (100% GRATIS) */}
                  <button 
                    type="button" 
                    className={`${styles.iconBtn} ${isVoiceEnabled ? styles.iconBtnActive : ''}`} 
                    onClick={toggleVoiceEnabled}
                    title={isVoiceEnabled ? "Voz automática activa (Clic para silenciar)" : "Activar voz automática de Catheryne"}
                  >
                    {isVoiceEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                  </button>

                  {/* BOTÓN DE REINICIAR CONVERSACIÓN */}
                  <button 
                    type="button" 
                    className={styles.iconBtn} 
                    onClick={() => {
                      stopSpeaking()
                      handleResetChat()
                    }}
                    title="Reiniciar Conversación"
                  >
                    <RotateCcw size={16} />
                  </button>

                  {/* BOTÓN DE CERRAR */}
                  <button 
                    type="button" 
                    className={styles.iconBtn} 
                    onClick={() => {
                      stopSpeaking()
                      setIsOpen(false)
                    }}
                    title="Cerrar (Esc)"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>
              <div ref={messagesContainerRef} className={styles.messagesContainer}>
                {messages.map((msg, index) => {
                  const isUser = msg.role === 'user'
                  const isLastAssistant = !isUser && index === messages.length - 1
                  return (
                    <div 
                      key={index} 
                      ref={isLastAssistant ? latestAssistantMsgRef : null}
                      className={`${styles.messageRow} ${isUser ? styles.userRow : ''}`}
                    >
                      <div className={`${styles.bubble} ${isUser ? styles.userBubble : styles.botBubble}`}>
                        {renderFormattedMessage(msg.content)}

                        {/* TARJETA VISUAL SI SE EJECUTÓ UNA ACCIÓN */}
                        {msg.action && (
                          <div className={styles.actionCard}>
                            <div className={styles.actionHeader}>
                              <CheckCircle2 size={14} />
                              <span>Acción Ejecutada en el Sistema</span>
                            </div>
                            <div className={styles.actionDetails}>
                              {msg.action.action === 'CREATE_APPOINTMENT' && (
                                <div>
                                  <strong>Cita Agendada:</strong> {msg.action.data.clientName} ({msg.action.data.serviceName}) el {msg.action.data.date} a las {msg.action.data.time} con {msg.action.data.specialistName}.
                                </div>
                              )}
                              {msg.action.action === 'CREATE_PRODUCT' && (
                                <div>
                                  <strong>Producto Creado:</strong> {msg.action.data.name} ($${(msg.action.data.price || 0).toLocaleString()} COP).
                                </div>
                              )}
                              {msg.action.action === 'BLOCK_DATE' && (
                                <div>
                                  <strong>Fecha Bloqueada:</strong> {msg.action.data.date} - {msg.action.data.reason}.
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* PIE DE BURBUJA: HORA + BOTÓN DE AUDIO */}
                        <div className={styles.bubbleFooter}>
                          <span className={styles.timeLabel}>{msg.timestamp}</span>

                          {!isUser && msg.content && (
                            <button
                              type="button"
                              className={`${styles.voicePlayBtn} ${speakingMessageIndex === index ? styles.voicePlayBtnActive : ''}`}
                              onClick={() => speakMessage(msg.content, index)}
                              title={speakingMessageIndex === index ? "Detener locución" : "Escuchar respuesta de Catheryne AI"}
                            >
                              {speakingMessageIndex === index ? (
                                <>
                                  <span className={styles.soundWaveBar} />
                                  <span className={styles.soundWaveBar} />
                                  <span className={styles.soundWaveBar} />
                                  <Square size={10} />
                                  <span>Detener</span>
                                </>
                              ) : (
                                <>
                                  <Volume2 size={12} />
                                  <span>Escuchar</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}

                {/* INDICADOR DE ESCRITURA */}
                {isLoading && (
                  <div className={styles.messageRow}>
                    <div className={`${styles.bubble} ${styles.botBubble}`}>
                      <span>Pensando</span>
                      <span className={styles.typingDot} />
                      <span className={styles.typingDot} />
                      <span className={styles.typingDot} />
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>

              {/* CHIPS DE SUGERENCIAS RÁPIDAS DINÁMICAS */}
              <div className={styles.suggestionsWrap}>
                {getDynamicSuggestions(messages).map((sug, i) => (
                  <button 
                    key={i} 
                    type="button" 
                    className={styles.chip}
                    onClick={() => handleSendMessage(sug)}
                  >
                    {sug}
                  </button>
                ))}
              </div>

              {/* FOOTER FORMULARIO */}
              <div className={styles.footer}>
                {/* BANNER EN VIVO DE DICTADO POR VOZ */}
                {isListening && (
                  <div className={styles.voiceLiveBanner}>
                    <div className={styles.voicePulseDot} />
                    <span className={styles.voiceLiveText}>
                      {voiceInterim || '🎙️ Escuchando... habla claramente'}
                    </span>
                    <button 
                      type="button" 
                      className={styles.voiceStopBtn}
                      onClick={handleVoiceInput}
                      title="Enviar lo dictado"
                    >
                      Listo / Enviar
                    </button>
                  </div>
                )}

                <form 
                  className={styles.inputForm}
                  onSubmit={(e) => {
                    e.preventDefault()
                    handleSendMessage()
                  }}
                >
                  <input 
                    type="text" 
                    className={styles.inputField}
                    placeholder="Escribe o dicta una instrucción a Catheryne AI..."
                    value={inputText}
                    onChange={e => setInputText(e.target.value)}
                    disabled={isLoading}
                  />

                  {/* BOTÓN DE MICRÓFONO */}
                  <button 
                    type="button" 
                    className={`${styles.micBtn} ${isListening ? styles.micActive : ''}`}
                    onClick={handleVoiceInput}
                    title="Dictar por voz"
                  >
                    <Mic size={18} />
                  </button>

                  {/* BOTÓN DE ENVIAR */}
                  <button 
                    type="submit" 
                    className={styles.sendBtn}
                    disabled={!inputText.trim() || isLoading}
                    title="Enviar mensaje"
                  >
                    <Send size={16} />
                  </button>
                </form>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  )
}

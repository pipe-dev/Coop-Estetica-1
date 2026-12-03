import { sanitizeChatText } from '../utils/securityService'
import { authFetch, getApiBaseUrl } from './api'

/**
 * Normalizador fonético para dictado por voz de estética y belleza
 * Corrige confusiones acústicas comunes del motor de voz del navegador
 */
export function cleanAndNormalizeVoiceText(raw) {
  if (!raw || typeof raw !== 'string') return ''
  let text = raw.trim()

  const replacements = [
    [/\b(caterin|catherine|katerin|katherine|caterine|katy|kateryn)\b/gi, 'Catheryne'],
    [/\b(unias|unas|uñitas)\b/gi, 'uñas'],
    [/\b(sita|sitas)\b/gi, 'cita'],
    [/\b(manicur|manicure|manicuri)\b/gi, 'manicura'],
    [/\b(pedicur|pedicure|pedicuri)\b/gi, 'pedicura'],
    [/\b(pestanias|pestanas)\b/gi, 'pestañas'],
    [/\b(sepillado|cepillao)\b/gi, 'cepillado'],
    [/\b(limpiesa|limpiessa)\b/gi, 'limpieza'],
    [/\b(fasil|facyal)\b/gi, 'facial'],
    [/\b(ajendar|agendame|ajendame|agendala)\b/gi, 'agendar'],
    [/\b(arkeu|arkeo|arque)\b/gi, 'arqueo'],
    [/\b(descuadre|descuadrecito)\b/gi, 'descuadre'],
    [/\b(maniana|manana)\b/gi, 'mañana'],
    [/\b(jel|gell)\b/gi, 'gel']
  ]

  for (const [regex, rep] of replacements) {
    text = text.replace(regex, rep)
  }

  if (text.length > 0) {
    text = text.charAt(0).toUpperCase() + text.slice(1)
  }
  return text
}

export function clearCopilotCache() {
  // Conexión viva sin claves en navegador
}

/**
 * Despachador exclusivo vía Backend NestJS autenticado (nunca expone claves Groq en navegador)
 */
export async function sendChatMessageToCopilot(messages, spaState) {
  const lastUserMessage = messages[messages.length - 1]?.content || ''

  const payloadMessages = messages
    .filter(m => m && m.content)
    .slice(-20)
    .map(m => {
      let content = sanitizeChatText(m.content, 2500)
      if (m.role === 'assistant' && m.action && m.action.action) {
        content += `\n[Acción ejecutada previamente: ${m.action.action}]`
      }
      return {
        role: m.role === 'user' ? 'user' : 'assistant',
        content
      }
    })

  try {
    const res = await authFetch(`${getApiBaseUrl()}/ai/chat`, {
      method: 'POST',
      body: JSON.stringify({ messages: payloadMessages })
    })

    if (res.ok) {
      const data = await res.json()
      if (data && (data.text || data.action || data.didMutate !== undefined)) {
        return data
      }
    }
  } catch (err) {
    if (err.message?.includes('401') || err.message?.includes('403')) {
      return {
        text: 'Tu sesión no tiene permisos para usar el Asistente Ejecutivo o ha expirado. Inicia sesión nuevamente como Propietaria.',
        action: null
      }
    }
    console.warn('[AI COPILOT] Error consultando backend proxy:', err)
  }

  return processLocalFallbackAgent(lastUserMessage, spaState, messages)
}

/**
 * 4. Parser de Acciones Embebidas
 */
export function parseAgentResponse(rawText) {
  let cleanText = (rawText || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  const actionMatch = cleanText.match(/```action\s*([\s\S]*?)\s*```/)
  let action = null

  if (actionMatch) {
    try {
      action = JSON.parse(actionMatch[1])
      cleanText = cleanText.replace(/```action[\s\S]*?```/, '').trim()
    } catch (e) {
      console.error('Error parseando acción del agente:', e)
    }
  }

  // Si el modelo solo emitió el bloque de acción, generar confirmación clara y cálida
  if (!cleanText && action) {
    if (action.action === 'CREATE_APPOINTMENT') {
      const data = action.data || {}
      cleanText = `¡Listo! He procesado y agendado la cita para **${data.clientName || 'la clienta'}** (*${data.serviceName || 'Tratamiento'}*) para el día **${data.date}** a las **${data.time}** con **${data.specialistName || 'Catheryne Ríos'}**.`
    } else if (action.action === 'CREATE_TRANSACTION') {
      const data = action.data || {}
      cleanText = `¡Listo! He registrado el ${data.type || 'movimiento'} de **$${(parseFloat(data.amount) || 0).toLocaleString()} COP** (${data.description || 'Movimiento de caja'}) en tiempo real.`
    } else if (action.action === 'CREATE_SPECIALIST') {
      const data = action.data || {}
      cleanText = `¡Perfecto! He registrado a **${data.name}** como **${data.role || 'Especialista'}** (comisión: ${data.commissionRate || 45}%) en tu equipo.`
    } else if (action.action === 'CREATE_SERVICE') {
      const data = action.data || {}
      cleanText = `¡Listo! He agregado el servicio **${data.name}** al catálogo por **$${(parseFloat(data.price) || 0).toLocaleString()} COP** (${data.duration || 60} min).`
    } else if (action.action === 'CREATE_CLIENT') {
      const data = action.data || {}
      cleanText = `¡Hecho! He registrado a la clienta **${data.name}** (${data.phone}) en el CRM con sus preferencias y notas estéticas.`
    } else if (action.action === 'CANCEL_APPOINTMENT') {
      const data = action.data || {}
      cleanText = `¡Entendido! He cancelado la cita de **${data.clientName || 'la clienta'}** en la agenda de reservas.`
    } else if (action.action === 'CREATE_PRODUCT') {
      const data = action.data || {}
      cleanText = `¡Hecho! He dado de alta el producto **${data.name}** en la boutique con un precio de **$${(data.price || 0).toLocaleString()} COP** y stock de **${data.stock || 1}** unidades.`
    } else if (action.action === 'BLOCK_DATE') {
      const data = action.data || {}
      cleanText = `¡Entendido! He bloqueado la fecha **${data.date}** en el calendario de reservas (*${data.reason || 'Cierre Administrativo'}*).`
    }
  }

  return {
    text: cleanText,
    action: action
  }
}

/**
 * 5. Motor Local de Emergencia (Únicamente para navegación manual del tour offline)
 */
function processLocalFallbackAgent(userQuery, spaState, messages = []) {
  const query = userQuery.toLowerCase().trim()
  const now = new Date()
  const todayStr = now.toISOString().split('T')[0]

  let formattedDateCo = todayStr
  let formattedTimeCo = '12:00 PM'
  try {
    const dateFormatter = new Intl.DateTimeFormat('es-CO', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'America/Bogota'
    })
    formattedDateCo = dateFormatter.format(now)
    formattedTimeCo = now.toLocaleTimeString('es-CO', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'America/Bogota'
    })
  } catch (e) {
    console.warn('Error formateando fecha Colombia:', e)
  }

  // Continuación de pasos del Tour
  const isAffirmative = /^(si|sí|continuamos|continuar|dale|avancemos|avanzar|siguiente|siguiente paso|ok|listo|de una|vamos|adelante|claro|por supuesto|prosigue|sigamos)[\s.!]*$/i.test(query) ||
                        query.includes('continuamos') || query.includes('siguiente paso') || query.includes('avancemos')

  if (isAffirmative && messages.length >= 2) {
    const lastAssistantMsg = [...messages].slice(0, -1).reverse().find(m => m.role === 'assistant')?.content?.toLowerCase() || ''
    
    if (lastAssistantMsg.includes('paso 3:') || lastAssistantMsg.includes('¿continuamos con el paso 4')) {
      const products = spaState.products || []
      return {
        text: `**Paso 4: Inventario y Boutique de Productos**\n\n` +
              `Controla todos los productos de belleza y cuidado en casa que vendes en tu estética.\n\n` +
              `- Puedes consultar el stock disponible en cualquier momento.\n` +
              `- Si llega un nuevo producto, solo dímelo: *"Crea Sérum Vitamina C precio 75000 con 10 unidades"* y lo daré de alta de inmediato en tu catálogo.\n\n` +
              `**Productos registrados actualmente:** ${products.length} producto(s).\n\n` +
              `¿Vamos al **Paso 5: CRM de Clientas y Bloqueo de Festivos** para cerrar el tour?`,
        action: null
      }
    }
    if (lastAssistantMsg.includes('paso 4:') || lastAssistantMsg.includes('¿vamos al paso 5')) {
      return {
        text: `**Paso 5: CRM de Clientas y Cierre de Fechas Especiales**\n\n` +
              `Aquí cuidamos la experiencia personalizada de cada persona que visita tu estética:\n\n` +
              `- **Ficha de Clientas:** Guarda notas estéticas (tono de esmalte favorito, tipo de piel, alergias o preferencias).\n` +
              `- **Bloqueo de Festivos:** Puedes pedirme: *"Bloquea el 25 de diciembre por Navidad"* o *"Bloquea el lunes por mantenimiento"* para proteger tu agenda de reservas en días no laborales.\n\n` +
              `---\n\n` +
              `🎉 **¡Felicitaciones Catheryne! Hemos completado el recorrido.**\n\n` +
              `Ahora tienes el control total de tu estética en la palma de tu mano. Recuerda que puedes abrirme en cualquier momento presionando **Ctrl + K** o haciendo clic en el botón dorado flotante.\n\n` +
              `¿En qué te gustaría que empecemos a trabajar en este momento?`,
        action: null
      }
    }
    if (lastAssistantMsg.includes('paso 1:') || lastAssistantMsg.includes('¿lista para pasar al paso 2')) {
      return {
        text: `**Paso 2: Liquidación Automática de Especialistas**\n\n` +
              `Olvídate de calcular porcentajes a mano al final del día o de la quincena.\n\n` +
              `- Cada especialista tiene su porcentaje asignado (ej. 40%, 45% o 50%).\n` +
              `- El sistema calcula automáticamente la comisión **únicamente sobre citas confirmadas y pagadas**.\n` +
              `- Te muestra en segundos el **Pago Neto para la Especialista** y la **Retención Neta para la Estética** con 0 errores matemáticos.\n\n` +
              `¿Avanzamos al **Paso 3: Agenda Inteligente y Agendamiento por Voz**?`,
        action: null
      }
    }
    if (lastAssistantMsg.includes('paso 2:') || lastAssistantMsg.includes('¿avanzamos al paso 3')) {
      const todayApps = (spaState.appointments || []).filter(a => a.date === todayStr && a.status !== 'Cancelada')
      return {
        text: `**Paso 3: Agenda Inteligente y Agendamiento Rápido**\n\n` +
              `Puedes gestionar tu agenda por escrito o dictándome con el botón de micrófono.\n\n` +
              `Por ejemplo, solo dime:\n` +
              `> *"Agendar a Mariana López para mañana a las 3 PM para Limpieza Facial con Catheryne"*\n\n` +
              `Yo interpretaré la solicitud, crearé la cita directamente en tu calendario y el sistema enviará los comprobantes por correo y WhatsApp.\n\n` +
              `**Citas programadas para hoy (${formattedDateCo}):** ${todayApps.length} cita(s).\n\n` +
              `¿Continuamos con el **Paso 4: Inventario y Boutique**?`,
        action: null
      }
    }
  }

  // Respuesta clara si no hay conexión a internet en la nube
  return {
    text: `⚠️ **Conexión en pausa:** No fue posible conectar con el motor de inteligencia artificial en la nube en este momento.\n\n` +
          `Por favor verifica que tengas conexión a internet o intenta enviar tu consulta de nuevo en unos segundos.`,
    action: null
  }
}

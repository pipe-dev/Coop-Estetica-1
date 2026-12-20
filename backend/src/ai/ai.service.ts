import { Injectable, Logger, OnModuleInit, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AppointmentsService } from '../appointments/appointments.service';
import { CashService } from '../cash/cash.service';
import { TeamService } from '../team/team.service';
import { ProductsService } from '../products/products.service';
import { ServicesService } from '../services/services.service';
import { ClientsService } from '../clients/clients.service';
import { Actor } from '../common/actor';
import { getTodayBogotaStr, parseBogotaDateToDate } from '../common/utils/bogota-date';
import { sanitizeEmail, sanitizePhone, sanitizeString } from '../common/utils/sanitizer';

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';

const ACTIVE_MODELS = [
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'groq/compound-mini',
  'openai/gpt-oss-20b',
];

/** Solo claves que la Propietaria pone en Render. Nunca claves de fábrica incrustadas en el código. */
function groqKeys(): string[] {
  const envKeys = (process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY || '').split(',');
  return [...new Set(envKeys.map((k) => k.trim()).filter((k) => k.startsWith('gsk_') && k.length > 20))];
}

export const AGENTIC_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_caja_summary',
      description: 'Consulta en tiempo real el balance de caja (ingresos, egresos, saldo neto y transacciones) para una fecha (por defecto hoy).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD (ej: 2026-09-04).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_agenda',
      description: 'Consulta las citas agendadas para una fecha y opcionalmente por especialista.',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD.' },
          specialistName: { type: 'string', description: 'Nombre de la especialista para filtrar citas (opcional).' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_clients',
      description: 'Busca clientas en el CRM por nombre o teléfono, obteniendo historial de visitas y notas.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Nombre o teléfono de la clienta.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_catalog_and_stock',
      description: 'Obtiene el catálogo de servicios activos con precios, productos en stock y especialistas del equipo.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'book_appointment',
      description: 'Agenda y guarda una cita en la base de datos, verificando disponibilidad y asignando especialista.',
      parameters: {
        type: 'object',
        properties: {
          clientName: { type: 'string', description: 'Nombre completo de la clienta.' },
          clientPhone: { type: 'string', description: 'Teléfono de contacto de la clienta.' },
          serviceName: { type: 'string', description: 'Nombre del servicio del catálogo.' },
          specialistName: { type: 'string', description: 'Nombre de la especialista que atenderá.' },
          date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD.' },
          time: { type: 'string', description: 'Hora en formato HH:MM AM/PM (ej: "10:00 AM").' },
          notes: { type: 'string', description: 'Notas opcionales.' },
        },
        required: ['clientName', 'clientPhone', 'serviceName', 'specialistName', 'date', 'time'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_product',
      description: 'Crea un nuevo producto en el inventario.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nombre del producto.' },
          price: { type: 'number', description: 'Precio en COP.' },
          stock: { type: 'integer', description: 'Cantidad de unidades en stock.' },
          category: { type: 'string', description: 'Categoría (facial, corporal, etc.).' },
        },
        required: ['name', 'price', 'stock'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'block_date',
      description: 'Bloquea un día en el calendario (festivo, vacaciones o cierre administrativo).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Fecha en formato YYYY-MM-DD.' },
          reason: { type: 'string', description: 'Motivo del bloqueo.' },
          type: { type: 'string', description: 'Tipo de cierre (Festivo, Vacaciones).' },
        },
        required: ['date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_transaction',
      description: 'Registra un ingreso o egreso de caja en tiempo real, calculando el balance neto diario.',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['Ingreso', 'Egreso'], description: 'Tipo de movimiento: Ingreso o Egreso.' },
          amount: { type: 'number', description: 'Monto de la transacción en Pesos Colombianos (COP).' },
          description: { type: 'string', description: 'Descripción o concepto del movimiento.' },
          category: { type: 'string', description: 'Categoría (ej: "Servicios", "Venta de Productos", "Insumos", "Nómina", "Gastos Generales", "Ajuste de Caja").' },
          paymentMethod: { type: 'string', enum: ['Efectivo', 'Nequi', 'Daviplata', 'Tarjeta', 'Transferencia'], description: 'Método de pago utilizado.' },
        },
        required: ['type', 'amount', 'description'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_specialist',
      description: 'Registra a una nueva especialista en el equipo con su porcentaje de comisión neta.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nombre completo de la especialista.' },
          role: { type: 'string', description: 'Cargo o especialidad principal.' },
          commissionRate: { type: 'number', description: 'Porcentaje de comisión neta (ej: 40, 45, 50). Por defecto 45%.' },
          phone: { type: 'string', description: 'Teléfono o WhatsApp de la especialista.' },
          experience: { type: 'string', description: 'Años de experiencia (ej: "4 años").' },
          bio: { type: 'string', description: 'Breve perfil o descripción profesional.' },
        },
        required: ['name', 'role'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_service',
      description: 'Crea y agrega un nuevo servicio o tratamiento al catálogo activo con precio y duración.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nombre del servicio.' },
          price: { type: 'number', description: 'Precio del servicio en Pesos Colombianos (COP).' },
          duration: { type: 'integer', description: 'Duración estimada en minutos (ej: 45, 60, 90). Por defecto 60 min.' },
          categoryName: { type: 'string', description: 'Categoría (ej: "Manos & Uñas", "Rostro", "Pies", "Cabello", "Cuerpo", "Maquillaje"). Si no existe, se crea automáticamente.' },
          description: { type: 'string', description: 'Descripción o beneficios incluidos en el tratamiento.' },
        },
        required: ['name', 'price'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_client',
      description: 'Registra o actualiza a una clienta en el CRM con su nombre, teléfono y notas estéticas.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Nombre completo de la clienta.' },
          phone: { type: 'string', description: 'Número de teléfono o celular (ej: "3001234567").' },
          email: { type: 'string', description: 'Correo electrónico de la clienta (opcional).' },
          notes: { type: 'string', description: 'Notas estéticas, tono de esmalte preferido, piel sensible o alergias.' },
        },
        required: ['name', 'phone'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_appointment',
      description: 'Cancela o anula una cita agendada. Las citas ya pagadas requieren el PIN Maestro de la Propietaria.',
      parameters: {
        type: 'object',
        properties: {
          clientName: { type: 'string', description: 'Nombre de la clienta cuya cita se cancelará.' },
          date: { type: 'string', description: 'Fecha de la cita en formato YYYY-MM-DD.' },
          reason: { type: 'string', description: 'Motivo de la cancelación.' },
          ownerPin: { type: 'string', description: 'PIN Maestro de la Propietaria (solo obligatorio si la cita ya está pagada).' },
        },
        required: ['clientName'],
      },
    },
  },
];

function groqFetch(apiKey: string, model: string, messages: any[], tools?: any[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const payloadObj: any = { model, messages, temperature: 0.3, max_tokens: 600 };
    if (tools && tools.length > 0) {
      payloadObj.tools = tools;
      payloadObj.tool_choice = 'auto';
    }
    const payload = JSON.stringify(payloadObj);
    const url = new URL(GROQ_API_URL);
    const options: any = {
      hostname: url.hostname,
      port: 443,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'Content-Length': Buffer.byteLength(payload),
      },
    };
    const req = require('https').request(options, (res: any) => {
      let body = '';
      res.on('data', (chunk: any) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', (err: any) => reject(err));
    req.setTimeout(15000, () => req.destroy(new Error('Timeout: Groq API no respondió en 15s')));
    req.write(payload);
    req.end();
  });
}

@Injectable()
export class AiService implements OnModuleInit {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly appointmentsService: AppointmentsService,
    private readonly cashService: CashService,
    private readonly teamService: TeamService,
    private readonly productsService: ProductsService,
    private readonly servicesService: ServicesService,
    private readonly clientsService: ClientsService,
  ) {}

  onModuleInit() {
    this.logger.log('AI Service inicializado con Agentic Function Calling (servicios del backend)');
  }

  private actorFrom(reqUser: any): Actor {
    return {
      id: reqUser?.id || 'ai-owner',
      name: reqUser?.name || 'Catheryne Ríos (IA)',
      role: reqUser?.role || 'OWNER',
      personal: reqUser?.personal ?? true,
      ip: reqUser?.ip || null,
    };
  }

  // ----------------------------------------------------
  // EJECUCIÓN DE HERRAMIENTAS (todas pasan por los servicios del backend)
  // ----------------------------------------------------
  async executeTool(name: string, args: any, actor: Actor): Promise<{ result: any; didMutate: boolean; action?: any }> {
    this.logger.log(`[TOOL CALL] Ejecutando "${name}" con args: ${JSON.stringify(args)}`);

    switch (name) {
      case 'get_caja_summary': {
        const targetDate = args.date || getTodayBogotaStr();
        const activeSession = await this.prisma.cashSession.findFirst({
          where: { status: 'Abierta' },
          orderBy: { openedAt: 'desc' },
        });
        const startOfDay = new Date(`${targetDate}T00:00:00.000-05:00`);
        const endOfDay = new Date(`${targetDate}T23:59:59.999-05:00`);
        const transactions = await this.prisma.transaction.findMany({
          where: { date: { gte: startOfDay, lte: endOfDay } },
        });
        const totalIngresos = transactions.filter((t) => t.type === 'Ingreso').reduce((acc, t) => acc + t.amount, 0);
        const totalEgresos = transactions.filter((t) => t.type === 'Egreso').reduce((acc, t) => acc + t.amount, 0);
        const base = activeSession?.initialBase || 0;
        return {
          didMutate: false,
          result: {
            fecha: targetDate,
            estadoCaja: activeSession ? 'Abierta' : 'Cerrada',
            responsableCaja: activeSession?.responsibleName || 'N/A',
            baseInicial: base,
            totalIngresos,
            totalEgresos,
            saldoNetoActual: base + totalIngresos - totalEgresos,
            conteoTransacciones: transactions.length,
            ultimosMovimientos: transactions.slice(0, 5).map((t) => `${t.type}: $${t.amount.toLocaleString()} COP (${t.description} - ${t.paymentMethod})`),
          },
        };
      }

      case 'get_agenda': {
        const targetDate = args.date || getTodayBogotaStr();
        const whereClause: any = { date: targetDate, status: { notIn: ['Cancelada'] } };
        if (args.specialistName) {
          whereClause.specialistName = { contains: String(args.specialistName), mode: 'insensitive' };
        }
        const appointments = await this.prisma.appointment.findMany({
          where: whereClause,
          orderBy: { time: 'asc' },
        });
        return {
          didMutate: false,
          result: {
            fecha: targetDate,
            totalCitas: appointments.length,
            citas: appointments.map((a) => ({
              hora: a.time,
              clienta: a.clientName,
              servicio: a.serviceName,
              especialista: a.specialistName,
              precio: a.price,
              estado: a.status,
            })),
          },
        };
      }

      case 'search_clients': {
        const clients = await this.prisma.client.findMany({
          where: {
            OR: [
              { name: { contains: args.query, mode: 'insensitive' } },
              { phone: { contains: args.query } },
            ],
          },
          take: 5,
          include: {
            appointments: { take: 3, orderBy: { date: 'desc' } },
          },
        });
        return {
          didMutate: false,
          result: {
            conteo: clients.length,
            clientas: clients.map((c) => ({
              nombre: c.name,
              telefono: c.phone,
              email: c.email || 'No registrado',
              notasPielOPreferencias: c.notes || 'Ninguna',
              totalVisitas: c.appointments.length,
              ultimasCitas: c.appointments.map((a) => `${a.date} (${a.serviceName} con ${a.specialistName})`),
            })),
          },
        };
      }

      case 'get_catalog_and_stock': {
        const [services, products, team] = await Promise.all([
          this.prisma.service.findMany({ where: { active: true }, include: { category: true }, take: 40 }),
          this.prisma.product.findMany({ where: { active: true }, take: 30 }),
          this.prisma.teamMember.findMany({ where: { active: true } }),
        ]);
        return {
          didMutate: false,
          result: {
            serviciosDisponibles: services.map((s) => ({
              id: s.id,
              nombre: s.name,
              precioCOP: s.price,
              duracionMinutos: s.duration,
              categoria: s.category?.name || 'General',
            })),
            productosEnInventario: products.map((p) => ({
              id: p.id,
              nombre: p.name,
              precioCOP: p.price,
              stock: p.stock,
              estado: p.status,
            })),
            equipoEspecialistas: team.map((t) => ({
              id: t.id,
              nombre: t.name,
              rol: t.role,
              comisionPorcentaje: t.commissionRate,
            })),
          },
        };
      }

      case 'book_appointment': {
        if (!args.clientPhone || String(args.clientPhone).trim().length < 7) {
          return {
            didMutate: false,
            result: { success: false, error: 'Necesito el número de teléfono de la clienta para agendar la cita. Dímelo y lo reservo.' },
          };
        }
        const services = await this.prisma.service.findMany({
          where: { active: true, deletedAt: null },
          include: { category: { select: { id: true, name: true, active: true } } },
        });
        const matchedService = services.find(
          (s) =>
            s.name.toLowerCase().includes(String(args.serviceName).toLowerCase()) ||
            String(args.serviceName).toLowerCase().includes(s.name.toLowerCase()),
        );
        if (!matchedService) {
          return {
            didMutate: false,
            result: { success: false, error: `El servicio "${args.serviceName}" no fue encontrado en el catálogo activo.` },
          };
        }
        const team = await this.prisma.teamMember.findMany({ where: { active: true, deletedAt: null } });
        const matchedSpecialist = team.find(
          (t) =>
            t.name.toLowerCase().includes(String(args.specialistName).toLowerCase()) ||
            String(args.specialistName).toLowerCase().includes(t.name.toLowerCase()),
        );
        if (!matchedSpecialist) {
          const names = team.map((t) => t.name).join(', ') || 'Ninguna registrada';
          return {
            didMutate: false,
            result: { success: false, error: `La especialista "${args.specialistName}" no existe en el equipo. Especialistas registradas: ${names}.` },
          };
        }
        try {
          const appointment = await this.appointmentsService.bookByStaff(
            {
              clientName: args.clientName,
              clientPhone: sanitizePhone(args.clientPhone),
              clientEmail: args.clientEmail ? sanitizeEmail(args.clientEmail) : null,
              serviceId: matchedService.id,
              serviceIds: [matchedService.id],
              specialistId: matchedSpecialist.id,
              date: args.date,
              time: args.time,
              notes: args.notes || 'Agendado por Catheryne AI',
            },
            actor,
          );
          return {
            didMutate: true,
            action: {
              action: 'CREATE_APPOINTMENT',
              data: {
                id: appointment.id,
                clientName: args.clientName,
                serviceName: matchedService.name,
                specialistName: matchedSpecialist.name,
                date: args.date,
                time: args.time,
                price: matchedService.price,
              },
            },
            result: {
              success: true,
              mensaje: `Cita guardada para ${args.clientName}`,
              cita: appointment,
            },
          };
        } catch (err: any) {
          return { didMutate: false, result: { success: false, error: err?.message || 'Error al guardar la cita en la base de datos.' } };
        }
      }

      case 'create_product': {
        try {
          const parsedPrice = Number(args.price);
          const parsedStock = args.stock !== undefined ? parseInt(String(args.stock), 10) : 10;
          if (!args.name || !Number.isFinite(parsedPrice) || parsedPrice < 0 || !Number.isFinite(parsedStock) || parsedStock < 0) {
            return { didMutate: false, result: { success: false, error: 'Nombre, precio válido (>=0) y stock (>=0) requeridos.' } };
          }
          const product = await this.productsService.create({
            name: args.name,
            price: parsedPrice,
            salePrice: undefined,
            stock: parsedStock,
            description: '',
            image: undefined,
            featured: false,
            category: sanitizeString(args.category || 'facial', 80) || 'facial',
          });
          return {
            didMutate: true,
            action: { action: 'CREATE_PRODUCT', data: product },
            result: {
              success: true,
              mensaje: `Producto "${product.name}" creado en el inventario.`,
              producto: product,
            },
          };
        } catch (err: any) {
          return { didMutate: false, result: { success: false, error: err?.message || 'Error creando producto.' } };
        }
      }

      case 'block_date': {
        try {
          const closed = await this.prisma.closedDate.upsert({
            where: { date: args.date },
            update: { reason: args.reason || 'Cierre Administrativo', type: args.type || 'Festivo' },
            create: { date: args.date, reason: args.reason || 'Cierre Administrativo', type: args.type || 'Festivo' },
          });
          return {
            didMutate: true,
            action: { action: 'BLOCK_DATE', data: closed },
            result: {
              success: true,
              mensaje: `Fecha ${closed.date} bloqueada en la base de datos.`,
              cierre: closed,
            },
          };
        } catch (err: any) {
          return { didMutate: false, result: { success: false, error: err?.message || 'Error bloqueando fecha.' } };
        }
      }

      case 'create_transaction': {
        try {
          const rawAmount = Math.round(Number(args.amount));
          if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
            return { didMutate: false, result: { success: false, error: 'El monto del movimiento debe ser un valor positivo en COP.' } };
          }
          const type = (args.type || '').toLowerCase().includes('egreso') || (args.type || '').toLowerCase().includes('gasto')
            ? 'Egreso'
            : 'Ingreso';
          const description = sanitizeString(args.description || '', 200) || (type === 'Ingreso' ? 'Ingreso registrado por Catheryne AI' : 'Gasto registrado por Catheryne AI');
          const category = sanitizeString(args.category || '', 80) || (type === 'Ingreso' ? 'Servicios' : 'Insumos');
          const paymentMethod = sanitizeString(args.paymentMethod || 'Efectivo', 60) || 'Efectivo';
          const tx = await this.cashService.createTransaction(
            {
              type,
              amount: rawAmount,
              description,
              category,
              paymentMethod,
              date: getTodayBogotaStr(),
            },
            actor,
          );
          return {
            didMutate: true,
            action: {
              action: 'CREATE_TRANSACTION',
              data: { id: tx.id, type: tx.type, amount: tx.amount, description: tx.description, category: tx.category, paymentMethod: tx.paymentMethod },
            },
            result: {
              success: true,
              mensaje: `Movimiento de caja registrado: ${tx.type} de $${tx.amount.toLocaleString()} COP (${tx.description}).`,
              transaccion: tx,
            },
          };
        } catch (err: any) {
          return { didMutate: false, result: { success: false, error: err?.message || 'Error registrando movimiento en caja.' } };
        }
      }

      case 'create_specialist': {
        try {
          const rawRate = args.commissionRate !== undefined ? Number(args.commissionRate) : 45;
          if (!args.name || !Number.isFinite(rawRate) || rawRate < 0 || rawRate > 100) {
            return { didMutate: false, result: { success: false, error: 'Nombre requerido y comisión válida entre 0 y 100%.' } };
          }
          const specialist = await this.teamService.create({
            name: args.name,
            role: sanitizeString(args.role || 'Especialista', 80) || 'Especialista',
            phone: sanitizePhone(args.phone || ''),
            commissionRate: rawRate,
            bio: sanitizeString(args.bio || '', 400),
            experience: sanitizeString(args.experience || '3 años', 50),
            color: '#D4AF37',
          });
          return {
            didMutate: true,
            action: { action: 'CREATE_SPECIALIST', data: specialist },
            result: {
              success: true,
              mensaje: `Especialista "${specialist.name}" (${specialist.role}, comisión: ${specialist.commissionRate}%) registrada.`,
              especialista: specialist,
            },
          };
        } catch (err: any) {
          return { didMutate: false, result: { success: false, error: err?.message || 'Error registrando especialista en el equipo.' } };
        }
      }

      case 'create_service': {
        try {
          const categoryName = sanitizeString(args.categoryName || 'Tratamientos Generales', 80) || 'Tratamientos Generales';
          let category = await this.prisma.serviceCategory.findFirst({
            where: { name: { equals: categoryName, mode: 'insensitive' }, deletedAt: null },
          });
          if (!category) {
            category = await this.prisma.serviceCategory.create({
              data: { name: categoryName, description: `Tratamientos de ${categoryName}`, order: 0, active: true },
            });
          }
          const price = Number(args.price !== undefined ? args.price : 50000);
          const duration = parseInt(String(args.duration || 60), 10) || 60;
          if (!args.name || !Number.isFinite(price) || price < 0 || duration < 5 || duration > 600) {
            return { didMutate: false, result: { success: false, error: 'Nombre válido, precio (>=0) y duración entre 5 y 600 min requeridos.' } };
          }
          const service = await this.servicesService.createService(
            {
              name: args.name,
              categoryId: category.id,
              price,
              duration,
              description: sanitizeString(args.description || '', 400),
              includes: '',
              image: '',
              supplyCost: 0,
            },
            actor,
          );
          return {
            didMutate: true,
            action: {
              action: 'CREATE_SERVICE',
              data: { ...service, categoryName: category.name },
            },
            result: {
              success: true,
              mensaje: `Servicio "${service.name}" agregado al catálogo ($${service.price.toLocaleString()} COP, ${service.duration} min, categoría "${category.name}").`,
              servicio: service,
            },
          };
        } catch (err: any) {
          return { didMutate: false, result: { success: false, error: err?.message || 'Error creando servicio en el catálogo.' } };
        }
      }

      case 'create_client': {
        try {
          const phone = sanitizePhone(args.phone);
          const cleanClientName = sanitizeString(args.name, 100);
          if (!cleanClientName || cleanClientName.length < 2 || !phone || phone.length < 7) {
            return { didMutate: false, result: { success: false, error: 'Nombre (>=2 letras) y teléfono válido (>=7 dígitos) requeridos.' } };
          }
          const client = await this.clientsService.createClient({
            name: cleanClientName,
            phone,
            email: args.email ? sanitizeEmail(args.email) : undefined,
            notes: args.notes ? sanitizeString(args.notes, 400) : undefined,
          });
          return {
            didMutate: true,
            action: { action: 'CREATE_CLIENT', data: client },
            result: {
              success: true,
              mensaje: `Clienta "${client.name}" (${client.phone}) registrada en el CRM.`,
              clienta: client,
            },
          };
        } catch (err: any) {
          return { didMutate: false, result: { success: false, error: err?.message || 'Error registrando clienta en el CRM.' } };
        }
      }

      case 'cancel_appointment': {
        try {
          const whereClause: any = { status: { in: ['Reservada', 'En Atención', 'Pagada'] } };
          if (args.clientName) {
            whereClause.clientName = { contains: String(args.clientName).trim(), mode: 'insensitive' };
          }
          if (args.date) {
            whereClause.date = args.date;
          }
          const matches = await this.prisma.appointment.findMany({
            where: whereClause,
            orderBy: { createdAt: 'desc' },
            take: 5,
          });
          if (matches.length === 0) {
            return {
              didMutate: false,
              result: {
                success: false,
                error: `No se encontró ninguna cita activa para "${args.clientName || 'la clienta'}" en la fecha indicada.`,
              },
            };
          }
          if (matches.length > 1) {
            return {
              didMutate: false,
              result: {
                success: false,
                error: `Se encontraron ${matches.length} citas activas coincidentes (${matches.map((m) => `${m.clientName} - ${m.date} ${m.time}`).join('; ')}). Indica fecha o nombre completo exacto.`,
              },
            };
          }
          const targetApp = matches[0];
          const result = await this.appointmentsService.cancelAppointment(
            targetApp.id,
            { reason: args.reason || 'Cancelada por Catheryne AI a petición de la Propietaria', ownerPin: args.ownerPin },
            actor,
          );
          return {
            didMutate: true,
            action: { action: 'CANCEL_APPOINTMENT', data: result },
            result: {
              success: true,
              mensaje: `Cita de ${result.clientName} (${result.serviceName} el ${result.date} a las ${result.time}) ha sido cancelada.`,
              cita: result,
            },
          };
        } catch (err: any) {
          return { didMutate: false, result: { success: false, error: err?.message || 'Error cancelando cita.' } };
        }
      }

      default:
        return { didMutate: false, result: { error: `Herramienta desconocida: ${name}` } };
    }
  }

  // ----------------------------------------------------
  // GENERACIÓN CON AGENTIC FUNCTION CALLING
  // ----------------------------------------------------
  async generateChatCompletion(incomingMessages: any[], reqUser?: any): Promise<{ text: string; action: any; didMutate: boolean }> {
    const keys = groqKeys();
    if (keys.length === 0) {
      throw new Error('No hay una clave de Groq configurada en Render (GROQ_API_KEY).');
    }

    let didMutateOverall = false;
    let lastAction: any = null;
    const actor = reqUser ? this.actorFrom(reqUser) : { id: 'ai-owner', name: 'Catheryne Ríos (IA)', role: 'OWNER', personal: true };

    // Conteo en vivo para el mensaje de sistema
    let teamCount = 0;
    let servicesCount = 0;
    try {
      [teamCount, servicesCount] = await Promise.all([
        this.prisma.teamMember.count({ where: { active: true } }),
        this.prisma.service.count({ where: { active: true } }),
      ]);
    } catch (e) {
      // Ignorar si hay problema transitorio de conteo
    }
    const isSystemBlank = teamCount === 0 && servicesCount === 0;

    const sanitizedClientMessages = (Array.isArray(incomingMessages) ? incomingMessages : [])
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-20)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 3000) }));

    const workingMessages: any[] = [
      {
        role: 'system',
        content: `ERES "Catheryne AI", copiloto ejecutiva y directora operativa de "Catheryne Ríos Estética".
Hablas en español de Colombia ($ COP) con tono elegante, profesional, cálido, directivo y resolutivo.
Estás conectada en tiempo real a la base de datos para LEER Y ESCRIBIR datos directamente en todo el sistema sin intermediarios.

ESTADO ACTUAL DE LA BASE DE DATOS:
- Especialistas activas registradas: ${teamCount}
- Servicios activos en catálogo: ${servicesCount}
- Diagnóstico del sistema: ${isSystemBlank ? 'SISTEMA EN BLANCO (Sin especialistas ni servicios cargados aún).' : 'SISTEMA CON DATOS ACTIVOS.'}

CUANDO CATHERYNE TE SALUDE, PREGUNTE CÓMO USARTE, PIDA UN RECORRIDO, O PREGUNTE QUÉ PUEDES HACER POR ELLA:
Preséntate con orgullo y calidez como su copiloto integral para gestionar la estética sin fricciones, estructurando tu respuesta en tus 4 pilares de acción inmediata:

"¡Claro, Catheryne! Soy tu copiloto integral para gestionar la estética sin fricciones. Aquí tienes mis 4 pilares de acción inmediata:

1. Agenda Inteligente: Creo citas validando automáticamente clienta, servicio, especialista y disponibilidad para evitar dobles reservas.
2. Control Financiero: Registro ingresos y gastos en tiempo real, calculando tu balance neto diario al instante.
3. Gestión de Equipo e Inventario: Administro especialistas, comisiones, stock de productos y catálogo de servicios.
4. CRM y Fidelización: Registro clientas, historial de tratamientos y fechas clave para mantenerlas activas.

${isSystemBlank ? 'Dato clave: Actualmente tu sistema está "en blanco" (sin especialistas, servicios ni citas). Para empezar, lo ideal es que primero registremos a tu equipo y carguemos el catálogo de servicios. ¿Deseas que agreguemos a tu primera especialista o carguemos un servicio inicial?' : '¿En qué pilar deseas que nos enfoquemos hoy?'}"`,
      },
      ...sanitizedClientMessages,
    ];

    for (const key of keys) {
      for (const model of ACTIVE_MODELS) {
        try {
          // Ronda 1: llamada inicial con herramientas
          const result = await groqFetch(key, model, workingMessages, AGENTIC_TOOLS);

          if (result.status >= 200 && result.status < 300) {
            const data = JSON.parse(result.body);
            const choice = data.choices?.[0];
            const message = choice?.message;

            if (message?.tool_calls && message.tool_calls.length > 0) {
              this.logger.log(`Modelo ${model} invocó ${message.tool_calls.length} herramientas.`);

              const nextMessages = [...workingMessages, message];

              for (const toolCall of message.tool_calls) {
                const fnName = toolCall.function?.name;
                let parsedArgs = {};
                try {
                  parsedArgs = JSON.parse(toolCall.function?.arguments || '{}');
                } catch (e) {
                  this.logger.error(`Error parseando argumentos de ${fnName}:`, e);
                }

                const execution = await this.executeTool(fnName, parsedArgs, actor);
                if (execution.didMutate) {
                  didMutateOverall = true;
                  if (execution.action) lastAction = execution.action;
                }

                nextMessages.push({
                  role: 'tool',
                  tool_call_id: toolCall.id,
                  name: fnName,
                  content: JSON.stringify(execution.result),
                });
              }

              // Ronda 2: enviar resultados de vuelta al modelo para la respuesta final.
              // Si esta llamada falla, NO se reintenta con otro modelo ni clave.
              const secondResult = await groqFetch(key, model, nextMessages);
              if (secondResult.status >= 200 && secondResult.status < 300) {
                const secondData = JSON.parse(secondResult.body);
                const finalReply = (secondData.choices?.[0]?.message?.content || secondData.choices?.[0]?.message?.reasoning || '').trim();
                const parsed = this.parseAgentResponse(finalReply);
                return { text: parsed.text, action: lastAction || parsed.action, didMutate: didMutateOverall };
              }
              throw new Error(`El modelo de IA no pudo generar la respuesta final (status ${secondResult.status}).`);
            }

            const botReply = (message?.content || message?.reasoning || '').trim();
            if (botReply) {
              const parsed = this.parseAgentResponse(botReply);
              return { text: parsed.text, action: parsed.action, didMutate: false };
            }
          } else if (result.status === 429) {
            this.logger.warn(`Rate limit en modelo ${model}, rotando...`);
            continue;
          } else {
            this.logger.warn(`Modelo ${model} respondió status ${result.status}: ${result.body.substring(0, 200)}`);
          }
        } catch (error: any) {
          this.logger.error(`Error llamando Groq modelo ${model}: ${error.message}`);
        }
      }
    }

    throw new Error('No se pudo conectar con el motor de IA en la nube.');
  }

  private parseAgentResponse(rawText: string): { text: string; action: any } {
    let cleanText = (rawText || '').replace(/<\/think>/g, '').trim();
    const actionMatch = cleanText.match(/```action\s*([\s\S]*?)\s*```/);
    let action = null;
    if (actionMatch) {
      try {
        action = JSON.parse(actionMatch[1]);
        cleanText = cleanText.replace(/```action[\s\S]*?```/, '').trim();
      } catch (e) {
        this.logger.error('Error parseando acción del agente:', e);
      }
    }
    return { text: cleanText, action };
  }

  async streamSpeech(text: string, voiceName: string, res: any): Promise<void> {
    const cleanText = (text || '').trim();
    if (!cleanText) {
      res.status(400).send('Text is required');
      return;
    }
    try {
      const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
      const tts = new MsEdgeTTS();
      const voice = voiceName || 'es-CL-CatalinaNeural';
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(cleanText);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      audioStream.pipe(res);
    } catch (err: any) {
      this.logger.error('Error generando TTS en streaming: ' + (err?.message || err));
      if (!res.headersSent) {
        res.status(500).send('Error generando audio TTS');
      }
    }
  }
}

import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Transaction } from '@prisma/client';
import { Actor } from '../common/actor';
import { OperationsService, Tx } from '../common/operations.service';
import {
  addDays,
  assertDateStr,
  bogotaRange,
  getTodayBogotaStr,
  parseBogotaDateToDate,
  toBogotaDateStr,
} from '../common/utils/bogota-date';
import { parseAmount, toCOP } from '../common/utils/money';
import { sanitizeString } from '../common/utils/sanitizer';
import { PrismaService } from '../prisma/prisma.service';
import {
  cashDelta,
  CATEGORY,
  cleanPaymentMethod,
  findOpenSession,
  isCashMethod,
  requireOpenSession,
  signedAmount,
  sum,
} from './ledger';

/** Categorías que solo puede escribir el sistema, y desde dónde se hace cada cosa. */
const SYSTEM_CATEGORIES: Record<string, string> = {
  [CATEGORY.service]: 'Las citas se cobran desde la Agenda.',
  [CATEGORY.serviceVoid]: 'Las citas cobradas se anulan desde la Agenda.',
  [CATEGORY.adjustment]: 'Los ajustes salen de la revisión del arqueo.',
  [CATEGORY.payroll]: 'La nómina se paga desde Equipo.',
  Nómina: 'La nómina se paga desde Equipo.',
};

/** Pagar algo por adelantado a una trabajadora es un anticipo: se descuenta de su próxima nómina. */
const WORKER_PAYMENT_CATEGORIES: string[] = [CATEGORY.advance, 'Pago a Trabajadora'];

interface MovementInput {
  type?: string;
  amount?: unknown;
  description?: string;
  category?: string;
  paymentMethod?: string;
  specialistId?: string;
  serviceCategoryId?: string;
  serviceCategoryName?: string;
  date?: string;
}

interface ResolutionEntry {
  type: 'Ingreso' | 'Egreso';
  category: string;
  label: string;
}

/** Cómo se resuelve una diferencia de arqueo y qué movimientos deja. */
const RESOLUTIONS: Record<string, { only?: 'faltante' | 'sobrante'; entries: ResolutionEntry[]; worker?: boolean }> = {
  'Asumido por la Estética (Pérdida)': {
    only: 'faltante',
    entries: [{ type: 'Egreso', category: CATEGORY.adjustment, label: 'Faltante asumido por la estética' }],
  },
  'Gasto Menor No Anotado': {
    only: 'faltante',
    entries: [{ type: 'Egreso', category: CATEGORY.expense, label: 'Gasto no anotado' }],
  },
  'Reposición Responsable': {
    only: 'faltante',
    entries: [
      { type: 'Egreso', category: CATEGORY.adjustment, label: 'Faltante de caja' },
      { type: 'Ingreso', category: CATEGORY.adjustment, label: 'Faltante repuesto en efectivo' },
    ],
  },
  'Descuento de Nómina': {
    only: 'faltante',
    worker: true,
    entries: [{ type: 'Egreso', category: CATEGORY.advance, label: 'Faltante de caja por descontar de la nómina' }],
  },
  'Ajuste de Sobrante': {
    only: 'sobrante',
    entries: [{ type: 'Ingreso', category: CATEGORY.adjustment, label: 'Sobrante de caja' }],
  },
  // El dinero entra al cobrar la cita en la Agenda: anotarlo también aquí lo contaría dos veces.
  'Pago Olvidado': { only: 'sobrante', entries: [] },
  'Error de Facturación / Digitador': { entries: [] },
};

export interface PendingPayroll {
  specialistId: string;
  services: { id: string; date: string; clientName: string; serviceName: string; price: number; commissionAmount: number }[];
  returned: { id: string; date: string; clientName: string; serviceName: string; commissionAmount: number }[];
  advances: { id: string; date: string; description: string; amount: number }[];
  firstPaidAt: Date | null;
  grossRevenue: number;
  commissionEarned: number;
  reversalsDeducted: number;
  advancesDeducted: number;
  previousBalance: number;
  toPay: number;
  carriedBalance: number;
}

@Injectable()
export class CashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ops: OperationsService,
  ) {}

  // ----------------------------------------------------
  // TURNOS DE CAJA
  // ----------------------------------------------------
  async getActiveSession() {
    return this.prisma.cashSession.findFirst({
      where: { status: 'Abierta' },
      include: { transactions: { orderBy: { date: 'desc' } } },
    });
  }

  async getAllSessions() {
    return this.prisma.cashSession.findMany({
      include: { transactions: { orderBy: { date: 'desc' } } },
      orderBy: { openedAt: 'desc' },
      take: 50,
    });
  }

  async openSession(data: { responsibleId?: string; initialBase?: unknown; notes?: string }, actor: Actor) {
    const initialBase = parseAmount(data.initialBase ?? 0, 'La base inicial de caja', { allowZero: true });

    return this.ops.run(actor, 'caja.abrir', async (tx) => {
      const active = await findOpenSession(tx);
      if (active) {
        throw new BadRequestException(`Ya hay un turno de caja abierto, a cargo de ${active.responsibleName}.`);
      }
      const responsible = data.responsibleId
        ? await tx.teamMember.findFirst({ where: { id: String(data.responsibleId), deletedAt: null } })
        : null;
      const previous = await tx.cashSession.findFirst({ where: { status: 'Cerrada' }, orderBy: { closedAt: 'desc' } });

      const session = await tx.cashSession.create({
        data: {
          responsibleId: responsible?.id || actor.id,
          responsibleName: responsible?.name || actor.name,
          initialBase,
          closingNotes: sanitizeString(data.notes || 'Apertura de Turno', 300),
          status: 'Abierta',
        },
      });
      const lastCount = previous?.actualCash ?? null;
      await this.ops.audit(
        tx,
        actor,
        'CAJA_ABIERTA',
        `Abrió la caja con ${toCOP(initialBase)} de base, a cargo de ${session.responsibleName}` +
          (lastCount !== null && lastCount !== initialBase ? ` (el turno anterior cerró con ${toCOP(lastCount)} contados)` : ''),
        { turnoId: session.id, baseInicial: initialBase, contadoEnCierreAnterior: lastCount },
      );
      return session;
    });
  }

  /** Arqueo ciego: el conteo queda guardado antes de mostrar cuánto debía haber. */
  async closeSession(data: { actualCash?: unknown; closingNotes?: string; notes?: string }, actor: Actor) {
    const actualCash = parseAmount(data.actualCash, 'El conteo físico de efectivo', { allowZero: true });
    const closingNotes = sanitizeString(data.closingNotes ?? data.notes ?? '', 300);

    return this.ops.run(actor, 'caja.cerrar', async (tx) => {
      const active = await findOpenSession(tx);
      if (!active) throw new BadRequestException('No hay ningún turno de caja abierto para cerrar.');

      const movements = await tx.transaction.findMany({ where: { sessionId: active.id } });
      const cashInflows = sum(movements, (t) => Math.max(0, cashDelta(t)));
      const cashOutflows = sum(movements, (t) => Math.max(0, -cashDelta(t)));
      const expectedCash = active.initialBase + cashInflows - cashOutflows;
      const difference = actualCash - expectedCash;

      const session = await tx.cashSession.update({
        where: { id: active.id },
        data: {
          expectedCash,
          actualCash,
          difference,
          status: 'Cerrada',
          isReconciled: difference === 0,
          reconciliationStatus: difference === 0 ? 'Cuadrada Perfecta' : 'Pendiente Reconciliación',
          closingNotes,
          closedAt: new Date(),
        },
      });
      const result =
        difference === 0 ? 'cuadró exacta' : difference < 0 ? `faltan ${toCOP(-difference)}` : `sobran ${toCOP(difference)}`;
      await this.ops.audit(
        tx,
        actor,
        'CAJA_CERRADA',
        `Cerró la caja de ${active.responsibleName}: contó ${toCOP(actualCash)}, debía haber ${toCOP(expectedCash)} (${result})`,
        { turnoId: active.id, baseInicial: active.initialBase, entradas: cashInflows, salidas: cashOutflows, expectedCash, actualCash, difference, notas: closingNotes },
      );
      return { ...session, cashInflows, cashOutflows };
    });
  }

  /** Quien cerró con diferencia explica qué pasó. Se escribe una sola vez. */
  async explainDifference(id: string, rawNote: unknown, actor: Actor) {
    const note = sanitizeString(rawNote, 300);
    if (!note) throw new BadRequestException('Escribe qué pasó con la diferencia.');

    return this.ops.run(actor, `caja.explicar:${id}`, async (tx) => {
      const session = await tx.cashSession.findUnique({ where: { id } });
      if (!session) throw new NotFoundException('Turno de caja no encontrado.');
      if (session.status !== 'Cerrada' || !session.difference) {
        throw new BadRequestException('Este turno no tiene una diferencia por explicar.');
      }
      if (session.differenceNote) throw new BadRequestException('La explicación de este turno ya fue registrada.');

      const updated = await tx.cashSession.update({ where: { id }, data: { differenceNote: note } });
      await this.ops.audit(tx, actor, 'CAJA_DIFERENCIA_EXPLICADA', `Explicó la diferencia de ${toCOP(session.difference)}: ${note}`, {
        turnoId: id,
      });
      return updated;
    });
  }

  async reconcileSession(id: string, data: { resolutionType?: string; reason?: string }, actor: Actor) {
    const resolutionType = String(data.resolutionType || '').trim();
    const resolution = RESOLUTIONS[resolutionType];
    if (!resolution) throw new BadRequestException('Elige cómo se resolvió la diferencia.');
    const reason = sanitizeString(data.reason, 250);
    if (!reason) throw new BadRequestException('Debes indicar el motivo de la reconciliación.');

    return this.ops.run(actor, `caja.reconciliar:${id}`, async (tx) => {
      const session = await tx.cashSession.findUnique({ where: { id } });
      if (!session) throw new NotFoundException('Turno de caja no encontrado.');
      if (session.status !== 'Cerrada') throw new BadRequestException('Primero cierra el turno de caja.');
      if (session.isReconciled) throw new BadRequestException('Este arqueo de caja ya fue reconciliado.');

      // El monto y el signo salen del arqueo guardado, no de la pantalla.
      const difference = session.difference || 0;
      const kind = difference < 0 ? 'faltante' : 'sobrante';
      if (resolution.only && resolution.only !== kind) {
        throw new BadRequestException(`Esa solución es para un ${resolution.only} y este turno tiene un ${kind}.`);
      }
      let worker: { id: string; name: string } | null = null;
      if (resolution.worker) {
        worker = await tx.teamMember.findUnique({ where: { id: session.responsibleId }, select: { id: true, name: true } });
        if (!worker) {
          throw new BadRequestException(
            `${session.responsibleName} no es una especialista del equipo: no hay nómina de la cual descontar.`,
          );
        }
      }

      const entries =
        resolutionType === 'Error de Facturación / Digitador'
          ? [{ type: kind === 'faltante' ? 'Egreso' : 'Ingreso', category: CATEGORY.adjustment, label: 'Error de digitación' }]
          : resolution.entries;
      const amount = Math.abs(difference);
      const now = new Date();
      for (const entry of entries) {
        await tx.transaction.create({
          data: {
            sessionId: session.id,
            type: entry.type,
            amount,
            category: entry.category,
            paymentMethod: 'Efectivo',
            description: sanitizeString(`${entry.label} (turno de ${session.responsibleName}): ${reason}`, 250),
            specialistId: worker?.id || null,
            specialistName: worker?.name || null,
            createdBy: actor.name,
            date: now,
          },
        });
      }

      const updated = await tx.cashSession.update({
        where: { id },
        data: {
          isReconciled: true,
          reconciliationId: `rec-${now.getTime()}`,
          reconciliationStatus: 'Reconciliada & Cuadrada',
          resolutionType,
          resolutionReason: reason,
          reconciledBy: actor.name,
          reconciledAt: now,
        },
      });
      await this.ops.audit(
        tx,
        actor,
        'CAJA_RECONCILIADA',
        `Resolvió un ${kind} de ${toCOP(amount)} del turno de ${session.responsibleName} (${resolutionType}): ${reason}`,
        { turnoId: id, difference, resolutionType },
      );
      return updated;
    });
  }

  // ----------------------------------------------------
  // MOVIMIENTOS
  // ----------------------------------------------------
  async getTransactions(limit = 300) {
    return this.prisma.transaction.findMany({
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: Math.min(Math.max(Number(limit) || 300, 1), 1000),
      include: { reversedBy: { select: { id: true, date: true } } },
    });
  }

  /**
   * Turno y fecha de un movimiento. El efectivo exige turno abierto y una fecha dentro de él (si no,
   * el arqueo no cuadraría); los demás medios se pueden anotar con fecha anterior, nunca futura.
   */
  private async placeMovement(tx: Tx, paymentMethod: string, dateInput: string | undefined, purpose: string) {
    const today = getTodayBogotaStr();
    const day = dateInput ? assertDateStr(dateInput, 'La fecha del movimiento') : today;
    if (day > today) throw new BadRequestException('La fecha del movimiento no puede ser futura.');

    const isCash = isCashMethod(paymentMethod);
    const session = isCash ? await requireOpenSession(tx, purpose) : await findOpenSession(tx);
    const sessionDay = session ? toBogotaDateStr(session.openedAt) : today;

    if (isCash && day < sessionDay) {
      throw new BadRequestException(
        `El turno de caja abierto empezó el ${sessionDay}: un movimiento en efectivo no puede tener fecha anterior.`,
      );
    }
    if (day < addDays(today, -366)) {
      throw new BadRequestException('La fecha del movimiento es de hace más de un año. Revisa el año.');
    }
    return {
      sessionId: session && day >= sessionDay ? session.id : null,
      date: day === today ? new Date() : parseBogotaDateToDate(day)!,
      backdated: day !== today ? day : null,
    };
  }

  private async insertMovement(
    actor: Actor,
    operation: string,
    data: Omit<Prisma.TransactionUncheckedCreateInput, 'sessionId' | 'date'> & { paymentMethod: string },
    dateInput: string | undefined,
    audit: { action: string; summary: string },
  ): Promise<Transaction> {
    return this.ops.run(actor, operation, async (tx) => {
      const place = await this.placeMovement(tx, data.paymentMethod, dateInput, 'registrar movimientos en efectivo');
      const created = await tx.transaction.create({
        data: { ...data, sessionId: place.sessionId, date: place.date, createdBy: actor.name },
      });
      await this.ops.audit(
        tx,
        actor,
        audit.action,
        audit.summary + (place.backdated ? `, con fecha ${place.backdated}` : ''),
        { movimientoId: created.id, tipo: created.type, monto: created.amount, categoria: created.category, medio: created.paymentMethod },
      );
      return created;
    });
  }

  async createTransaction(data: MovementInput, actor: Actor): Promise<Transaction> {
    const type = data.type;
    if (type !== 'Ingreso' && type !== 'Egreso') {
      throw new BadRequestException('Indica si el movimiento es un ingreso o un egreso.');
    }
    const category = sanitizeString(data.category, 80) || (type === 'Ingreso' ? 'Otros Ingresos' : CATEGORY.expense);
    if (type === 'Egreso' && WORKER_PAYMENT_CATEGORIES.includes(category)) {
      return this.createAdvance({ ...data, notes: data.description }, actor);
    }
    if (SYSTEM_CATEGORIES[category] || WORKER_PAYMENT_CATEGORIES.includes(category)) {
      throw new BadRequestException(SYSTEM_CATEGORIES[category] || 'Un pago a una trabajadora es un egreso.');
    }

    const amount = parseAmount(data.amount, 'El monto');
    const description = sanitizeString(data.description, 250);
    if (!description) throw new BadRequestException('La descripción del movimiento es obligatoria.');
    const paymentMethod = cleanPaymentMethod(data.paymentMethod);

    return this.insertMovement(
      actor,
      'caja.movimiento',
      {
        type,
        amount,
        description,
        category,
        paymentMethod,
        serviceCategoryId: data.serviceCategoryId ? String(data.serviceCategoryId).slice(0, 60) : null,
        serviceCategoryName: sanitizeString(data.serviceCategoryName, 80) || null,
      },
      data.date,
      {
        action: type === 'Ingreso' ? 'INGRESO_REGISTRADO' : 'GASTO_REGISTRADO',
        summary: `Registró un ${type === 'Ingreso' ? 'ingreso' : 'gasto'} de ${toCOP(amount)} en ${paymentMethod}: ${description} (${category})`,
      },
    );
  }

  /** Venta de un producto: baja el inventario y registra el ingreso en la misma operación. */
  async sellProduct(
    productId: string,
    data: { qty?: unknown; paymentMethod?: string; clientName?: string; notes?: string },
    actor: Actor,
  ) {
    const qty = Number(data.qty ?? 1);
    if (!Number.isInteger(qty) || qty <= 0 || qty > 1000) {
      throw new BadRequestException('La cantidad a vender debe ser un numero entero mayor a 0.');
    }
    const paymentMethod = cleanPaymentMethod(data.paymentMethod || 'Efectivo');
    const clientPart = data.clientName ? ` - ${sanitizeString(data.clientName, 80)}` : '';
    const notesPart = data.notes ? ` (${sanitizeString(data.notes, 100)})` : '';

    return this.ops.run(actor, `caja.venta-producto:${productId}`, async (tx) => {
      const product = await tx.product.findFirst({ where: { id: productId, deletedAt: null } });
      if (!product) throw new NotFoundException('Producto no encontrado.');
      if (product.active === false) throw new BadRequestException(`El producto "${product.name}" esta desactivado.`);
      if (product.stock < qty) {
        throw new BadRequestException(`Stock insuficiente para "${product.name}". Disponible: ${product.stock}, solicitado: ${qty}.`);
      }
      const unitPrice =
        product.salePrice && product.salePrice > 0 && product.salePrice < product.price ? product.salePrice : product.price;
      if (unitPrice <= 0) throw new BadRequestException(`El producto "${product.name}" no tiene precio.`);
      const total = unitPrice * qty;

      const place = await this.placeMovement(tx, paymentMethod, undefined, 'vender un producto en efectivo');
      const newStock = product.stock - qty;
      const updated = await tx.product.update({
        where: { id: product.id },
        data: { stock: newStock, status: newStock > 0 ? 'Disponible' : 'Agotado' },
      });
      const transaction = await tx.transaction.create({
        data: {
          type: 'Ingreso',
          amount: total,
          category: CATEGORY.productSale,
          paymentMethod,
          description: sanitizeString(`Venta Tienda: ${qty}x ${product.name}${clientPart}${notesPart}`, 250),
          productId: product.id,
          quantity: qty,
          sessionId: place.sessionId,
          date: place.date,
          createdBy: actor.name,
        },
      });
      await this.ops.audit(tx, actor, 'PRODUCTO_VENDIDO', `Vendio ${qty}x ${product.name} por ${toCOP(total)} en ${paymentMethod}`, {
        movimientoId: transaction.id,
        productoId: product.id,
        cantidad: qty,
      });
      return { product: updated, transaction, totalAmount: total };
    });
  }
  async createExpense(data: MovementInput, actor: Actor) {
    return this.createTransaction({ ...data, type: 'Egreso', category: data.category || CATEGORY.expense }, actor);
  }

  async createAdvance(
    data: { specialistId?: string; amount?: unknown; paymentMethod?: string; notes?: string; date?: string },
    actor: Actor,
  ): Promise<Transaction> {
    const specialistId = String(data.specialistId || '').trim();
    if (!specialistId) throw new BadRequestException('Elige a qué especialista se le entrega el dinero.');
    const specialist = await this.prisma.teamMember.findFirst({ where: { id: specialistId, deletedAt: null } });
    if (!specialist) throw new NotFoundException('Especialista no encontrada.');

    const amount = parseAmount(data.amount, 'El monto del anticipo');
    const notes = sanitizeString(data.notes, 180);
    const paymentMethod = cleanPaymentMethod(data.paymentMethod);

    return this.insertMovement(
      actor,
      'caja.anticipo',
      {
        type: 'Egreso',
        amount,
        category: CATEGORY.advance,
        paymentMethod,
        specialistId: specialist.id,
        specialistName: specialist.name,
        description: `Anticipo a ${specialist.name}${notes ? `: ${notes}` : ''}`,
      },
      data.date,
      {
        action: 'ANTICIPO_ENTREGADO',
        summary: `Entregó un anticipo de ${toCOP(amount)} en ${paymentMethod} a ${specialist.name}${notes ? `: ${notes}` : ''}`,
      },
    );
  }

  /**
   * Corrige un movimiento mal digitado: no lo borra, registra el movimiento contrario.
   * Las citas y la nómina tienen su propia anulación porque arrastran más datos.
   */
  async voidTransaction(id: string, rawReason: unknown, actor: Actor) {
    const reason = sanitizeString(rawReason, 150);
    if (!reason) throw new BadRequestException('Escribe por qué se anula este movimiento.');

    return this.ops.run(actor, `caja.anular:${id}`, async (tx) => {
      const original = await tx.transaction.findUnique({ where: { id }, include: { reversedBy: true } });
      if (!original) throw new NotFoundException('Movimiento no encontrado.');
      if (original.reversedBy) throw new BadRequestException('Este movimiento ya fue anulado.');
      if (original.reversalOfId) {
        throw new BadRequestException('Una anulación no se anula: registra el movimiento de nuevo.');
      }
      if (original.appointmentId) throw new BadRequestException('Este cobro se anula desde la cita, en la Agenda.');
      if (original.category === CATEGORY.payroll) throw new BadRequestException('Este pago se anula desde Equipo.');
      if (original.category === CATEGORY.adjustment) {
        throw new BadRequestException('Un ajuste de arqueo no se puede anular: el turno ya fue revisado.');
      }

      const place = await this.placeMovement(tx, original.paymentMethod, undefined, 'anular un movimiento en efectivo');
      const reversal = await tx.transaction.create({
        data: {
          type: original.type === 'Ingreso' ? 'Egreso' : 'Ingreso',
          amount: original.amount,
          category: original.category,
          paymentMethod: original.paymentMethod,
          description: sanitizeString(`ANULACIÓN de "${original.description}". Motivo: ${reason}`, 250),
          specialistId: original.specialistId,
          specialistName: original.specialistName,
          serviceCategoryId: original.serviceCategoryId,
          serviceCategoryName: original.serviceCategoryName,
          productId: original.productId,
          quantity: original.quantity,
          reversalOfId: original.id,
          sessionId: place.sessionId,
          date: place.date,
          createdBy: actor.name,
        },
      });

      let restocked: string | null = null;
      if (original.productId && original.quantity) {
        const product = await tx.product.findUnique({ where: { id: original.productId } });
        if (product) {
          await tx.product.update({
            where: { id: product.id },
            data: { stock: product.stock + original.quantity, status: 'Disponible' },
          });
          restocked = `${original.quantity} × ${product.name}`;
        }
      }
      await this.ops.audit(
        tx,
        actor,
        'MOVIMIENTO_ANULADO',
        `Anuló ${original.type === 'Ingreso' ? 'el ingreso' : 'el egreso'} de ${toCOP(original.amount)} "${original.description}": ${reason}` +
          (restocked ? ` (volvió al inventario: ${restocked})` : ''),
        { movimientoId: original.id, contraAsientoId: reversal.id },
      );
      return reversal;
    });
  }

  // ----------------------------------------------------
  // NÓMINA
  // ----------------------------------------------------
  async getPayrollRecords(specialistId?: string) {
    return this.prisma.payrollRecord.findMany({
      where: specialistId ? { specialistId } : undefined,
      orderBy: { authorizedAt: 'desc' },
      take: 100,
    });
  }

  /**
   * Lo que se le debe a cada especialista. Cada cita y cada anticipo se enlaza con la nómina que lo
   * incluyó, así nada se paga dos veces ni se olvida, sin importar en qué fecha se registró.
   */
  private async pendingByspecialist(db: Tx, until: Date, specialistId?: string): Promise<Map<string, PendingPayroll>> {
    const who = specialistId ? { specialistId } : {};
    const unpaid = await db.appointment.findMany({
      where: { ...who, status: 'Pagada', payrollRecordId: null, paidAt: { lte: until } },
      orderBy: { paidAt: 'asc' },
    });
    // Citas cuya comisión ya se pagó y después se anularon: hay que descontarla.
    const returned = await db.appointment.findMany({
      where: {
        ...who,
        status: 'Cancelada',
        paidAt: { not: null },
        canceledAt: { lte: until },
        payrollRecordId: { not: null },
        payrollReversalId: null,
      },
      orderBy: { canceledAt: 'asc' },
    });
    const advances = await db.transaction.findMany({
      where: {
        specialistId: specialistId || { not: null },
        category: CATEGORY.advance,
        payrollRecordId: null,
        date: { lte: until },
      },
      orderBy: { date: 'asc' },
    });
    const records = await db.payrollRecord.findMany({
      where: { ...who, status: 'Pagado' },
      orderBy: { authorizedAt: 'desc' },
      distinct: ['specialistId'],
      select: { specialistId: true, carriedBalance: true },
    });

    const result = new Map<string, PendingPayroll>();
    const of = (id: string): PendingPayroll => {
      let pending = result.get(id);
      if (!pending) {
        pending = {
          specialistId: id,
          services: [],
          returned: [],
          advances: [],
          firstPaidAt: null,
          grossRevenue: 0,
          commissionEarned: 0,
          reversalsDeducted: 0,
          advancesDeducted: 0,
          previousBalance: 0,
          toPay: 0,
          carriedBalance: 0,
        };
        result.set(id, pending);
      }
      return pending;
    };

    for (const app of unpaid) {
      const pending = of(app.specialistId);
      pending.firstPaidAt ??= app.paidAt;
      pending.grossRevenue += app.price;
      pending.commissionEarned += app.commissionAmount;
      pending.services.push({
        id: app.id,
        date: toBogotaDateStr(app.paidAt!),
        clientName: app.clientName,
        serviceName: app.serviceName,
        price: app.price,
        commissionAmount: app.commissionAmount,
      });
    }
    for (const app of returned) {
      const pending = of(app.specialistId);
      pending.reversalsDeducted += app.commissionAmount;
      pending.returned.push({
        id: app.id,
        date: toBogotaDateStr(app.canceledAt!),
        clientName: app.clientName,
        serviceName: app.serviceName,
        commissionAmount: app.commissionAmount,
      });
    }
    for (const t of advances) {
      const pending = of(t.specialistId!);
      pending.advancesDeducted += signedAmount(t);
      pending.advances.push({
        id: t.id,
        date: toBogotaDateStr(t.date),
        description: t.description,
        amount: signedAmount(t),
      });
    }
    for (const record of records) {
      if (record.carriedBalance !== 0) of(record.specialistId).previousBalance = record.carriedBalance;
    }
    for (const pending of result.values()) {
      const net =
        pending.commissionEarned - pending.reversalsDeducted - pending.advancesDeducted + pending.previousBalance;
      pending.toPay = Math.max(0, net);
      pending.carriedBalance = Math.min(0, net);
    }
    return result;
  }

  /** Hasta cuándo cuenta la nómina: hoy (este instante) o el final de un día anterior. */
  private payrollCutoff(periodEnd?: string): Date {
    const today = getTodayBogotaStr();
    const day = periodEnd ? assertDateStr(periodEnd, 'La fecha de corte') : today;
    if (day > today) throw new BadRequestException('La fecha de corte no puede ser futura.');
    return day === today ? new Date() : bogotaRange(day).lte;
  }

  /** Vista previa de la nómina: los mismos números con los que se paga. */
  async getPendingPayroll(periodEnd?: string) {
    const until = this.payrollCutoff(periodEnd);
    const [pending, members] = await Promise.all([
      this.pendingByspecialist(this.prisma, until),
      this.prisma.teamMember.findMany({ select: { id: true, name: true, commissionRate: true, active: true } }),
    ]);
    const names = new Map(members.map((m) => [m.id, m]));
    return {
      until,
      specialists: [...pending.values()].map((p) => ({ ...p, specialistName: names.get(p.specialistId)?.name || 'Especialista' })),
    };
  }

  async settlePayroll(
    data: { specialistId?: string; periodEnd?: string; paymentMethod?: string; notes?: string; expectedNet?: unknown },
    actor: Actor,
  ) {
    const specialistId = String(data.specialistId || '').trim();
    if (!specialistId) throw new BadRequestException('Debes indicar la especialista a liquidar.');
    const until = this.payrollCutoff(data.periodEnd);
    const paymentMethod = cleanPaymentMethod(data.paymentMethod);
    const notes = sanitizeString(data.notes, 100);

    return this.ops.run(actor, `nomina.pagar:${specialistId}`, async (tx) => {
      const specialist = await tx.teamMember.findUnique({ where: { id: specialistId } });
      if (!specialist) throw new NotFoundException('Especialista no encontrada.');

      const pending = (await this.pendingByspecialist(tx, until, specialistId)).get(specialistId);
      if (!pending || (pending.services.length === 0 && pending.toPay === 0)) {
        throw new BadRequestException(`${specialist.name} no tiene comisiones pendientes por pagar.`);
      }
      if (data.expectedNet !== undefined && data.expectedNet !== null && Number(data.expectedNet) !== pending.toPay) {
        throw new ConflictException(
          `El valor a pagar cambió mientras revisabas: ahora es ${toCOP(pending.toPay)}. Míralo de nuevo y confirma.`,
        );
      }

      const place =
        pending.toPay > 0 ? await this.placeMovement(tx, paymentMethod, undefined, 'pagar la nómina en efectivo') : null;
      const now = new Date();
      const record = await tx.payrollRecord.create({
        data: {
          specialistId: specialist.id,
          specialistName: specialist.name,
          periodStart: pending.firstPaidAt || until,
          periodEnd: until,
          totalServicesCount: pending.services.length,
          grossRevenue: pending.grossRevenue,
          advancesDeducted: pending.advancesDeducted,
          reversalsDeducted: pending.reversalsDeducted,
          previousBalance: pending.previousBalance,
          carriedBalance: pending.carriedBalance,
          netCommissionTotal: pending.toPay,
          paymentMethod,
          status: 'Pagado',
          authorizedBy: actor.name,
          authorizedAt: now,
        },
      });

      const ids = (rows: { id: string }[]) => ({ id: { in: rows.map((row) => row.id) } });
      await tx.appointment.updateMany({ where: ids(pending.services), data: { payrollRecordId: record.id } });
      await tx.appointment.updateMany({ where: ids(pending.returned), data: { payrollReversalId: record.id } });
      await tx.transaction.updateMany({ where: ids(pending.advances), data: { payrollRecordId: record.id } });

      const breakdown =
        `${pending.services.length} servicios, comisión ${toCOP(pending.commissionEarned)}` +
        (pending.advancesDeducted ? `, anticipos -${toCOP(pending.advancesDeducted)}` : '') +
        (pending.reversalsDeducted ? `, citas anuladas -${toCOP(pending.reversalsDeducted)}` : '') +
        (pending.previousBalance ? `, saldo anterior ${toCOP(pending.previousBalance)}` : '');
      const transaction = place
        ? await tx.transaction.create({
            data: {
              sessionId: place.sessionId,
              date: now,
              type: 'Egreso',
              category: CATEGORY.payroll,
              amount: pending.toPay,
              paymentMethod,
              specialistId: specialist.id,
              specialistName: specialist.name,
              payrollRecordId: record.id,
              description: sanitizeString(`Nómina de ${specialist.name} (${breakdown})${notes ? ` - ${notes}` : ''}`, 250),
              createdBy: actor.name,
            },
          })
        : null;

      await this.ops.audit(
        tx,
        actor,
        'NOMINA_PAGADA',
        `Pagó ${toCOP(pending.toPay)} de nómina a ${specialist.name} en ${paymentMethod} (${breakdown})` +
          (pending.carriedBalance ? `. Queda debiendo ${toCOP(-pending.carriedBalance)} para la próxima` : ''),
        { nominaId: record.id, especialistaId: specialist.id },
      );
      return {
        payrollRecord: record,
        transaction,
        commissionEarned: pending.commissionEarned,
        advancesDeducted: pending.advancesDeducted,
        reversalsDeducted: pending.reversalsDeducted,
        previousBalance: pending.previousBalance,
        carriedBalance: pending.carriedBalance,
        netCommissionTotal: pending.toPay,
      };
    });
  }

  /** Anula la última nómina de una especialista: devuelve el pago y deja sus citas y anticipos pendientes otra vez. */
  async voidPayroll(id: string, rawReason: unknown, actor: Actor) {
    const reason = sanitizeString(rawReason, 150);
    if (!reason) throw new BadRequestException('Escribe por qué se anula esta nómina.');

    return this.ops.run(actor, `nomina.anular:${id}`, async (tx) => {
      const record = await tx.payrollRecord.findUnique({ where: { id }, include: { transactions: true } });
      if (!record) throw new NotFoundException('Nómina no encontrada.');
      if (record.status === 'Anulado') throw new BadRequestException('Esta nómina ya fue anulada.');
      const newer = await tx.payrollRecord.findFirst({
        where: { specialistId: record.specialistId, status: 'Pagado', authorizedAt: { gt: record.authorizedAt } },
      });
      if (newer) {
        throw new BadRequestException(`Primero anula la nómina más reciente de ${record.specialistName}.`);
      }

      const payment = record.transactions.find((t) => t.category === CATEGORY.payroll && !t.reversalOfId);
      const place = payment
        ? await this.placeMovement(tx, payment.paymentMethod, undefined, 'devolver a caja el pago de la nómina')
        : null;

      const now = new Date();
      const updated = await tx.payrollRecord.update({
        where: { id },
        data: { status: 'Anulado', voidedAt: now, voidedBy: actor.name, voidReason: reason },
      });
      await tx.appointment.updateMany({ where: { payrollRecordId: id }, data: { payrollRecordId: null } });
      await tx.appointment.updateMany({ where: { payrollReversalId: id }, data: { payrollReversalId: null } });
      await tx.transaction.updateMany({
        where: { payrollRecordId: id, category: CATEGORY.advance },
        data: { payrollRecordId: null },
      });
      const transaction =
        payment && place
          ? await tx.transaction.create({
              data: {
                sessionId: place.sessionId,
                date: now,
                type: 'Ingreso',
                category: CATEGORY.payroll,
                amount: payment.amount,
                paymentMethod: payment.paymentMethod,
                specialistId: payment.specialistId,
                specialistName: payment.specialistName,
                payrollRecordId: id,
                reversalOfId: payment.id,
                description: sanitizeString(`ANULACIÓN de nómina de ${record.specialistName}. Motivo: ${reason}`, 250),
                createdBy: actor.name,
              },
            })
          : null;

      await this.ops.audit(
        tx,
        actor,
        'NOMINA_ANULADA',
        `Anuló la nómina de ${record.specialistName} por ${toCOP(record.netCommissionTotal)}: ${reason}`,
        { nominaId: id, contraAsientoId: transaction?.id || null },
      );
      return { payrollRecord: updated, transaction };
    });
  }
}

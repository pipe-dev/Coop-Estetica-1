import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  toBogotaDateStr,
  getTodayBogotaStr,
  parseBogotaDateToDate,
  getBogotaYearMonth,
} from '../common/utils/bogota-date';
import { sanitizeString } from '../common/utils/sanitizer';

@Injectable()
export class CashService {
  constructor(private prisma: PrismaService) {}

  private runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const p = this.prisma as any;
    if (typeof p.$transaction === 'function') {
      return p.$transaction(fn, { isolationLevel: 'Serializable' });
    }
    return fn(p);
  }

  private assertAmount(val: unknown, options: { allowZero?: boolean; label: string }): number {
    if (val === undefined || val === null || val === '') {
      throw new BadRequestException(`${options.label} es obligatorio.`);
    }
    const num = Math.round(Number(val));
    if (!Number.isFinite(num)) {
      throw new BadRequestException(`${options.label} debe ser un valor numérico válido.`);
    }
    if (options.allowZero ? num < 0 : num <= 0) {
      throw new BadRequestException(
        options.allowZero
          ? `${options.label} no puede ser negativo.`
          : `${options.label} debe ser mayor a 0.`,
      );
    }
    return num;
  }

  private isCashMethod(method?: string | null): boolean {
    if (!method) return true;
    return String(method).toLowerCase().includes('efectivo');
  }

  private isPayrollCategory(category?: string | null): boolean {
    return ['Liquidación Nómina', 'Nómina', 'Pago a Trabajadora'].includes(category || '');
  }

  private isAdvanceCategory(category?: string | null): boolean {
    return category === 'Anticipo Especialista';
  }

  private isExtraStoreIncome(t: any): boolean {
    if (!t || t.type !== 'Ingreso' || t.appointmentId) return false;
    const cat = t.category || '';
    if (['Ajuste de Caja', 'Servicio Estético', 'Servicios'].includes(cat)) return false;
    if (typeof t.description === 'string' && t.description.startsWith('Cobro Servicio:')) return false;
    return true;
  }

  private isPaidAppointment(app: any): boolean {
    return (
      !app?.isBlocked &&
      app?.status === 'Pagada' &&
      !app?.clientName?.includes('Espacio Bloqueado')
    );
  }

  async getActiveSession() {
    return this.prisma.cashSession.findFirst({
      where: { status: 'Abierta' },
      include: {
        transactions: {
          orderBy: { date: 'desc' },
        },
      },
    });
  }

  async getAllSessions() {
    return this.prisma.cashSession.findMany({
      include: {
        transactions: true,
      },
      orderBy: { openedAt: 'desc' },
      take: 50,
    });
  }

  async openSession(data: { responsibleId: string; responsibleName: string; initialBase: number; notes?: string }, user?: any) {
    const initialBase = this.assertAmount(data.initialBase ?? 0, {
      allowZero: true,
      label: 'La base inicial de caja',
    });

    return this.runTransaction(async (tx) => {
      const active = await tx.cashSession.findFirst({ where: { status: 'Abierta' } });
      if (active) {
        throw new BadRequestException('Ya existe un turno de caja abierto en el sistema.');
      }

      const session = await tx.cashSession.create({
        data: {
          responsibleId: sanitizeString(data.responsibleId || '1', 80),
          responsibleName: sanitizeString(data.responsibleName || 'Administración', 100),
          initialBase,
          closingNotes: sanitizeString(data.notes || 'Apertura de Turno', 300),
          status: 'Abierta',
        },
      });

      if (typeof tx.securityAuditLog?.create === 'function') {
        await tx.securityAuditLog.create({
          data: {
            userId: user?.id || null,
            userRole: user?.role || null,
            action: 'CASH_SESSION_OPENED',
            details: JSON.stringify({
              sessionId: session.id,
              responsibleName: session.responsibleName,
              initialBase,
              openedBy: user?.name || data.responsibleName || 'Administración',
            }),
            ipAddress: undefined,
          },
        });
      }

      return session;
    });
  }

  // ----------------------------------------------------
  // ARQUEO CIEGO: Cierre de Turno
  // ----------------------------------------------------
  async closeSession(data: { actualCash: number; closingNotes?: string; notes?: string }, user?: any) {
    const realCash = this.assertAmount(data.actualCash, {
      allowZero: true,
      label: 'El conteo físico de efectivo',
    });
    const cleanNotes = sanitizeString(data.closingNotes ?? data.notes ?? '', 300);

    return this.runTransaction(async (tx) => {
      const active = await tx.cashSession.findFirst({
        where: { status: 'Abierta' },
        include: { transactions: { orderBy: { date: 'desc' } } },
      });
      if (!active) {
        throw new BadRequestException('No hay ningún turno de caja abierto para cerrar.');
      }

      const cashInflows = (active.transactions || [])
        .filter((t: any) => t.type === 'Ingreso' && this.isCashMethod(t.paymentMethod))
        .reduce((acc: number, t: any) => acc + (Number(t.amount) || 0), 0);

      const cashOutflows = (active.transactions || [])
        .filter((t: any) => t.type === 'Egreso' && this.isCashMethod(t.paymentMethod))
        .reduce((acc: number, t: any) => acc + (Number(t.amount) || 0), 0);

      const expectedCash = Number(active.initialBase || 0) + cashInflows - cashOutflows;
      const difference = realCash - expectedCash;
      const isPerfect = difference === 0;

      const updated = await tx.cashSession.update({
        where: { id: active.id },
        data: {
          expectedCash,
          actualCash: realCash,
          difference,
          status: 'Cerrada',
          isReconciled: isPerfect,
          reconciliationStatus: isPerfect ? 'Cuadrada Perfecta' : 'Pendiente Reconciliación',
          closingNotes: cleanNotes,
          closedAt: new Date(),
        },
      });

      if (typeof tx.securityAuditLog?.create === 'function') {
        await tx.securityAuditLog.create({
          data: {
            userId: user?.id || null,
            userRole: user?.role || null,
            action: 'CASH_SESSION_CLOSED',
            details: JSON.stringify({
              sessionId: active.id,
              responsibleName: active.responsibleName,
              initialBase: active.initialBase,
              expectedCash,
              actualCash: realCash,
              difference,
              isPerfect,
              closedBy: user?.name || 'Administración',
              closingNotes: cleanNotes,
            }),
            ipAddress: undefined,
          },
        });
      }

      return updated;
    });
  }

  async reconcileSession(id: string, data: { resolutionType: string; amount: number; reason: string; resolvedBy: string }, user?: any) {
    const amount = this.assertAmount(data.amount ?? 0, {
      allowZero: true,
      label: 'El monto de ajuste',
    });
    const resolutionType = sanitizeString(data.resolutionType || 'Ajuste', 100);
    const reason = sanitizeString(data.reason || '', 250);
    if (!reason) {
      throw new BadRequestException('Debes indicar el motivo de la reconciliación.');
    }

    return this.runTransaction(async (tx) => {
      const session = await tx.cashSession.findUnique({ where: { id } });
      if (!session) throw new NotFoundException('Sesión de caja no encontrada.');
      if (session.isReconciled) {
        throw new BadRequestException('Este arqueo de caja ya fue reconciliado anteriormente.');
      }

      const recId = `rec-${Date.now()}`;
      const isInflow =
        resolutionType.includes('Sobrante') ||
        resolutionType.includes('Reposición') ||
        resolutionType.includes('Pago Olvidado');

      if (amount > 0 && typeof tx.transaction?.create === 'function') {
        await tx.transaction.create({
          data: {
            sessionId: session.id,
            type: isInflow ? 'Ingreso' : 'Egreso',
            amount,
            description: sanitizeString(`[Reconciliación de Caja] ${resolutionType}: ${reason} (Por: ${data.resolvedBy || 'Propietaria'})`, 250),
            category: 'Ajuste de Caja',
            paymentMethod: 'Efectivo',
          },
        });
      }

      const updated = await tx.cashSession.update({
        where: { id },
        data: {
          isReconciled: true,
          reconciliationId: recId,
          reconciliationStatus: 'Reconciliada & Cuadrada',
        },
      });

      if (typeof tx.securityAuditLog?.create === 'function') {
        await tx.securityAuditLog.create({
          data: {
            userId: user?.id || null,
            userRole: user?.role || null,
            action: 'CASH_RECONCILIATION',
            details: JSON.stringify({
              sessionId: session.id,
              reconciliationId: recId,
              resolutionType,
              amount,
              reason,
              resolvedBy: data.resolvedBy || user?.name || 'Propietaria',
            }),
            ipAddress: undefined,
          },
        });
      }

      return updated;
    });
  }

  // ----------------------------------------------------
  // TRANSACCIONES (Ingresos / Egresos)
  // ----------------------------------------------------
  async getTransactions(limit = 300) {
    const safeLimit = Math.min(Math.max(Number(limit) || 300, 1), 1000);
    return this.prisma.transaction.findMany({
      orderBy: { date: 'desc' },
      take: safeLimit,
    });
  }

  async createTransaction(data: {
    type: string;
    amount: number;
    description: string;
    category: string;
    paymentMethod: string;
    specialistId?: string;
    specialistName?: string;
    serviceCategoryId?: string;
    serviceCategoryName?: string;
    date?: string;
  }, user?: any) {
    const cleanType = data.type === 'Egreso' ? 'Egreso' : data.type === 'Ingreso' ? 'Ingreso' : '';
    if (!cleanType) {
      throw new BadRequestException('Tipo de transacción inválido (debe ser Ingreso o Egreso).');
    }
    const amount = this.assertAmount(data.amount, {
      allowZero: false,
      label: 'El monto de la transacción',
    });
    const description = sanitizeString(data.description || '', 250);
    if (!description) {
      throw new BadRequestException('La descripción del movimiento es obligatoria.');
    }

    const active = await this.getActiveSession();
    const isToday = data.date && String(data.date).trim() === getTodayBogotaStr();
    const parsedDate = isToday ? undefined : parseBogotaDateToDate(data.date);
    if (data.date && !isToday && !parsedDate) {
      throw new BadRequestException('La fecha proporcionada para la transacción no es válida.');
    }

    const created = await this.prisma.transaction.create({
      data: {
        sessionId: active?.id || null,
        type: cleanType,
        amount,
        description,
        category: sanitizeString(data.category || 'Servicios', 80),
        paymentMethod: sanitizeString(data.paymentMethod || 'Efectivo', 60) || 'Efectivo',
        specialistId: data.specialistId || null,
        specialistName: data.specialistName ? sanitizeString(data.specialistName, 100) : null,
        serviceCategoryId: data.serviceCategoryId || null,
        serviceCategoryName: data.serviceCategoryName ? sanitizeString(data.serviceCategoryName, 80) : null,
        ...(parsedDate ? { date: parsedDate } : {}),
      },
    });

    if (typeof this.prisma.securityAuditLog?.create === 'function') {
      await this.prisma.securityAuditLog.create({
        data: {
          userId: user?.id || null,
          userRole: user?.role || null,
          action: 'CASH_TRANSACTION_CREATED',
          details: JSON.stringify({
            transactionId: created.id,
            type: cleanType,
            amount,
            category: data.category || 'Servicios',
            description,
            paymentMethod: data.paymentMethod || 'Efectivo',
            createdBy: user?.name || 'Sistema',
          }),
          ipAddress: undefined,
        },
      });
    }

    return created;
  }

  // ----------------------------------------------------
  // RESUMEN DE KPI DE CAJA SIN TRUNCAMIENTO
  // ----------------------------------------------------
  async getCashSummary() {
    const todayStr = getTodayBogotaStr();
    const endDt = parseBogotaDateToDate(todayStr)!;
    const weekStartObj = new Date(endDt.getTime());
    weekStartObj.setDate(weekStartObj.getDate() - 6);
    const weekStartStr = toBogotaDateStr(weekStartObj);
    const monthStartStr = `${todayStr.slice(0, 7)}-01`;

    const allTx = await this.prisma.transaction.findMany({
      where: { category: { not: 'Ajuste de Caja' } },
      select: {
        type: true,
        amount: true,
        paymentMethod: true,
        date: true,
      },
    });

    const makeBucket = () => ({ income: 0, expenses: 0, net: 0 });
    const today = { ...makeBucket(), methodTotals: { efectivo: 0, transferencia: 0, tarjeta: 0 } };
    const week = makeBucket();
    const month = makeBucket();
    const allTime = makeBucket();

    for (const t of allTx) {
      const amount = Number(t.amount) || 0;
      const dStr = toBogotaDateStr(t.date);
      const isIncome = t.type === 'Ingreso';
      const isExpense = t.type === 'Egreso';

      if (isIncome) {
        allTime.income += amount;
        if (dStr >= monthStartStr && dStr <= todayStr) month.income += amount;
        if (dStr >= weekStartStr && dStr <= todayStr) week.income += amount;
        if (dStr === todayStr) {
          today.income += amount;
          const m = (t.paymentMethod || 'Efectivo').toLowerCase();
          if (m.includes('tarjeta') || m.includes('datáfono') || m.includes('datafono')) {
            today.methodTotals.tarjeta += amount;
          } else if (m.includes('efectivo')) {
            today.methodTotals.efectivo += amount;
          } else {
            today.methodTotals.transferencia += amount;
          }
        }
      } else if (isExpense) {
        allTime.expenses += amount;
        if (dStr >= monthStartStr && dStr <= todayStr) month.expenses += amount;
        if (dStr >= weekStartStr && dStr <= todayStr) week.expenses += amount;
        if (dStr === todayStr) today.expenses += amount;
      }
    }

    today.net = today.income - today.expenses;
    week.net = week.income - week.expenses;
    month.net = month.income - month.expenses;
    allTime.net = allTime.income - allTime.expenses;

    return { todayStr, weekStartStr, monthStartStr, today, week, month, allTime };
  }

  // ----------------------------------------------------
  // SUITE FINANCIERA: 1. PLANILLA DIARIA DE LIQUIDACIÓN
  // ----------------------------------------------------
  async getDailyMatrix(date?: string) {
    const targetDate = date || getTodayBogotaStr();

    const [rawAppointments, specialists, categories, dayTransactions] = await Promise.all([
      this.prisma.appointment.findMany({
        where: {
          date: targetDate,
          status: 'Pagada',
        },
        include: {
          service: {
            include: { category: true },
          },
          specialist: true,
        },
        orderBy: { time: 'asc' },
      }),
      this.prisma.teamMember.findMany({
        where: { active: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.serviceCategory.findMany({
        where: { active: true },
        orderBy: { order: 'asc' },
      }),
      this.prisma.transaction.findMany({
        where: {
          date: {
            gte: new Date(`${targetDate}T00:00:00.000-05:00`),
            lte: new Date(`${targetDate}T23:59:59.999-05:00`),
          },
        },
        orderBy: { date: 'asc' },
      }),
    ]);

    const appointments = rawAppointments.filter(app => this.isPaidAppointment(app));

    const serviceRows = appointments.map(app => {
      const price = Number(app.price) || 0;
      const commissionAmount = Number(app.commissionAmount) || 0;
      const supplyCost = Number(app.supplyCost) || 0;
      const aestheticAmount = app.aestheticAmount !== null && app.aestheticAmount !== undefined
        ? Number(app.aestheticAmount)
        : (price - commissionAmount);
      const paymentMethod = app.paymentMethod || 'Efectivo';
      const categoryName = app.service?.category?.name || 'Otros';

      return {
        id: app.id,
        clientName: app.clientName,
        serviceName: app.serviceName,
        categoryName,
        categoryId: app.service?.categoryId || null,
        price,
        commissionAmount,
        commissionRate: app.commissionRate,
        supplyCost,
        aestheticAmount,
        specialistId: app.specialistId,
        specialistName: app.specialistName,
        paymentMethod,
        time: app.time,
        status: app.status,
      };
    });

    const extraIncomes = dayTransactions
      .filter(t => this.isExtraStoreIncome(t) && toBogotaDateStr(t.date) === targetDate)
      .map(t => ({
        id: t.id,
        clientName: 'Tienda / Ingreso Directo',
        serviceName: t.description,
        categoryName: t.category || 'Venta de Productos',
        categoryId: t.serviceCategoryId || null,
        price: Number(t.amount) || 0,
        commissionAmount: 0,
        commissionRate: 0,
        supplyCost: 0,
        aestheticAmount: Number(t.amount) || 0,
        specialistId: t.specialistId || null,
        specialistName: t.specialistName || 'Tienda Virtual',
        paymentMethod: t.paymentMethod || 'Efectivo',
        time: 'Tienda / Caja',
        status: 'Pagada',
      }));

    const rows = [...serviceRows, ...extraIncomes];

    // Subtotales por especialista (solo servicios realizados)
    const specialistTotals: Record<string, { id: string; name: string; totalCommission: number; count: number }> = {};
    specialists.forEach(s => {
      specialistTotals[s.id] = { id: s.id, name: s.name, totalCommission: 0, count: 0 };
    });
    serviceRows.forEach(r => {
      if (specialistTotals[r.specialistId]) {
        specialistTotals[r.specialistId].totalCommission += r.commissionAmount;
        specialistTotals[r.specialistId].count += 1;
      }
    });

    // Gastos y anticipos del día
    const expenses = dayTransactions.filter(
      t =>
        t.type === 'Egreso' &&
        !this.isAdvanceCategory(t.category) &&
        !this.isPayrollCategory(t.category) &&
        t.category !== 'Ajuste de Caja',
    );
    const advances = dayTransactions.filter(t => this.isAdvanceCategory(t.category));

    const totalGross = rows.reduce((acc, r) => acc + r.price, 0);
    const totalSpecialists = rows.reduce((acc, r) => acc + r.commissionAmount, 0);
    const totalSupplies = rows.reduce((acc, r) => acc + r.supplyCost, 0);
    const subtotalAesthetic = rows.reduce((acc, r) => acc + r.aestheticAmount, 0);
    const totalExpenses = expenses.reduce((acc, e) => acc + (Number(e.amount) || 0), 0);
    const netAesthetic = subtotalAesthetic - totalExpenses;

    const electronicTotal = rows
      .filter(r => !this.isCashMethod(r.paymentMethod))
      .reduce((acc, r) => acc + r.price, 0);
    const cashTotal = rows
      .filter(r => this.isCashMethod(r.paymentMethod))
      .reduce((acc, r) => acc + r.price, 0);
    const efectivoDelDia = subtotalAesthetic - electronicTotal; // Idéntico a fórmula Excel (Total Día - Transacción)

    return {
      date: targetDate,
      categories: categories.map(c => ({ id: c.id, name: c.name })),
      specialists: specialists.map(s => ({ id: s.id, name: s.name })),
      rows,
      specialistTotals,
      expenses,
      advances,
      summary: {
        totalGross,
        totalSpecialists,
        totalSupplies,
        subtotalAesthetic,
        totalExpenses,
        netAesthetic,
        electronicTotal,
        cashTotal,
        efectivoDelDia,
      },
    };
  }

  // ----------------------------------------------------
  // SUITE FINANCIERA: 2. LIBRO MAYOR MENSUAL DE TESORERÍA
  // ----------------------------------------------------
  async getMonthlyLedger(year?: number, month?: number) {
    const bogotaNow = getBogotaYearMonth();
    const targetYear = year || bogotaNow.year;
    const targetMonth = month || bogotaNow.month;

    const monthStr = String(targetMonth).padStart(2, '0');
    const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();

    const [rawAppointments, transactions] = await Promise.all([
      this.prisma.appointment.findMany({
        where: {
          date: { startsWith: `${targetYear}-${monthStr}` },
          status: 'Pagada',
        },
      }),
      this.prisma.transaction.findMany({
        where: {
          date: {
            gte: new Date(`${targetYear}-${monthStr}-01T00:00:00.000-05:00`),
            lte: new Date(`${targetYear}-${monthStr}-${String(daysInMonth).padStart(2, '0')}T23:59:59.999-05:00`),
          },
        },
      }),
    ]);

    const appointments = rawAppointments.filter(app => this.isPaidAppointment(app));

    let runningCash = 0;
    const days: any[] = [];

    for (let d = 1; d <= daysInMonth; d++) {
      const dayStr = `${targetYear}-${monthStr}-${String(d).padStart(2, '0')}`;
      const dayApps = appointments.filter(a => a.date === dayStr);
      const dayTx = transactions.filter(t => toBogotaDateStr(t.date) === dayStr);
      const dayStoreIncomes = dayTx.filter(t => this.isExtraStoreIncome(t));

      const appEstetica = dayApps.reduce((acc, a) => {
        const aesthetic = a.aestheticAmount !== null && a.aestheticAmount !== undefined
          ? Number(a.aestheticAmount)
          : (Number(a.price) - Number(a.commissionAmount));
        return acc + aesthetic;
      }, 0);
      const storeIncomeTotal = dayStoreIncomes.reduce((acc, t) => acc + (Number(t.amount) || 0), 0);
      const totalDia = appEstetica + storeIncomeTotal;

      const appElectronic = dayApps
        .filter(a => !this.isCashMethod(a.paymentMethod))
        .reduce((acc, a) => acc + Number(a.price), 0);
      const storeElectronic = dayStoreIncomes
        .filter(t => !this.isCashMethod(t.paymentMethod))
        .reduce((acc, t) => acc + (Number(t.amount) || 0), 0);
      const transaccion = appElectronic + storeElectronic;

      const operatingExpenses = dayTx.filter(
        t =>
          t.type === 'Egreso' &&
          !this.isAdvanceCategory(t.category) &&
          !this.isPayrollCategory(t.category) &&
          t.category !== 'Insumos' &&
          t.category !== 'Ajuste de Caja',
      );
      const gastosDia = operatingExpenses.reduce((acc, t) => acc + (Number(t.amount) || 0), 0);
      const cashGastosDia = operatingExpenses
        .filter(t => this.isCashMethod(t.paymentMethod))
        .reduce((acc, t) => acc + (Number(t.amount) || 0), 0);

      const gastosSinRegistrar = dayTx
        .filter(t => t.category === 'Ajuste de Caja')
        .reduce((acc, t) => acc + (Number(t.amount) || 0), 0);

      const payrollTx = dayTx.filter(
        t => this.isPayrollCategory(t.category) || this.isAdvanceCategory(t.category),
      );
      const payrollCuts = payrollTx.map(t => ({
        specialistName: t.specialistName || 'Especialista',
        amount: Number(t.amount) || 0,
        description: t.description,
      }));

      const supplyTx = dayTx.filter(t => t.category === 'Insumos');
      const supplyRestocks = supplyTx.map(t => ({
        description: t.description,
        amount: Number(t.amount) || 0,
      }));

      const efectivoDia = (totalDia > 0 || transaccion > 0 || cashGastosDia > 0)
        ? (totalDia - transaccion - cashGastosDia)
        : 0;

      const cashPayrollDeductions = payrollTx
        .filter(t => this.isCashMethod(t.paymentMethod))
        .reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
      const cashSupplyDeductions = supplyTx
        .filter(t => this.isCashMethod(t.paymentMethod))
        .reduce((acc, s) => acc + (Number(s.amount) || 0), 0);

      runningCash += (efectivoDia - cashPayrollDeductions - cashSupplyDeductions);

      days.push({
        day: d,
        date: dayStr,
        totalDia,
        transaccion,
        gastosDia,
        gastosSinRegistrar,
        efectivoDia,
        efectivoReal: runningCash,
        payrollCuts,
        supplyRestocks,
        hasActivity:
          totalDia > 0 ||
          transaccion > 0 ||
          gastosDia > 0 ||
          payrollCuts.length > 0 ||
          supplyRestocks.length > 0,
      });
    }

    const totalMesEstetica = days.reduce((acc, d) => acc + d.totalDia, 0);
    const totalMesTransacciones = days.reduce((acc, d) => acc + d.transaccion, 0);
    const totalMesGastos = days.reduce((acc, d) => acc + d.gastosDia, 0);
    const totalMesEfectivo = days.reduce((acc, d) => acc + d.efectivoDia, 0);

    return {
      year: targetYear,
      month: targetMonth,
      days,
      totals: {
        totalMesEstetica,
        totalMesTransacciones,
        totalMesGastos,
        totalMesEfectivo,
        finalCashBalance: runningCash,
      },
    };
  }

  // ----------------------------------------------------
  // SUITE FINANCIERA: 3. FLUJO PERIÓDICO POR CATEGORÍAS
  // ----------------------------------------------------
  async getCategoryFlow(startDate?: string, endDate?: string) {
    const end = endDate || getTodayBogotaStr();
    const startObj = parseBogotaDateToDate(end) || new Date();
    startObj.setDate(startObj.getDate() - 6);
    const start = startDate || toBogotaDateStr(startObj);

    const [categories, rawAppointments, allPeriodTx] = await Promise.all([
      this.prisma.serviceCategory.findMany({
        where: { active: true },
        include: { services: true },
        orderBy: { order: 'asc' },
      }),
      this.prisma.appointment.findMany({
        where: {
          date: { gte: start, lte: end },
          status: 'Pagada',
        },
        include: {
          service: true,
        },
      }),
      this.prisma.transaction.findMany({
        where: {
          date: {
            gte: new Date(`${start}T00:00:00.000-05:00`),
            lte: new Date(`${end}T23:59:59.999-05:00`),
          },
        },
      }),
    ]);

    const appointments = rawAppointments.filter(app => this.isPaidAppointment(app));
    const egresos = allPeriodTx.filter(
      t =>
        t.type === 'Egreso' &&
        !this.isAdvanceCategory(t.category) &&
        !this.isPayrollCategory(t.category) &&
        t.category !== 'Ajuste de Caja',
    );
    const storeIncomes = allPeriodTx.filter(t => this.isExtraStoreIncome(t));

    // Index all services to categories so multi-service appointments split revenue cleanly
    const serviceToCategory = new Map<string, { categoryId: string; price: number }>();
    const incomeByCatId: Record<string, Record<string, number>> = {};
    categories.forEach(cat => {
      incomeByCatId[cat.id] = {};
      (cat.services || []).forEach((s: any) => {
        serviceToCategory.set(s.id, { categoryId: cat.id, price: Number(s.price) || 0 });
      });
    });

    appointments.forEach((a: any) => {
      const appTotal = Number(a.price) || 0;
      const ids: string[] = Array.isArray(a.serviceIds) && a.serviceIds.length > 0
        ? a.serviceIds
        : (a.serviceId ? [a.serviceId] : []);

      const matched = ids
        .map(id => serviceToCategory.get(id))
        .filter((x): x is { categoryId: string; price: number } => Boolean(x));

      if (matched.length > 0) {
        const catalogSum = matched.reduce((s, m) => s + m.price, 0);
        matched.forEach(m => {
          const share = catalogSum > 0 ? (appTotal * m.price) / catalogSum : appTotal / matched.length;
          incomeByCatId[m.categoryId][a.date] = (incomeByCatId[m.categoryId][a.date] || 0) + share;
        });
      } else {
        const fallbackCatId = a.service?.categoryId || (a.service as any)?.category?.id;
        if (fallbackCatId && incomeByCatId[fallbackCatId]) {
          incomeByCatId[fallbackCatId][a.date] = (incomeByCatId[fallbackCatId][a.date] || 0) + appTotal;
        }
      }
    });

    // Deduped expense attribution (precedence: exact ID -> exact name -> description match)
    const expensesByCatId: Record<string, any[]> = {};
    categories.forEach(cat => { expensesByCatId[cat.id] = []; });
    const claimedTx = new Set<any>();

    // Pass 1: exact serviceCategoryId
    for (const t of egresos) {
      if (t.serviceCategoryId && expensesByCatId[t.serviceCategoryId]) {
        expensesByCatId[t.serviceCategoryId].push(t);
        claimedTx.add(t);
      }
    }
    // Pass 2: exact serviceCategoryName
    for (const t of egresos) {
      if (claimedTx.has(t) || !t.serviceCategoryName) continue;
      const targetName = t.serviceCategoryName.trim().toLowerCase();
      const matchedCat = categories.find(c => c.name.trim().toLowerCase() === targetName);
      if (matchedCat) {
        expensesByCatId[matchedCat.id].push(t);
        claimedTx.add(t);
      }
    }
    // Pass 3: legacy description fallback (only if neither serviceCategoryId nor serviceCategoryName matched; longest name first)
    const catsByNameLength = [...categories].sort((a, b) => b.name.length - a.name.length);
    for (const t of egresos) {
      if (claimedTx.has(t) || t.serviceCategoryId || t.serviceCategoryName || !t.description) continue;
      const descLower = t.description.toLowerCase();
      const matchedCat = catsByNameLength.find(c => descLower.includes(c.name.trim().toLowerCase()));
      if (matchedCat) {
        expensesByCatId[matchedCat.id].push(t);
        claimedTx.add(t);
      }
    }

    const resultCategories = categories.map(cat => {
      const dateMap = incomeByCatId[cat.id] || {};
      const incomeEntries = Object.keys(dateMap)
        .sort()
        .map(d => ({ date: d, amount: Math.round(dateMap[d]) }));

      const expenseEntries = (expensesByCatId[cat.id] || []).map(t => ({
        date: toBogotaDateStr(t.date),
        description: t.description,
        amount: Number(t.amount) || 0,
      }));

      const totalIncome = incomeEntries.reduce((acc, i) => acc + i.amount, 0);
      const totalExpenses = expenseEntries.reduce((acc, e) => acc + e.amount, 0);
      const netMargin = totalIncome - totalExpenses;

      return {
        id: cat.id,
        name: cat.name,
        totalIncome,
        totalExpenses,
        netMargin,
        incomeEntries,
        expenseEntries,
      };
    });

    if (storeIncomes.length > 0) {
      const storeDateMap: Record<string, number> = {};
      storeIncomes.forEach(t => {
        const dStr = toBogotaDateStr(t.date);
        storeDateMap[dStr] = (storeDateMap[dStr] || 0) + (Number(t.amount) || 0);
      });
      const incomeEntries = Object.keys(storeDateMap)
        .sort()
        .map(d => ({ date: d, amount: storeDateMap[d] }));
      const totalIncome = incomeEntries.reduce((acc, i) => acc + i.amount, 0);
      resultCategories.push({
        id: 'store-products',
        name: 'Tienda Virtual / Productos',
        totalIncome,
        totalExpenses: 0,
        netMargin: totalIncome,
        incomeEntries,
        expenseEntries: [],
      });
    }

    const grandTotalIncome = resultCategories.reduce((acc, c) => acc + c.totalIncome, 0);
    const grandTotalExpenses = resultCategories.reduce((acc, c) => acc + c.totalExpenses, 0);
    const grandTotalNet = resultCategories.reduce((acc, c) => acc + c.netMargin, 0);

    return {
      startDate: start,
      endDate: end,
      categories: resultCategories,
      grandTotals: {
        income: grandTotalIncome,
        expenses: grandTotalExpenses,
        net: grandTotalNet,
      },
    };
  }

  // ----------------------------------------------------
  // SUITE FINANCIERA: 4. GASTOS, ANTICIPOS Y LIQUIDACIÓN DE NÓMINA
  // ----------------------------------------------------
  async createExpense(data: {
    amount: number;
    description: string;
    category?: string;
    paymentMethod?: string;
    serviceCategoryId?: string;
    serviceCategoryName?: string;
    date?: string;
  }, user?: any) {
    const created = await this.createTransaction({
      type: 'Egreso',
      amount: data.amount,
      description: data.description,
      category: data.category || 'Gastos Operativos',
      paymentMethod: data.paymentMethod || 'Efectivo',
      serviceCategoryId: data.serviceCategoryId,
      serviceCategoryName: data.serviceCategoryName,
      date: data.date,
    });

    if (typeof this.prisma.securityAuditLog?.create === 'function') {
      await this.prisma.securityAuditLog.create({
        data: {
          userId: user?.id || null,
          userRole: user?.role || null,
          action: 'CASH_EXPENSE_CREATED',
          details: JSON.stringify({
            transactionId: created.id,
            amount: data.amount,
            category: data.category || 'Gastos Operativos',
            description: data.description,
            paymentMethod: data.paymentMethod || 'Efectivo',
            createdBy: user?.name || 'Sistema',
          }),
          ipAddress: undefined,
        },
      });
    }

    return created;
  }

  async createAdvance(data: {
    specialistId: string;
    specialistName: string;
    amount: number;
    paymentMethod?: string;
    notes?: string;
    date?: string;
  }, user?: any) {
    const desc = data.notes
      ? `Anticipo a ${data.specialistName}: ${data.notes}`
      : `Anticipo de caja a ${data.specialistName}`;
    const created = await this.createTransaction({
      type: 'Egreso',
      amount: data.amount,
      description: desc,
      category: 'Anticipo Especialista',
      paymentMethod: data.paymentMethod || 'Efectivo',
      specialistId: data.specialistId,
      specialistName: data.specialistName,
      date: data.date,
    });

    if (typeof this.prisma.securityAuditLog?.create === 'function') {
      await this.prisma.securityAuditLog.create({
        data: {
          userId: user?.id || null,
          userRole: user?.role || null,
          action: 'CASH_ADVANCE_CREATED',
          details: JSON.stringify({
            transactionId: created.id,
            specialistId: data.specialistId,
            specialistName: data.specialistName,
            amount: data.amount,
            category: 'Anticipo Especialista',
            notes: data.notes || '',
            createdBy: user?.name || 'Sistema',
          }),
          ipAddress: undefined,
        },
      });
    }

    return created;
  }

  async getPayrollRecords(specialistId?: string) {
    return this.prisma.payrollRecord.findMany({
      where: specialistId ? { specialistId } : undefined,
      orderBy: { authorizedAt: 'desc' },
      take: 100,
    });
  }

  async settlePayroll(data: {
    specialistId: string;
    periodStart?: string;
    periodEnd?: string;
    paymentMethod?: string;
    authorizedBy?: string;
    notes?: string;
  }, user?: any) {
    if (!data.specialistId) {
      throw new BadRequestException('Debes indicar la especialista a liquidar.');
    }

    const todayStr = getTodayBogotaStr();
    const periodEndStr = data.periodEnd || todayStr;
    const periodStartStr = data.periodStart || '2026-01-01';
    const paymentMethod = sanitizeString(data.paymentMethod || 'Efectivo', 60) || 'Efectivo';

    return this.runTransaction(async (tx) => {
      const specialist = await tx.teamMember.findUnique({ where: { id: data.specialistId } });
      if (!specialist) throw new NotFoundException('Especialista no encontrada.');

      // Find latest settled period to avoid re-paying already settled dates
      const lastRecord = typeof tx.payrollRecord?.findFirst === 'function'
        ? await tx.payrollRecord.findFirst({
            where: { specialistId: specialist.id },
            orderBy: { periodEnd: 'desc' },
          })
        : null;

      const lastSettledStr = lastRecord ? toBogotaDateStr(lastRecord.periodEnd) : null;

      const candidateApps = await tx.appointment.findMany({
        where: {
          specialistId: specialist.id,
          status: 'Pagada',
          date: {
            gte: periodStartStr,
            lte: periodEndStr,
          },
        },
      });

      const unsettledApps = candidateApps.filter((a: any) => {
        if (!this.isPaidAppointment(a)) return false;
        if (lastSettledStr && a.date <= lastSettledStr) return false;
        return true;
      });

      if (unsettledApps.length === 0) {
        throw new BadRequestException(`${specialist.name} no tiene servicios pagados pendientes por liquidar en este período.`);
      }

      const grossRevenue = unsettledApps.reduce((acc: number, a: any) => acc + (Number(a.price) || 0), 0);
      const commissionEarned = unsettledApps.reduce((acc: number, a: any) => acc + (Number(a.commissionAmount) || 0), 0);

      const startDt = parseBogotaDateToDate(lastSettledStr || periodStartStr) || new Date();
      const endDt = parseBogotaDateToDate(periodEndStr) || new Date();

      const advanceEndDt = new Date(`${periodEndStr}T23:59:59.999-05:00`);
      const advanceTx = await tx.transaction.findMany({
        where: {
          specialistId: specialist.id,
          category: 'Anticipo Especialista',
          date: {
            gt: lastRecord ? lastRecord.authorizedAt : new Date('2020-01-01T00:00:00.000Z'),
            lte: advanceEndDt,
          },
        },
      });

      const advancesDeducted = advanceTx.reduce((acc: number, t: any) => acc + (Number(t.amount) || 0), 0);
      const netCommissionTotal = Math.max(0, commissionEarned - advancesDeducted);

      const payrollRecord = await tx.payrollRecord.create({
        data: {
          specialistId: specialist.id,
          specialistName: specialist.name,
          periodStart: startDt,
          periodEnd: endDt,
          totalServicesCount: unsettledApps.length,
          grossRevenue,
          advancesDeducted,
          netCommissionTotal,
          paymentMethod,
          status: 'Pagado',
          authorizedBy: sanitizeString(data.authorizedBy || user?.name || 'Catheryne Ríos (Propietaria)', 100),
        },
      });

      let transaction: any = null;
      if (netCommissionTotal > 0 && typeof tx.transaction?.create === 'function') {
        const activeSession = await tx.cashSession.findFirst({
          where: { status: 'Abierta' },
          orderBy: { openedAt: 'desc' },
        });
        const extraNote = data.notes ? ` (${sanitizeString(data.notes, 100)})` : '';
        transaction = await tx.transaction.create({
          data: {
            sessionId: activeSession?.id || null,
            type: 'Egreso',
            category: 'Liquidación Nómina',
            amount: netCommissionTotal,
            paymentMethod,
            specialistId: specialist.id,
            specialistName: specialist.name,
            description: sanitizeString(
              `Liquidación Nómina: ${specialist.name} (${unsettledApps.length} servicios, anticipos -$${advancesDeducted})${extraNote}`,
              250,
            ),
            date: new Date(),
          },
        });
      }

      if (typeof tx.securityAuditLog?.create === 'function') {
        await tx.securityAuditLog.create({
          data: {
            userId: user?.id || null,
            userRole: user?.role || null,
            action: 'PAYROLL_SETTLED',
            details: JSON.stringify({
              payrollRecordId: payrollRecord.id,
              specialistId: specialist.id,
              specialistName: specialist.name,
              grossRevenue,
              commissionEarned,
              advancesDeducted,
              netCommissionTotal,
              paymentMethod,
              periodStart: startDt,
              periodEnd: endDt,
              authorizedBy: payrollRecord.authorizedBy,
              settledBy: user?.name || 'Propietaria',
            }),
            ipAddress: undefined,
          },
        });
      }

      return { payrollRecord, transaction, commissionEarned, advancesDeducted, netCommissionTotal };
    });
  }
}

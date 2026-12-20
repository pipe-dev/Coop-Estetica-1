import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  addDays,
  assertDateStr,
  bogotaRange,
  clockToMinutes,
  getBogotaYearMonth,
  getTodayBogotaStr,
  toBogotaDateStr,
} from '../common/utils/bogota-date';
import { PrismaService } from '../prisma/prisma.service';
import { cashDelta, CATEGORY, isCashMethod, ledgerGroup, naturalType, signedAmount, sum } from './ledger';

type PaidAppointment = Prisma.AppointmentGetPayload<{ include: { service: { include: { category: true } } } }>;

/** Un cobro suma el día en que se cobró; su anulación resta el día en que se anuló. */
interface ServiceEntry {
  app: PaidAppointment;
  sign: 1 | -1;
  at: Date;
}

const STORE_ID = 'store-products';
const DIRECT_INCOME_ID = 'direct-income';
const GENERAL_ID = 'general-expenses';

function aestheticShare(app: PaidAppointment): number {
  return app.aestheticAmount ?? app.price - app.commissionAmount;
}

function groupByDay<T>(items: T[], date: (item: T) => Date): Map<string, T[]> {
  const days = new Map<string, T[]>();
  for (const item of items) {
    const day = toBogotaDateStr(date(item));
    const list = days.get(day);
    if (list) list.push(item);
    else days.set(day, [item]);
  }
  return days;
}

/** Vistas financieras. Solo leen: todo sale de los movimientos y las citas cobradas. */
@Injectable()
export class CashReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async serviceEntries(startDay: string, endDay: string): Promise<ServiceEntry[]> {
    const range = bogotaRange(startDay, endDay);
    const within = (date: Date | null) => Boolean(date) && date! >= range.gte && date! <= range.lte;

    const appointments = await this.prisma.appointment.findMany({
      where: {
        OR: [{ paidAt: range }, { paidAt: { not: null }, status: 'Cancelada', canceledAt: range }],
      },
      include: { service: { include: { category: true } } },
    });

    const entries: ServiceEntry[] = [];
    for (const app of appointments) {
      if (!app.paidAt) continue;
      if (within(app.paidAt)) entries.push({ app, sign: 1, at: app.paidAt });
      if (app.status === 'Cancelada' && within(app.canceledAt)) entries.push({ app, sign: -1, at: app.canceledAt! });
    }
    return entries;
  }

  // ----------------------------------------------------
  // RESUMEN DE INGRESOS Y EGRESOS
  // ----------------------------------------------------
  async getCashSummary() {
    const todayStr = getTodayBogotaStr();
    const weekStartStr = addDays(todayStr, -6);
    const monthStartStr = `${todayStr.slice(0, 7)}-01`;
    const since = weekStartStr < monthStartStr ? weekStartStr : monthStartStr;
    const ledger = { category: { not: CATEGORY.adjustment } };

    const [recent, totals, reversals] = await Promise.all([
      this.prisma.transaction.findMany({
        where: { ...ledger, date: bogotaRange(since, todayStr) },
        select: { type: true, amount: true, category: true, paymentMethod: true, reversalOfId: true, date: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: { ...ledger, reversalOfId: null },
        _sum: { amount: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['type'],
        where: { ...ledger, reversalOfId: { not: null } },
        _sum: { amount: true },
      }),
    ]);

    const bucket = () => ({ income: 0, expenses: 0, net: 0 });
    const today = { ...bucket(), methodTotals: { efectivo: 0, transferencia: 0, tarjeta: 0 } };
    const week = bucket();
    const month = bucket();

    for (const t of recent) {
      const day = toBogotaDateStr(t.date);
      const amount = signedAmount(t);
      const side = naturalType(t) === 'Ingreso' ? 'income' : 'expenses';
      if (day >= monthStartStr) month[side] += amount;
      if (day >= weekStartStr) week[side] += amount;
      if (day !== todayStr) continue;
      today[side] += amount;
      if (side === 'income') {
        const method = t.paymentMethod.toLowerCase();
        if (/tarjeta|dat[áa]fono/.test(method)) today.methodTotals.tarjeta += amount;
        else if (isCashMethod(method)) today.methodTotals.efectivo += amount;
        else today.methodTotals.transferencia += amount;
      }
    }

    const total = (rows: typeof totals, type: string) => rows.find((r) => r.type === type)?._sum.amount || 0;
    const allTime = {
      income: total(totals, 'Ingreso') - total(reversals, 'Egreso'),
      expenses: total(totals, 'Egreso') - total(reversals, 'Ingreso'),
      net: 0,
    };
    for (const period of [today, week, month, allTime]) period.net = period.income - period.expenses;

    return { todayStr, weekStartStr, monthStartStr, today, week, month, allTime };
  }

  // ----------------------------------------------------
  // 1. PLANILLA DIARIA DE LIQUIDACIÓN
  // ----------------------------------------------------
  async getDailyMatrix(date?: string) {
    const day = date ? assertDateStr(date) : getTodayBogotaStr();

    const [entries, activeSpecialists, categories, transactions] = await Promise.all([
      this.serviceEntries(day, day),
      this.prisma.teamMember.findMany({ where: { active: true, deletedAt: null }, orderBy: { name: 'asc' } }),
      this.prisma.serviceCategory.findMany({ where: { active: true, deletedAt: null }, orderBy: { order: 'asc' } }),
      this.prisma.transaction.findMany({ where: { date: bogotaRange(day) }, orderBy: { date: 'asc' } }),
    ]);

    const serviceRows = entries
      .map(({ app, sign }) => ({
        id: sign === 1 ? app.id : `${app.id}-anulada`,
        clientName: app.clientName,
        serviceName: sign === 1 ? app.serviceName : `ANULACIÓN: ${app.serviceName}`,
        categoryName: app.service?.category?.name || 'Otros',
        categoryId: app.service?.categoryId || null,
        price: sign * app.price,
        commissionAmount: sign * app.commissionAmount,
        commissionRate: app.commissionRate,
        supplyCost: sign * (app.supplyCost || 0),
        aestheticAmount: sign * aestheticShare(app),
        specialistId: app.specialistId as string | null,
        specialistName: app.specialistName,
        paymentMethod: app.paymentMethod || 'Efectivo',
        time: app.time,
        status: sign === 1 ? 'Pagada' : 'Anulada',
        isReversal: sign === -1,
      }))
      .sort((a, b) => Number(a.isReversal) - Number(b.isReversal) || clockToMinutes(a.time) - clockToMinutes(b.time));

    const directIncomes = transactions
      .filter((t) => ledgerGroup(t) === 'ingreso')
      .map((t) => ({
        id: t.id,
        clientName: t.category === CATEGORY.productSale ? 'Tienda' : 'Ingreso directo',
        serviceName: t.description,
        categoryName: t.category,
        categoryId: t.serviceCategoryId,
        price: signedAmount(t),
        commissionAmount: 0,
        commissionRate: 0,
        supplyCost: 0,
        aestheticAmount: signedAmount(t),
        specialistId: t.specialistId,
        specialistName: t.specialistName || (t.category === CATEGORY.productSale ? 'Tienda' : 'Caja'),
        paymentMethod: t.paymentMethod,
        time: 'Caja',
        status: t.reversalOfId ? 'Anulada' : 'Pagada',
        isReversal: Boolean(t.reversalOfId),
      }));

    const rows = [...serviceRows, ...directIncomes];

    // Una especialista que ya no está activa sigue apareciendo el día en que trabajó.
    const specialists = activeSpecialists.map((s) => ({ id: s.id, name: s.name }));
    for (const row of serviceRows) {
      if (!specialists.some((s) => s.id === row.specialistId)) {
        specialists.push({ id: row.specialistId as string, name: row.specialistName });
      }
    }
    const specialistTotals: Record<string, { id: string; name: string; totalCommission: number; count: number }> = {};
    for (const s of specialists) specialistTotals[s.id] = { ...s, totalCommission: 0, count: 0 };
    for (const row of serviceRows) {
      const totals = specialistTotals[row.specialistId as string];
      totals.totalCommission += row.commissionAmount;
      totals.count += row.isReversal ? -1 : 1;
    }

    const signed = (groups: string[]) =>
      transactions.filter((t) => groups.includes(ledgerGroup(t))).map((t) => ({ ...t, amount: signedAmount(t) }));
    const expenses = signed(['gasto', 'insumos']);
    const advances = signed(['anticipo']);

    const totalGross = sum(rows, (r) => r.price);
    const subtotalAesthetic = sum(rows, (r) => r.aestheticAmount);
    const totalExpenses = sum(expenses, (e) => e.amount);
    const electronicTotal = sum(rows, (r) => (isCashMethod(r.paymentMethod) ? 0 : r.price));

    return {
      date: day,
      categories: categories.map((c) => ({ id: c.id, name: c.name })),
      specialists,
      rows,
      specialistTotals,
      expenses,
      advances,
      summary: {
        totalGross,
        totalSpecialists: sum(rows, (r) => r.commissionAmount),
        totalSupplies: sum(rows, (r) => r.supplyCost),
        subtotalAesthetic,
        totalExpenses,
        netAesthetic: subtotalAesthetic - totalExpenses,
        electronicTotal,
        cashTotal: totalGross - electronicTotal,
        efectivoDelDia: subtotalAesthetic - electronicTotal, // Fórmula del Excel: Total Día - Transacción
      },
    };
  }

  // ----------------------------------------------------
  // 2. LIBRO MAYOR MENSUAL DE TESORERÍA
  // ----------------------------------------------------
  async getMonthlyLedger(yearInput?: number, monthInput?: number) {
    const current = getBogotaYearMonth();
    const year = yearInput ?? current.year;
    const month = monthInput ?? current.month;
    if (!Number.isInteger(year) || year < 2020 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
      throw new BadRequestException('El mes solicitado no es válido.');
    }

    const prefix = `${year}-${String(month).padStart(2, '0')}`;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const firstDay = `${prefix}-01`;
    const lastDay = `${prefix}-${String(daysInMonth).padStart(2, '0')}`;

    const [entries, transactions] = await Promise.all([
      this.serviceEntries(firstDay, lastDay),
      this.prisma.transaction.findMany({ where: { date: bogotaRange(firstDay, lastDay) }, orderBy: { date: 'asc' } }),
    ]);
    const entriesByDay = groupByDay(entries, (e) => e.at);
    const txByDay = groupByDay(transactions, (t) => t.date);

    let runningCash = 0;
    const days = Array.from({ length: daysInMonth }, (_, index) => {
      const date = `${prefix}-${String(index + 1).padStart(2, '0')}`;
      const dayEntries = entriesByDay.get(date) || [];
      const dayTx = txByDay.get(date) || [];
      const inGroup = (...groups: string[]) => dayTx.filter((t) => groups.includes(ledgerGroup(t)));

      const incomes = inGroup('ingreso');
      const expenses = inGroup('gasto');
      const totalDia =
        sum(dayEntries, (e) => e.sign * aestheticShare(e.app)) + sum(incomes, signedAmount);
      const transaccion =
        sum(dayEntries, (e) => (isCashMethod(e.app.paymentMethod) ? 0 : e.sign * e.app.price)) +
        sum(incomes, (t) => (isCashMethod(t.paymentMethod) ? 0 : signedAmount(t)));
      const gastosDia = sum(expenses, signedAmount);
      const gastosEfectivo = sum(expenses, (t) => (isCashMethod(t.paymentMethod) ? signedAmount(t) : 0));

      // Dinero físico: todo el efectivo que entró menos todo el que salió, incluidos anticipos,
      // nómina, insumos y ajustes de arqueo. No incluye la base con la que se abre cada turno.
      runningCash += sum(dayTx, cashDelta);

      return {
        day: index + 1,
        date,
        totalDia,
        transaccion,
        gastosDia,
        // Faltantes (+) y sobrantes (-) que aparecieron en los arqueos
        gastosSinRegistrar: sum(inGroup('ajuste'), (t) => (t.type === 'Egreso' ? t.amount : -t.amount)),
        efectivoDia: totalDia - transaccion - gastosEfectivo,
        efectivoReal: runningCash,
        payrollCuts: inGroup('nomina', 'anticipo').map((t) => ({
          specialistName: t.specialistName || 'Especialista',
          amount: signedAmount(t),
          description: t.description,
        })),
        supplyRestocks: inGroup('insumos').map((t) => ({ description: t.description, amount: signedAmount(t) })),
        hasActivity: dayEntries.length > 0 || dayTx.length > 0,
      };
    });

    return {
      year,
      month,
      days,
      totals: {
        totalMesEstetica: sum(days, (d) => d.totalDia),
        totalMesTransacciones: sum(days, (d) => d.transaccion),
        totalMesGastos: sum(days, (d) => d.gastosDia),
        totalMesEfectivo: sum(days, (d) => d.efectivoDia),
        finalCashBalance: runningCash,
      },
    };
  }

  // ----------------------------------------------------
  // 3. FLUJO PERIÓDICO POR CATEGORÍAS
  // ----------------------------------------------------
  async getCategoryFlow(startDate?: string, endDate?: string) {
    const end = endDate ? assertDateStr(endDate, 'La fecha final') : getTodayBogotaStr();
    const start = startDate ? assertDateStr(startDate, 'La fecha inicial') : addDays(end, -6);
    if (start > end) throw new BadRequestException('La fecha inicial no puede ser posterior a la final.');

    const [categories, entries, transactions] = await Promise.all([
      this.prisma.serviceCategory.findMany({
        include: { services: { select: { id: true, price: true } } },
        orderBy: { order: 'asc' },
      }),
      this.serviceEntries(start, end),
      this.prisma.transaction.findMany({ where: { date: bogotaRange(start, end) }, orderBy: { date: 'asc' } }),
    ]);

    type Bucket = {
      id: string;
      name: string;
      alwaysVisible: boolean;
      income: Map<string, number>;
      expenses: { date: string; description: string; amount: number }[];
    };
    const buckets = new Map<string, Bucket>();
    const addBucket = (id: string, name: string, alwaysVisible: boolean) =>
      buckets.set(id, { id, name, alwaysVisible, income: new Map(), expenses: [] });

    const serviceCategory = new Map<string, { categoryId: string; price: number }>();
    for (const category of categories) {
      addBucket(category.id, category.name, category.active !== false && !category.deletedAt);
      for (const s of category.services || []) {
        serviceCategory.set(s.id, { categoryId: category.id, price: Number(s.price) || 0 });
      }
    }
    addBucket(STORE_ID, 'Tienda Virtual / Productos', false);
    addBucket(DIRECT_INCOME_ID, 'Otros ingresos (sin cita)', false);
    addBucket(GENERAL_ID, 'Gastos generales', false);

    const addIncome = (id: string, day: string, amount: number) => {
      const income = (buckets.get(id) || buckets.get(DIRECT_INCOME_ID)!).income;
      income.set(day, (income.get(day) || 0) + amount);
    };

    // Una cita con varios servicios reparte su valor entre las categorías según el precio de catálogo.
    for (const { app, sign, at } of entries) {
      const day = toBogotaDateStr(at);
      const ids = app.serviceIds?.length ? app.serviceIds : app.serviceId ? [app.serviceId] : [];
      const parts = ids.map((id) => serviceCategory.get(id)).filter((part) => part !== undefined);
      if (parts.length === 0) {
        addIncome(app.service?.categoryId || DIRECT_INCOME_ID, day, sign * app.price);
        continue;
      }
      const catalogTotal = sum(parts, (part) => part.price);
      let pending = app.price;
      parts.forEach((part, index) => {
        const isLast = index === parts.length - 1;
        const share = catalogTotal > 0 ? (app.price * part.price) / catalogTotal : app.price / parts.length;
        const amount = isLast ? pending : Math.round(share); // La última se lleva el resto: la suma da exacta
        pending -= amount;
        addIncome(part.categoryId, day, sign * amount);
      });
    }

    const byName = new Map(categories.map((c) => [c.name.trim().toLowerCase(), c.id]));
    const longestNamesFirst = [...categories].sort((a, b) => b.name.length - a.name.length);
    for (const t of transactions) {
      const group = ledgerGroup(t);
      if (group === 'ingreso') {
        addIncome(t.category === CATEGORY.productSale ? STORE_ID : DIRECT_INCOME_ID, toBogotaDateStr(t.date), signedAmount(t));
      }
      if (group !== 'gasto' && group !== 'insumos') continue;

      // A qué categoría pertenece: por id, por nombre o, si no se eligió ninguna, por la descripción.
      let target = t.serviceCategoryId && buckets.has(t.serviceCategoryId) ? t.serviceCategoryId : undefined;
      if (!target && t.serviceCategoryName) target = byName.get(t.serviceCategoryName.trim().toLowerCase());
      if (!target && !t.serviceCategoryId && !t.serviceCategoryName) {
        const text = (t.description || '').toLowerCase();
        target = longestNamesFirst.find((c) => text.includes(c.name.trim().toLowerCase()))?.id;
      }
      buckets.get(target || GENERAL_ID)!.expenses.push({
        date: toBogotaDateStr(t.date),
        description: t.description,
        amount: signedAmount(t),
      });
    }

    const result = [...buckets.values()]
      .filter((b) => b.alwaysVisible || b.income.size > 0 || b.expenses.length > 0)
      .map((b) => {
        const incomeEntries = [...b.income.entries()].sort().map(([date, amount]) => ({ date, amount }));
        const totalIncome = sum(incomeEntries, (i) => i.amount);
        const totalExpenses = sum(b.expenses, (e) => e.amount);
        return {
          id: b.id,
          name: b.name,
          totalIncome,
          totalExpenses,
          netMargin: totalIncome - totalExpenses,
          incomeEntries,
          expenseEntries: b.expenses,
        };
      });

    return {
      startDate: start,
      endDate: end,
      categories: result,
      grandTotals: {
        income: sum(result, (c) => c.totalIncome),
        expenses: sum(result, (c) => c.totalExpenses),
        net: sum(result, (c) => c.netMargin),
      },
    };
  }
}

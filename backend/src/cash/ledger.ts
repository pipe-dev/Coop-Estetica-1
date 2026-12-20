import { BadRequestException } from '@nestjs/common';
import { CashSession } from '@prisma/client';
import { Tx } from '../common/operations.service';
import { sanitizeString } from '../common/utils/sanitizer';

/** Categorías que escribe el propio sistema. */
export const CATEGORY = {
  service: 'Servicio Estético',
  serviceVoid: 'Anulación de Servicio',
  productSale: 'Venta de Productos',
  advance: 'Anticipo Especialista',
  payroll: 'Liquidación Nómina',
  adjustment: 'Ajuste de Caja',
  supplies: 'Insumos',
  expense: 'Gastos Operativos',
} as const;

const PAYROLL_CATEGORIES: string[] = [CATEGORY.payroll, 'Nómina', 'Pago a Trabajadora'];

export interface LedgerTx {
  type: string;
  amount: number;
  category: string;
  paymentMethod: string;
  appointmentId?: string | null;
  reversalOfId?: string | null;
}

export type LedgerGroup = 'servicio' | 'ingreso' | 'insumos' | 'gasto' | 'anticipo' | 'nomina' | 'ajuste';

export function cleanPaymentMethod(method: unknown): string {
  return sanitizeString(method, 60) || 'Efectivo';
}

export function isCashMethod(method?: string | null): boolean {
  return !method || method.toLowerCase().includes('efectivo');
}

/**
 * Un contra-asiento resta en el mismo grupo del movimiento que anula, el día en que se anuló:
 * devolver un cobro es menos ingreso, no un gasto.
 */
export function naturalType(tx: LedgerTx): 'Ingreso' | 'Egreso' {
  const isIncome = tx.type === 'Ingreso';
  return (tx.reversalOfId ? !isIncome : isIncome) ? 'Ingreso' : 'Egreso';
}

export function signedAmount(tx: LedgerTx): number {
  return tx.reversalOfId ? -tx.amount : tx.amount;
}

/** Cuánto cambia el dinero físico de la gaveta. */
export function cashDelta(tx: LedgerTx): number {
  if (!isCashMethod(tx.paymentMethod)) return 0;
  return tx.type === 'Ingreso' ? tx.amount : -tx.amount;
}

export function ledgerGroup(tx: LedgerTx): LedgerGroup {
  if (tx.category === CATEGORY.adjustment) return 'ajuste';
  if (tx.appointmentId || tx.category === CATEGORY.service || tx.category === CATEGORY.serviceVoid) return 'servicio';
  if (tx.category === CATEGORY.advance) return 'anticipo';
  if (PAYROLL_CATEGORIES.includes(tx.category)) return 'nomina';
  if (naturalType(tx) === 'Ingreso') return 'ingreso';
  return tx.category === CATEGORY.supplies ? 'insumos' : 'gasto';
}

export function sum<T>(items: T[], value: (item: T) => number): number {
  return items.reduce((total, item) => total + value(item), 0);
}

export function findOpenSession(tx: Tx): Promise<CashSession | null> {
  return tx.cashSession.findFirst({ where: { status: 'Abierta' }, orderBy: { openedAt: 'desc' } });
}

/** Todo lo que toca el efectivo necesita un turno abierto, para que entre en un arqueo. */
export async function requireOpenSession(tx: Tx, purpose: string): Promise<CashSession> {
  const session = await findOpenSession(tx);
  if (!session) {
    throw new BadRequestException(`Primero abre un turno de caja para ${purpose}.`);
  }
  return session;
}

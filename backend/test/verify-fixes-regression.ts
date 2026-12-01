import { Reflector } from '@nestjs/core';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { RolesGuard } from '../src/common/guards/roles.guard';
import { OwnerPinGuard } from '../src/common/guards/owner-pin.guard';
import { AppointmentsService } from '../src/appointments/appointments.service';
import { ServicesController } from '../src/services/services.controller';
import { ProductsController } from '../src/products/products.controller';
import { TeamController } from '../src/team/team.controller';

async function runRegressionTests() {
  console.log('=== REGRESSION VERIFICATION: Guards, Roles Duales, Horarios & Cierres ===');

  const reflector = new Reflector();
  const rolesGuard = new RolesGuard(reflector);

  const mockCtx = (handler: any, role: string): any => ({
    getHandler: () => handler,
    getClass: () => class Dummy {},
    switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  });

  // 1. ServicesController permite OWNER y ADMIN_SERVICIOS, bloquea ADMIN_PRODUCTOS
  const createSrvHandler = ServicesController.prototype.createService;
  if (!rolesGuard.canActivate(mockCtx(createSrvHandler, 'ADMIN_SERVICIOS'))) {
    throw new Error('FAIL: ADMIN_SERVICIOS debe poder crear servicios');
  }
  let blocked = false;
  try {
    rolesGuard.canActivate(mockCtx(createSrvHandler, 'ADMIN_PRODUCTOS'));
  } catch (e) {
    if (e instanceof ForbiddenException) blocked = true;
  }
  if (!blocked) throw new Error('FAIL: ADMIN_PRODUCTOS no debe poder crear servicios');
  console.log('✓ ServicesController RolesGuard OK');

  // 2. ProductsController permite OWNER y ADMIN_PRODUCTOS, bloquea ADMIN_SERVICIOS
  const createProdHandler = ProductsController.prototype.createProduct;
  if (!rolesGuard.canActivate(mockCtx(createProdHandler, 'ADMIN_PRODUCTOS'))) {
    throw new Error('FAIL: ADMIN_PRODUCTOS debe poder crear productos');
  }
  blocked = false;
  try {
    rolesGuard.canActivate(mockCtx(createProdHandler, 'ADMIN_SERVICIOS'));
  } catch (e) {
    if (e instanceof ForbiddenException) blocked = true;
  }
  if (!blocked) throw new Error('FAIL: ADMIN_SERVICIOS no debe poder crear productos');
  console.log('✓ ProductsController RolesGuard OK');

  // 3. TeamController permite ADMIN_SERVICIOS
  if (!rolesGuard.canActivate(mockCtx(TeamController.prototype.getAdminTeam, 'ADMIN_SERVICIOS'))) {
    throw new Error('FAIL: ADMIN_SERVICIOS debe poder gestionar equipo');
  }
  console.log('✓ TeamController RolesGuard OK');

  // 4. OwnerPinGuard valida fallback 202626 (6 dígitos) y rechaza '2026'
  const guardMockPrisma: any = {
    businessConfig: { findUnique: async () => ({ id: 'singleton', masterPin: '202626', masterPinHash: null }) },
    securityAuditLog: { create: async () => ({}) },
  };
  const ownerGuard = new OwnerPinGuard(guardMockPrisma);
  const ok202626 = await ownerGuard.canActivate({
    switchToHttp: () => ({ getRequest: () => ({ headers: { 'x-owner-pin': '202626' }, url: '/test', method: 'POST' }) }),
  } as any);
  if (!ok202626) throw new Error('FAIL: OwnerPinGuard debe aceptar 202626');
  let rejected2026 = false;
  try {
    await ownerGuard.canActivate({
      switchToHttp: () => ({ getRequest: () => ({ headers: { 'x-owner-pin': '2026' }, url: '/test', method: 'POST' }) }),
    } as any);
  } catch (e) {
    if (e instanceof UnauthorizedException) rejected2026 = true;
  }
  if (!rejected2026) throw new Error('FAIL: OwnerPinGuard debe rechazar PIN viejo de 4 dígitos 2026');
  console.log('✓ OwnerPinGuard 6 dígitos OK');

  // 5. AppointmentsService respeta duración real de cita previa (120 min) y días cerrados
  const appsMockPrisma: any = {
    closedDate: {
      findUnique: async ({ where }: any) => (where.date === '2026-12-25' ? { date: '2026-12-25', reason: 'Navidad' } : null),
    },
    teamMember: {
      findMany: async () => [{ id: 'spec-1', name: 'Diana', active: true, commissionRate: 50 }],
    },
    appointment: {
      findMany: async () => [
        { id: 'a1', specialistId: 'spec-1', date: '2026-12-10', time: '10:00 AM', duration: 120, status: 'Reservada' },
      ],
    },
  };
  const appsService = new AppointmentsService(appsMockPrisma);
  const closedAvail = await appsService.getAvailability('2026-12-25', 60);
  if (closedAvail.availableSlots.length !== 0 || !(closedAvail as any).closed) {
    throw new Error('FAIL: getAvailability debe devolver 0 cupos en días cerrados');
  }
  const openAvail = await appsService.getAvailability('2026-12-10', 60, 'spec-1');
  if (openAvail.availableSlots.includes('10:00 AM') || openAvail.availableSlots.includes('11:00 AM')) {
    throw new Error('FAIL: Cita de 120 min a las 10:00 AM debe bloquear también las 11:00 AM');
  }
  if (!openAvail.availableSlots.includes('12:00 PM')) {
    throw new Error('FAIL: 12:00 PM debe estar libre después de cita de 120 min a las 10:00 AM');
  }
  console.log('✓ AppointmentsService bloqueo por duración real & ClosedDate OK');

  console.log('🎉 TODAS LAS PRUEBAS DE REGRESIÓN PASARON');
}

runRegressionTests().catch(err => {
  console.error('❌ FALLO EN TEST DE REGRESIÓN:', err);
  process.exit(1);
});

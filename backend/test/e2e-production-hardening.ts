import * as assert from 'assert';
import { AppointmentsService } from '../src/appointments/appointments.service';
import { AppointmentsController } from '../src/appointments/appointments.controller';
import { CashService } from '../src/cash/cash.service';
import { ProductsService } from '../src/products/products.service';
import { ServicesService } from '../src/services/services.service';
import { ClientsService } from '../src/clients/clients.service';
import { ConfigNegocioService } from '../src/config-negocio/config-negocio.service';
import { TelemetryController } from '../src/telemetry/telemetry.controller';
import { TelemetryService } from '../src/telemetry/telemetry.service';
import { AuthService } from '../src/auth/auth.service';
import { getTodayBogotaStr, getBogotaYearMonth } from '../src/common/utils/bogota-date';

async function expectReject(fn: () => Promise<any>, label: string) {
  let threw = false;
  try {
    await fn();
  } catch (err: any) {
    threw = true;
  }
  assert.strictEqual(threw, true, `Expected rejection for: ${label}`);
}

async function runHardeningTests() {
  console.log('=== TEST SUITE: PRODUCTION HARDENING (BOOKING, CAJA, STORE, RBAC) ===');

  const categories = [
    {
      id: 'cat-unas',
      name: 'Uñas',
      active: true,
      order: 1,
      services: [
        { id: 'srv-manicure', name: 'Manicure Semi', price: 60000, duration: 60, supplyCost: 4000, categoryId: 'cat-unas', active: true },
      ],
    },
    {
      id: 'cat-diseno',
      name: 'Diseño de Uñas',
      active: true,
      order: 2,
      services: [
        { id: 'srv-nailart', name: 'Nail Art 3D', price: 40000, duration: 30, supplyCost: 2000, categoryId: 'cat-diseno', active: true },
      ],
    },
  ];
  const services = categories.flatMap(c =>
    c.services.map(s => ({ ...s, category: { id: c.id, name: c.name, active: true } })),
  );
  const team = [
    { id: 'spec-1', name: 'Ana', role: 'Especialista', active: true, commissionRate: 40 },
    { id: 'spec-2', name: 'María', role: 'Especialista', active: true, commissionRate: 50 },
  ];
  const products: any[] = [
    { id: 'prod-1', name: 'Aceite Cutícula', brand: 'CR', category: 'cuidado', price: 45000, salePrice: null, stock: 2, status: 'Disponible', active: true, featured: false },
  ];
  const appointments: any[] = [];
  const sessions: any[] = [
    { id: 'sess-1', responsibleId: '1', responsibleName: 'Catheryne', initialBase: 100000, status: 'Abierta', openedAt: new Date(), transactions: [] },
  ];
  const transactions: any[] = [];
  const payrollRecords: any[] = [];
  const auditLogs: any[] = [];
  const clients: any[] = [];

  const futureDate = '2027-06-15';

  // Existing appointments on futureDate:
  // spec-1 has 1 appointment AT 10:00 AM (busy at 10:00!)
  // spec-2 has 2 appointments at 08:00 AM and 04:00 PM (FREE at 10:00 AM, though higher total count!)
  appointments.push(
    { id: 'app-pre-1', clientName: 'C1', clientPhone: '3001112233', serviceId: 'srv-manicure', serviceIds: ['srv-manicure'], serviceName: 'Manicure Semi', specialistId: 'spec-1', specialistName: 'Ana', date: futureDate, time: '10:00 AM', duration: 60, price: 60000, commissionAmount: 24000, supplyCost: 4000, aestheticAmount: 36000, paymentMethod: 'Efectivo', status: 'Reservada' },
    { id: 'app-pre-2', clientName: 'C2', clientPhone: '3001112234', serviceId: 'srv-manicure', serviceIds: ['srv-manicure'], serviceName: 'Manicure Semi', specialistId: 'spec-2', specialistName: 'María', date: futureDate, time: '08:00 AM', duration: 60, price: 60000, commissionAmount: 30000, supplyCost: 4000, aestheticAmount: 30000, paymentMethod: 'Efectivo', status: 'Reservada' },
    { id: 'app-pre-3', clientName: 'C3', clientPhone: '3001112235', serviceId: 'srv-manicure', serviceIds: ['srv-manicure'], serviceName: 'Manicure Semi', specialistId: 'spec-2', specialistName: 'María', date: futureDate, time: '04:00 PM', duration: 60, price: 60000, commissionAmount: 30000, supplyCost: 4000, aestheticAmount: 30000, paymentMethod: 'Efectivo', status: 'Reservada' },
  );

  const systemLogs: any[] = [];
  const mockPrisma: any = {
    $transaction: async (fn: any) => fn(mockPrisma),
    closedDate: { findUnique: async () => null },
    systemLog: {
      count: async ({ where }: any = {}) =>
        systemLogs.filter(log => {
          if (where?.level) {
            if (typeof where.level === 'string' && log.level !== where.level) return false;
            if (Array.isArray(where.level?.in) && !where.level.in.includes(log.level)) return false;
          }
          if (where?.timestamp?.gte && new Date(log.timestamp) < new Date(where.timestamp.gte)) return false;
          if (where?.action?.not && log.action === where.action.not) return false;
          return true;
        }).length,
    },
    serviceCategory: {
      findMany: async () => categories,
    },
    service: {
      findMany: async ({ where }: any) => {
        const ids = where?.id?.in || [];
        return services.filter(s => ids.includes(s.id) && s.active);
      },
      findUnique: async ({ where }: any) => services.find(s => s.id === where.id) || null,
      create: async ({ data }: any) => {
        const srv = { id: `srv-${Date.now()}`, ...data };
        services.push(srv);
        return srv;
      },
      update: async () => ({}),
      delete: async () => ({}),
    },
    teamMember: {
      findMany: async () => team.filter(t => t.active),
      findUnique: async ({ where }: any) => team.find(t => t.id === where.id) || null,
    },
    client: {
      upsert: async ({ where, update, create }: any) => {
        const idx = clients.findIndex(c => c.phone === where.phone);
        if (idx >= 0) {
          clients[idx] = { ...clients[idx], ...update };
          return clients[idx];
        }
        const created = { id: `cli-${clients.length + 1}`, ...create };
        clients.push(created);
        return created;
      },
    },
    user: { findFirst: async () => null },
    businessConfig: (() => {
      let cfg: any = {
        id: 'singleton',
        businessName: 'Catheryne Ríos Estética',
        whatsappNumber: '3001110000',
        sponsorWhatsapp: '',
        masterPin: 'secret-plain',
        masterPinHash: 'hash-123',
        adminPin: 'hash-admin',
        servicesAdminPin: 'hash-srv',
        productsAdminPin: 'hash-prod',
        specialistPin: 'hash-spec',
        telemetryPin: '998877',
      };
      return {
        findUnique: async () => cfg,
        upsert: async ({ update }: any) => {
          cfg = { ...cfg, ...update };
          return cfg;
        },
      };
    })(),
    appointment: {
      findMany: async ({ where }: any) => {
        return appointments.filter(a => {
          if (typeof where?.date === 'string' && a.date !== where.date) return false;
          if (typeof where?.date?.startsWith === 'string' && !a.date.startsWith(where.date.startsWith)) return false;
          if (typeof where?.date?.gte === 'string' && a.date < where.date.gte) return false;
          if (typeof where?.date?.lte === 'string' && a.date > where.date.lte) return false;
          if (where?.specialistId && typeof where.specialistId === 'string' && a.specialistId !== where.specialistId) return false;
          if (where?.status === 'Pagada' && a.status !== 'Pagada') return false;
          if (where?.status?.notIn && where.status.notIn.includes(a.status)) return false;
          return true;
        });
      },
      findUnique: async ({ where }: any) => appointments.find(a => a.id === where.id) || null,
      create: async ({ data }: any) => {
        const created = { id: `app-${appointments.length + 1}`, ...data };
        appointments.push(created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const idx = appointments.findIndex(a => a.id === where.id);
        appointments[idx] = { ...appointments[idx], ...data };
        return appointments[idx];
      },
    },
    product: {
      findMany: async ({ where }: any = {}) =>
        where?.active !== undefined ? products.filter(p => p.active === where.active) : products,
      findUnique: async ({ where }: any) => products.find(p => p.id === where.id) || null,
      create: async ({ data }: any) => {
        const row = { id: `prod-${products.length + 1}`, createdAt: new Date(), ...data };
        products.push(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = products.findIndex(p => p.id === where.id);
        products[idx] = { ...products[idx], ...data };
        return products[idx];
      },
    },
    cashSession: {
      findFirst: async ({ where }: any) => {
        const sess = sessions.find(s => !where?.status || s.status === where.status) || null;
        if (!sess) return null;
        return { ...sess, transactions: transactions.filter(t => t.sessionId === sess.id) };
      },
      findUnique: async ({ where }: any) => sessions.find(s => s.id === where.id) || null,
      update: async ({ where, data }: any) => {
        const idx = sessions.findIndex(s => s.id === where.id);
        sessions[idx] = { ...sessions[idx], ...data };
        return sessions[idx];
      },
    },
    transaction: {
      findUnique: async ({ where }: any) => transactions.find(t => t.appointmentId === where.appointmentId) || null,
      findMany: async ({ where }: any = {}) =>
        transactions.filter(t => {
          if (where?.specialistId && t.specialistId !== where.specialistId) return false;
          if (typeof where?.category === 'string' && t.category !== where.category) return false;
          if (where?.category?.not && t.category === where.category.not) return false;
          return true;
        }),
      create: async ({ data }: any) => {
        if (data.appointmentId && transactions.some(t => t.appointmentId === data.appointmentId)) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const created = { id: `tx-${transactions.length + 1}`, date: data.date || new Date(), ...data };
        transactions.push(created);
        return created;
      },
      delete: async ({ where }: any) => {
        const idx = transactions.findIndex(t => t.id === where.id);
        if (idx >= 0) transactions.splice(idx, 1);
      },
    },
    payrollRecord: {
      findFirst: async ({ where }: any) =>
        payrollRecords.filter(r => r.specialistId === where.specialistId).slice(-1)[0] || null,
      create: async ({ data }: any) => {
        const rec = { id: `pay-${payrollRecords.length + 1}`, authorizedAt: new Date(), ...data };
        payrollRecords.push(rec);
        return rec;
      },
    },
    securityAuditLog: {
      create: async ({ data }: any) => {
        const log = { id: `audit-${auditLogs.length + 1}`, ...data };
        auditLogs.push(log);
        return log;
      },
    },
  };

  const appointmentsService = new AppointmentsService(mockPrisma);
  const cashService = new CashService(mockPrisma);
  const productsService = new ProductsService(mockPrisma);
  const servicesService = new ServicesService(mockPrisma);
  const clientsService = new ClientsService(mockPrisma);
  const configService = new ConfigNegocioService(mockPrisma);

  // 1. Duration parsing `"90 min"`
  const createdSrv = await servicesService.createService({
    name: 'Ritual Spa-Free Test',
    categoryId: 'cat-unas',
    price: 90000,
    duration: '90 min' as any,
    supplyCost: 5000,
  });
  assert.strictEqual(createdSrv.duration, 90, 'ServicesService must parse "90 min" to 90');

  // 2. Reject past dates when rejectPast: true
  await expectReject(
    () =>
      appointmentsService.bookAppointment(
        {
          clientName: 'Paula',
          clientPhone: '3009998877',
          serviceIds: ['srv-manicure'],
          specialistId: 'spec-1',
          date: '2020-01-01',
          time: '10:00 AM',
        },
        { rejectPast: true },
      ),
    'past date booking',
  );

  // 3. Smart "any" assignment picks FREE specialist spec-2 at 10:00 AM even though spec-1 has fewer total appointments!
  const anyBooked = await appointmentsService.bookAppointment(
    {
      clientName: 'Valentina Test',
      clientPhone: '573009998877',
      serviceIds: ['srv-manicure', 'srv-nailart'],
      specialistId: 'any',
      date: futureDate,
      time: '10:00 AM',
    },
    { rejectPast: true },
  );
  assert.strictEqual(anyBooked.specialistId, 'spec-2', '"any" must pick free spec-2 at 10:00 AM');
  assert.deepStrictEqual(anyBooked.serviceIds, ['srv-manicure', 'srv-nailart'], 'Must store serviceIds');

  // Check phone normalization (+573009998877 -> 3009998877)
  assert.strictEqual(clients[0]?.phone, '3009998877', 'Client phone must normalize 57 prefix');
  await expectReject(
    () => clientsService.createClient({ name: 'X', phone: '' }),
    'empty client phone rejected',
  );

  // 4. Reject slot blocking over existing appointment
  await expectReject(
    () =>
      appointmentsService.blockSlot({
        specialistId: 'spec-1',
        date: futureDate,
        startTime: '09:30 AM',
        endTime: '10:30 AM',
      }),
    'block overlapping existing appointment',
  );

  // 5. Pay appointment atomically & prevent double-charge
  const paymentRes = await appointmentsService.payAppointment(
    anyBooked.id,
    { paymentMethod: 'Transferencia Nequi/Bancolombia', commissionRate: 50, commissionAmount: 50000, aestheticAmount: 50000 },
    { role: 'ADMIN_SERVICIOS', name: 'Admin' },
  );
  assert.strictEqual(paymentRes.appointment.status, 'Pagada');
  assert.strictEqual(transactions.length, 1, 'payAppointment must create 1 linked Transaction');
  await expectReject(
    () => appointmentsService.payAppointment(anyBooked.id, { paymentMethod: 'Efectivo' }, { role: 'OWNER' }),
    'double payment on same appointment',
  );

  // 6. CashService excludes un-paid Reservada appointments & includes Store sales + splits multi-service + no greedy expense double-count
  const saleRes = await productsService.sellProduct('prod-1', { qty: 2, paymentMethod: 'Efectivo', clientName: 'Valentina' });
  assert.strictEqual(saleRes.product.stock, 0);
  assert.strictEqual(saleRes.product.status, 'Agotado');
  await expectReject(
    () => productsService.sellProduct('prod-1', { qty: 1 }),
    'sellProduct rejects overselling when stock is 0',
  );

  // toggleAvailability preserves stock (does NOT reset 0 -> 10)
  const toggledProd = await productsService.toggleAvailability('prod-1');
  assert.strictEqual(toggledProd.active, false);
  assert.strictEqual(toggledProd.stock, 0, 'toggleAvailability must preserve real stock');

  // Bulk Drafts + Google Drive link normalization + Public Storefront hiding
  const bulkRes = await productsService.bulkCreateDrafts({
    items: [
      { image: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123/view?usp=sharing' },
      { name: 'Crema Facial Prueba', image: 'https://res.cloudinary.com/demo/image/upload/sample.webp', price: 0 },
    ],
  });
  assert.strictEqual(bulkRes.createdCount, 2);
  assert.strictEqual(
    bulkRes.products[0].image,
    'https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOpQrStUvWxYz123&sz=w1000',
  );
  assert.strictEqual(bulkRes.products[0].name, 'Borrador por nombrar #1');
  assert.strictEqual(bulkRes.products[0].active, false);
  assert.strictEqual(bulkRes.products[1].active, false);

  const publicProductsAfterDrafts = await productsService.getAllPublic();
  assert.strictEqual(
    publicProductsAfterDrafts.some((p: any) => p.active === false || p.id === bulkRes.products[0].id),
    false,
    'getAllPublic must NEVER expose $0 draft products',
  );

  await expectReject(
    () => productsService.toggleAvailability(bulkRes.products[0].id),
    'cannot activate $0 draft product without price',
  );

  await expectReject(
    () => productsService.bulkCreateDrafts({
      items: [{ image: 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz' }],
    }),
    'Google Drive folder URL rejected with actionable error',
  );

  // Re-check CashService on today + futureDate:
  const todayStr = getTodayBogotaStr();
  // Move our paid appointment to todayStr so DailyMatrix and CategoryFlow inspect both service + store + expenses together
  anyBooked.date = todayStr;
  const idxAny = appointments.findIndex(a => a.id === anyBooked.id);
  appointments[idxAny].date = todayStr;

  // Add an expense explicitly targeting cat-unas ("Diseño de Uñas" contains "Uñas" -> must NOT double-count!)
  await cashService.createExpense({
    amount: 10000,
    description: 'Compra pinceles Diseño de Uñas',
    category: 'Insumos',
    serviceCategoryName: 'Diseño de Uñas',
    date: todayStr,
  });

  // Give $15,000 advance to spec-2 before settling payroll (must deduct from net pay & cash drawer, NOT operating expenses)
  await cashService.createAdvance({ specialistId: 'spec-2', specialistName: 'María', amount: 15000, date: todayStr });

  const matrix = await cashService.getDailyMatrix(todayStr);
  // futureDate's 'Reservada' appointments are excluded; today has 1 Pagada app (100000) + 1 store sale (90000)
  assert.strictEqual(matrix.summary.totalGross, 190000, 'DailyMatrix includes Pagada service + store sale only');
  assert.strictEqual(matrix.summary.totalExpenses, 10000);

  const flow = await cashService.getCategoryFlow(todayStr, todayStr);
  // Grand total expenses MUST be 10000, NOT 20000 (no double counting between "Uñas" and "Diseño de Uñas"!)
  assert.strictEqual(flow.grandTotals.expenses, 10000, 'CategoryFlow must NOT double-count overlapping category names');
  // Store category income (90000) + srv-manicure (60000) + srv-nailart (40000) = 190000!
  assert.strictEqual(flow.grandTotals.income, 190000, 'CategoryFlow splits multi-service + includes store revenue cleanly');

  const cashSummary = await cashService.getCashSummary();
  assert.strictEqual(cashSummary.today.income, 190000);
  assert.strictEqual(cashSummary.today.expenses, 25000); // 10k operating expense + 15k specialist advance cash outflow

  // Close session saves expectedCash (initial 100000 + 90000 cash sale - 10000 cash expense - 15000 cash advance = 165000)
  const closed = await cashService.closeSession({ actualCash: 165000, closingNotes: 'Cierre OK' });
  assert.strictEqual(closed.expectedCash, 165000);
  assert.strictEqual(closed.difference, 0);

  // Settle payroll for spec-2 deducting 15000 advance -> 50000 - 15000 = 35000 & reject immediate re-settlement
  const settled = await cashService.settlePayroll({ specialistId: 'spec-2', periodEnd: todayStr });
  assert.strictEqual(settled.payrollRecord.advancesDeducted, 15000);
  assert.strictEqual(settled.payrollRecord.netCommissionTotal, 35000);
  await expectReject(
    () => cashService.settlePayroll({ specialistId: 'spec-2', periodEnd: todayStr }),
    'duplicate payroll settlement blocked',
  );

  // Voiding paid appointment requires OWNER and deletes linked Transaction + writes SecurityAuditLog
  await expectReject(
    () => appointmentsService.cancelAppointment(anyBooked.id, { reason: 'Error' }, { role: 'ADMIN_SERVICIOS' }),
    'non-OWNER cannot void Pagada appointment',
  );
  await appointmentsService.cancelAppointment(anyBooked.id, { reason: 'Anulación test' }, { role: 'OWNER', id: '1' });
  assert.strictEqual(transactions.some(t => t.appointmentId === anyBooked.id), false, 'Void must remove linked Transaction');
  assert.strictEqual(auditLogs[0]?.action, 'APPOINTMENT_VOIDED', 'Void must create SecurityAuditLog');

  // 7. RBAC & Security Verification
  const adminCfg = await configService.getAdminConfig();
  assert.strictEqual((adminCfg as any).masterPin, undefined);
  assert.strictEqual((adminCfg as any).masterPinHash, undefined);
  assert.strictEqual((adminCfg as any).telemetryPin, undefined);

  await configService.updateConfig({ sponsorWhatsapp: '+57 311-555-0000' });
  const pubCfg = await configService.getPublicConfig();
  assert.strictEqual((pubCfg as any).sponsorWhatsapp, '573115550000', 'Sponsor WhatsApp must sanitize to digits and expose publicly');
  assert.strictEqual((pubCfg as any).whatsappNumber, '3001110000', 'Clinic WhatsApp remains separate');
  assert.strictEqual((pubCfg as any).masterPin, undefined);

  const mockJwtService: any = {
    sign: (payload: any) => Buffer.from(JSON.stringify(payload)).toString('base64'),
  };
  const telemetryService = new TelemetryService(mockPrisma);
  const telemetryController = new TelemetryController(telemetryService, mockJwtService);
  await expectReject(
    () => telemetryController.verifyPin('5214'),
    'hardcoded telemetry fallback pin rejected',
  );
  const telAuth = await telemetryController.verifyPin('998877');
  assert.strictEqual(telAuth.valid, true);
  const telPayload = JSON.parse(Buffer.from(telAuth.accessToken, 'base64').toString('utf8'));
  assert.strictEqual(telPayload.role, 'TELEMETRY', 'Telemetry PIN must NEVER mint OWNER JWT');

  // Telemetry health: ignore simulated testDiagnosticEvent and >90d criticals; sync v1.0.0
  systemLogs.push(
    { level: 'critical', action: 'testDiagnosticEvent', timestamp: new Date() },
    { level: 'critical', action: 'oldOutage', timestamp: new Date(Date.now() - 95 * 24 * 60 * 60 * 1000) },
  );
  const telStatsHealthy = await telemetryService.getStats();
  assert.strictEqual(telStatsHealthy.appVersion, 'v1.0.0');
  assert.strictEqual(
    telStatsHealthy.systemHealth,
    'OPTIMO',
    'Simulated test events and >90d critical logs must not mark live health CRITICO',
  );
  systemLogs.push({ level: 'critical', action: 'realCrash', timestamp: new Date() });
  const telStatsCritical = await telemetryService.getStats();
  assert.strictEqual(telStatsCritical.systemHealth, 'CRITICO', 'Real recent critical must mark CRITICO');

  const authService = new AuthService(mockPrisma, mockJwtService);
  const bound = await authService.bindSpecialistSession({ role: 'SPECIALIST' }, 'spec-2');
  const boundPayload = JSON.parse(Buffer.from(bound.accessToken, 'base64').toString('utf8'));
  assert.strictEqual(boundPayload.role, 'SPECIALIST');
  assert.strictEqual(boundPayload.teamMemberId, 'spec-2');

  // Anti-IDOR on SPECIALIST status change without teamMemberId
  const appCtrl = new AppointmentsController(appointmentsService);
  const specAgenda = await appCtrl.getAgenda(
    { user: { role: 'SPECIALIST', teamMemberId: 'spec-1' } },
    futureDate,
    'OWNER',
    'spec-2',
  );
  assert.strictEqual(specAgenda.specialistId, 'spec-1', 'Controller must ignore forged query specialistId for SPECIALIST');

  await expectReject(
    () => appointmentsService.updateStatus('app-pre-1', 'En Atención', { role: 'SPECIALIST' }),
    'SPECIALIST without teamMemberId blocked from updating status',
  );

  // Bogota Year/Month smoke
  const ym = getBogotaYearMonth();
  assert.ok(ym.year >= 2026 && ym.month >= 1 && ym.month <= 12);

  console.log('✅ ALL PRODUCTION HARDENING E2E TESTS PASSED!');
}

runHardeningTests().catch(err => {
  console.error('❌ HARDENING TEST FAILED:', err);
  process.exit(1);
});

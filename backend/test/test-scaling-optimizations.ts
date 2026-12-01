import { strict as assert } from 'node:assert';
import { AppController } from '../src/app.controller';
import { TtlCache } from '../src/common/utils/ttl-cache';
import { ClientsService } from '../src/clients/clients.service';
import { AppointmentsService } from '../src/appointments/appointments.service';

async function testTtlCache() {
  const cache = new TtlCache(50);
  let calls = 0;

  // 1. Singleflight coalescing: 25 concurrent misses invoke fetcher once
  const results = await Promise.all(
    Array.from({ length: 25 }, () =>
      cache.getOrSet('k1', async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { version: calls };
      }),
    ),
  );
  assert.equal(calls, 1, 'Expected singleflight coalescing to run fetcher once');
  for (const r of results) {
    assert.deepEqual(r, { version: 1 });
  }

  // 2. Cache hit inside TTL does not invoke fetcher
  const cachedHit = await cache.getOrSet('k1', async () => {
    calls += 1;
    return { version: calls };
  });
  assert.equal(calls, 1);
  assert.deepEqual(cachedHit, { version: 1 });

  // 3. Stale-on-error fallback after TTL expiration
  await new Promise((r) => setTimeout(r, 65));
  const fallback = await cache.getOrSet('k1', async () => {
    calls += 1;
    throw new Error('DB transient error');
  });
  assert.equal(calls, 2);
  assert.deepEqual(fallback, { version: 1 });

  // 4. Invalidation mid-flight prevents stale value from poisoning cache
  let resolveSlow!: (val: { version: number }) => void;
  const slowPromise = cache.getOrSet(
    'k2',
    () =>
      new Promise<{ version: number }>((resolve) => {
        resolveSlow = resolve;
      }),
  );
  cache.invalidate();
  resolveSlow({ version: 99 });
  await slowPromise;

  const afterInvalidate = await cache.getOrSet('k2', async () => ({ version: 100 }));
  assert.deepEqual(afterInvalidate, { version: 100 });
  console.log('✓ TtlCache singleflight, stale-on-error, and invalidation race guard OK');
}

async function testBoundedQueries() {
  const recordedClientCalls: any[] = [];
  const mockPrismaClients: any = {
    client: {
      findMany: async (args: any) => {
        recordedClientCalls.push(args);
        return [];
      },
    },
  };
  const clientsService = new ClientsService(mockPrismaClients);

  await clientsService.getAllClients();
  assert.equal(recordedClientCalls[0].take, 300);
  assert.equal(recordedClientCalls[0].include.appointments.take, 20);
  assert.equal(recordedClientCalls[0].where, undefined);

  await clientsService.getAllClients('  Maria  ', 5000);
  assert.equal(recordedClientCalls[1].take, 1000);
  assert.deepEqual(recordedClientCalls[1].where, {
    OR: [
      { name: { contains: 'Maria', mode: 'insensitive' } },
      { phone: { contains: 'Maria' } },
    ],
  });

  const recordedAppCalls: any[] = [];
  const mockPrismaApps: any = {
    appointment: {
      findMany: async (args: any) => {
        recordedAppCalls.push(args);
        // Simulate DESC order returned from DB when no dateQuery
        if (args.orderBy?.[0]?.date === 'desc') {
          return [
            { id: '2', date: '2026-12-02', time: '14:00', status: 'Reservada', commissionAmount: 0 },
            { id: '1', date: '2026-12-01', time: '09:00', status: 'Reservada', commissionAmount: 0 },
          ];
        }
        return [
          { id: '1', date: '2026-12-01', time: '09:00', status: 'Reservada', commissionAmount: 0 },
        ];
      },
    },
  };
  const appsService = new AppointmentsService(mockPrismaApps);

  const unboundedAgenda = await appsService.getAgendaForUser({ id: 'u1', role: 'OWNER' });
  assert.equal(recordedAppCalls[0].take, 500);
  assert.deepEqual(recordedAppCalls[0].orderBy, [{ date: 'desc' }, { time: 'desc' }]);
  assert.deepEqual(
    unboundedAgenda.appointments.map((a: any) => a.id),
    ['1', '2'],
    'Expected newest 500 window to be restored to chronological ascending order',
  );

  const dailyAgenda = await appsService.getAgendaForUser({ id: 'u1', role: 'OWNER' }, '2026-12-01');
  assert.equal(recordedAppCalls[1].take, undefined);
  assert.deepEqual(recordedAppCalls[1].orderBy, [{ date: 'asc' }, { time: 'asc' }]);
  assert.equal(dailyAgenda.appointments.length, 1);

  console.log('✓ ClientsService and AppointmentsService bounded queries OK');
}

async function testLightweightPing() {
  let dbTouched = false;
  const mockPrisma: any = {
    ping: async () => {
      dbTouched = true;
      return { ok: true, latencyMs: 1 };
    },
  };
  const headers: Record<string, string> = {};
  const mockRes: any = {
    setHeader: (k: string, v: string) => {
      headers[k] = v;
    },
  };

  const controller = new AppController(mockPrisma);
  const res = controller.ping(mockRes);
  assert.equal(res.ok, true);
  assert.equal(res.status, 'awake');
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.equal(dbTouched, false, 'GET /api/ping must not hit Supabase PostgreSQL');
  console.log('✓ AppController.ping() zero-DB health ping OK');
}

async function run() {
  await testLightweightPing();
  await testTtlCache();
  await testBoundedQueries();
  console.log('✅ Scaling optimizations unit tests passed!');
}

run().catch((err) => {
  console.error('❌ Scaling test failed:', err);
  process.exit(1);
});

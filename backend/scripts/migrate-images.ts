/**
 * Migra las fotos de ImgBB (i.ibb.co) a Cloudinary, despacio y sin duplicar.
 *
 *   Simulacro (no cambia nada):   npx ts-node scripts/migrate-images.ts
 *   Ejecutar de verdad:           npx ts-node scripts/migrate-images.ts --run
 *   Probar con pocas:             npx ts-node scripts/migrate-images.ts --run --limit=10
 *
 * Cloudinary descarga cada foto por su cuenta (no pasa por tu computador).
 * Si ImgBB responde 503, se reintenta con espera creciente. Se puede volver a
 * ejecutar: las que ya están en Cloudinary se saltan, y las que fallaron se reintentan.
 */
import 'dotenv/config';
import { createHash } from 'crypto';
import { writeFileSync } from 'fs';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const RUN = process.argv.includes('--run');
const LIMIT = Number((process.argv.find((a) => a.startsWith('--limit=')) || '').split('=')[1]) || Infinity;
const CONCURRENCY = 2;
const GAP_MS = 1000;
const MAX_ATTEMPTS = 5;

const CLOUD = process.env.CLOUDINARY_CLOUD_NAME;
const KEY = process.env.CLOUDINARY_API_KEY;
const SECRET = process.env.CLOUDINARY_API_SECRET;

type Target = { table: string; id: string; field: string; url: string };

const isIbb = (u?: string | null) => !!u && /^https?:\/\/[^/]*ibb\.co\//i.test(u.trim());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function collect(): Promise<Target[]> {
  const out: Target[] = [];
  const push = (table: string, field: string, rows: Array<{ id: string; [k: string]: any }>) => {
    for (const r of rows) if (isIbb(r[field])) out.push({ table, id: r.id, field, url: String(r[field]).trim() });
  };
  push('product', 'image', await prisma.product.findMany({ select: { id: true, image: true } }));
  push('service', 'image', await prisma.service.findMany({ select: { id: true, image: true } }));
  push('serviceCategory', 'image', await prisma.serviceCategory.findMany({ select: { id: true, image: true } }));
  push('teamMember', 'avatar', await prisma.teamMember.findMany({ select: { id: true, avatar: true } }));
  push('announcement', 'image', await prisma.announcement.findMany({ select: { id: true, image: true } }));
  return out;
}

async function uploadByUrl(t: Target): Promise<string> {
  const publicId = `catheryne-rios/migrated/${t.table}-${t.id}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHash('sha1')
    .update(`public_id=${publicId}&timestamp=${timestamp}${SECRET}`)
    .digest('hex');

  const body = new URLSearchParams({
    file: t.url,
    api_key: KEY!,
    timestamp: String(timestamp),
    public_id: publicId,
    signature,
  });

  let lastErr = 'desconocido';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD}/image/upload`, { method: 'POST', body });
      const data: any = await res.json().catch(() => ({}));
      if (res.ok && data.secure_url) return data.secure_url as string;
      lastErr = data?.error?.message || `HTTP ${res.status}`;
      // Errores de credenciales no se reintentan
      if (res.status === 401 || res.status === 403) throw new Error(`Cloudinary rechazó las credenciales: ${lastErr}`);
    } catch (e: any) {
      lastErr = e?.message || String(e);
      if (lastErr.startsWith('Cloudinary rechazó')) throw e;
    }
    if (attempt < MAX_ATTEMPTS) await sleep(3000 * 2 ** (attempt - 1));
  }
  throw new Error(lastErr);
}

async function main() {
  const targets = (await collect()).slice(0, LIMIT);
  const byTable = targets.reduce<Record<string, number>>((a, t) => ((a[t.table] = (a[t.table] || 0) + 1), a), {});
  console.log(`\nFotos de ImgBB encontradas: ${targets.length}`, byTable);

  if (!RUN) {
    console.log('\nSIMULACRO: no se cambió nada. Para migrar de verdad agrega --run\n');
    return;
  }
  if (!CLOUD || !KEY || !SECRET || KEY.startsWith('PEGA_') || SECRET.startsWith('PEGA_')) {
    throw new Error('Faltan CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET reales en backend/.env');
  }

  let ok = 0;
  const failed: Array<Target & { error: string }> = [];
  let cursor = 0;

  const worker = async () => {
    while (cursor < targets.length) {
      const t = targets[cursor++];
      try {
        const newUrl = await uploadByUrl(t);
        await (prisma as any)[t.table].update({ where: { id: t.id }, data: { [t.field]: newUrl } });
        ok++;
      } catch (e: any) {
        if (String(e.message).startsWith('Cloudinary rechazó')) throw e;
        failed.push({ ...t, error: e.message });
      }
      const done = ok + failed.length;
      if (done % 10 === 0 || done === targets.length) {
        console.log(`Progreso: ${done}/${targets.length}  (migradas: ${ok}, con error: ${failed.length})`);
      }
      await sleep(GAP_MS);
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  console.log(`\nTERMINADO. Migradas: ${ok}. Con error: ${failed.length}.`);
  if (failed.length) {
    writeFileSync('scripts/migrate-report.json', JSON.stringify(failed, null, 2));
    console.log('Detalle de las que fallaron en backend/scripts/migrate-report.json. Vuelve a ejecutar con --run para reintentarlas.');
  }
}

main()
  .catch((e) => {
    console.error('\nERROR:', e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

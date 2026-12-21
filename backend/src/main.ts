import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { json, urlencoded } from 'express';
import * as compression from 'compression';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { TelemetryService } from './telemetry/telemetry.service';

let telemetry: TelemetryService | null = null;

// Red de seguridad: si una tarea que corre aparte (por ejemplo un envío de correo) falla sin que nadie
// atienda el error, se registra en la consola y en Telemetría en vez de apagar todo el servidor (Node lo
// apagaría y Render tardaría un minuto en revivirlo). Los errores de cada pedido los atiende AllExceptionsFilter.
process.on('unhandledRejection', (reason: unknown) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  Logger.error(`Error suelto sin atender: ${reason instanceof Error ? reason.stack : message}`, 'Proceso');
  telemetry
    ?.logSystemEvent({
      level: 'critical',
      source: 'server-runtime',
      action: 'unhandledRejection',
      message: message.slice(0, 500),
      error: reason,
    })
    .catch(() => undefined);
});

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  try {
    telemetry = app.get(TelemetryService, { strict: false });
  } catch {
    telemetry = null;
  }

  // Compresión Gzip para reducir ~75% el tamaño de respuestas JSON en redes móviles
  app.use(compression({ threshold: 1024 }));

  // Security & Hardening: Límite estricto de payload para evitar DoS / Memory Exhaustion
  app.use(json({ limit: '2mb' }));
  app.use(urlencoded({ extended: true, limit: '2mb' }));

  // Render va detrás de un proxy: sin esto todos los usuarios comparten la misma IP (y el rate limit)
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  // Cabeceras de seguridad estándar (OWASP A05)
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.enableShutdownHooks();

  // S.H.I.E.L.D. Pillar 2: CORS & Origin Hardening
  const envCors = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const localOrigins = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://localhost:4000',
  ];

  // Lista exacta: solo los orígenes de CORS_ORIGINS (+ localhost). Sin comodines.
  const allowedOrigins = new Set([...envCors, ...localOrigins]);

  app.enableCors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
  });

  // Filtro Global de Excepciones Sanitizadas (Previene fuga de stack traces)
  app.useGlobalFilters(new AllExceptionsFilter());

  // Validación y Sanitización Estricta de DTOs
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: false,
    }),
  );

  const port = process.env.PORT || 4000;
  await app.listen(port);
  console.log(`\n======================================================`);
  console.log(`  Backend API Catheryne Ríos Estética iniciado en:`);
  console.log(`  http://localhost:${port}`);
  console.log(`======================================================\n`);
}

// Si el servidor no logra arrancar (por ejemplo la base no responde), se termina con error para que
// Render lo vuelva a intentar. No debe quedar "vivo" sin atender pedidos.
bootstrap().catch((err) => {
  Logger.error(`El servidor no pudo arrancar: ${err instanceof Error ? err.stack : err}`, 'Arranque');
  process.exit(1);
});

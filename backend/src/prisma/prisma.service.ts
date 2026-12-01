import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    try {
      await this.$connect();
      this.logger.log('Conexión exitosa a la base de datos PostgreSQL.');
    } catch (err: any) {
      this.logger.warn('No se pudo conectar de inmediato a PostgreSQL: ' + (err?.message || err) + '. El backend continuará activo para IA y servicios.');
    }
  }

  async onModuleDestroy() {
    try {
      await this.$disconnect();
    } catch (e) {}
  }

  /** Ejecuta un ping SQL ligero para mantener Supabase activo y verificar salud real de conexión */
  async ping(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.$queryRaw`SELECT 1`;
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err: any) {
      try {
        await this.$connect();
        await this.$queryRaw`SELECT 1`;
        return { ok: true, latencyMs: Date.now() - start };
      } catch (retryErr: any) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: retryErr?.message || err?.message || 'Database unreachable',
        };
      }
    }
  }
}


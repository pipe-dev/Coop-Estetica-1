import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { PrismaService } from './prisma/prisma.service';

// Versión publicada: Render pone el commit desplegado en RENDER_GIT_COMMIT. Permite confirmar qué código está corriendo.
const VERSION = (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || 'local';

@Controller('api')
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('ping')
  ping(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return {
      ok: true,
      status: 'awake',
      version: VERSION,
      uptime: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  @Get('health')
  async getHealth() {
    const database = await this.prisma.ping();
    return {
      status: database.ok ? 'ok' : 'degraded',
      database,
      version: VERSION,
      timestamp: new Date().toISOString(),
      uptime: Math.floor(process.uptime()),
      system: 'Catheryne Ríos Estética Backend',
    };
  }
}

import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { PrismaService } from './prisma/prisma.service';

@Controller('api')
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('ping')
  ping(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return {
      ok: true,
      status: 'awake',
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
      timestamp: new Date().toISOString(),
      uptime: Math.floor(process.uptime()),
      system: 'Catheryne Ríos Estética Backend',
    };
  }
}

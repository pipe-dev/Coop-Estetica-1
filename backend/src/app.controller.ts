import { Controller, Get } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';

@Controller('api')
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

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

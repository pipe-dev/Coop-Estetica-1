import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientThrottlerGuard } from './common/guards/client-throttler.guard';
import { APP_GUARD } from '@nestjs/core';

import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { CoreModule } from './common/core.module';
import { ServicesModule } from './services/services.module';
import { ProductsModule } from './products/products.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { TeamModule } from './team/team.module';
import { CashModule } from './cash/cash.module';
import { ConfigNegocioModule } from './config-negocio/config-negocio.module';
import { ClientsModule } from './clients/clients.module';
import { AiModule } from './ai/ai.module';
import { TelemetryModule } from './telemetry/telemetry.module';
import { MediaModule } from './media/media.module';
import { AppController } from './app.controller';

@Module({
  controllers: [AppController],
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([
      {
        name: 'short',
        ttl: 1000,
        limit: 40, // 40 peticiones por segundo
      },
      {
        name: 'medium',
        ttl: 60000,
        limit: 600, // 600 peticiones por minuto (soporta múltiples clientes en la misma IP de red móvil)
      },
    ]),
    PrismaModule,
    AuthModule,
    CoreModule,
    ServicesModule,
    ProductsModule,
    AppointmentsModule,
    TeamModule,
    CashModule,
    ConfigNegocioModule,
    ClientsModule,
    AiModule,
    TelemetryModule,
    MediaModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ClientThrottlerGuard,
    },
  ],
})
export class AppModule {}

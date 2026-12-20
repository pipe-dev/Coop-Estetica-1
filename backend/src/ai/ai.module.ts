import { Module } from '@nestjs/common';
import { AiService } from './ai.service';
import { AiController } from './ai.controller';

import { AppointmentsModule } from '../appointments/appointments.module';
import { CashModule } from '../cash/cash.module';
import { TeamModule } from '../team/team.module';
import { ProductsModule } from '../products/products.module';
import { ServicesModule } from '../services/services.module';
import { ClientsModule } from '../clients/clients.module';

@Module({
  imports: [AppointmentsModule, CashModule, TeamModule, ProductsModule, ServicesModule, ClientsModule],
  controllers: [AiController],
  providers: [AiService],
  exports: [AiService]
})
export class AiModule {}

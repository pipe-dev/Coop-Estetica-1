import { Global, Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { OperationsService } from './operations.service';
import { PinService } from './pin.service';

/** Piezas que usan todos los módulos. Es global: ningún módulo necesita importarla. */
@Global()
@Module({
  controllers: [AuditController],
  providers: [OperationsService, PinService],
  exports: [OperationsService, PinService],
})
export class CoreModule {}

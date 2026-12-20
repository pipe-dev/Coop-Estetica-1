import { Module } from '@nestjs/common';
import { CashService } from './cash.service';
import { CashReportsService } from './cash-reports.service';
import { CashController } from './cash.controller';

@Module({
  controllers: [CashController],
  providers: [CashService, CashReportsService],
  exports: [CashService, CashReportsService],
})
export class CashModule {}

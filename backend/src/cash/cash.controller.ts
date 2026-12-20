import { Body, Controller, Get, Param, Post, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { CashReportsService } from './cash-reports.service';
import { CashService } from './cash.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
@Controller('api/cash')
export class CashController {
  constructor(
    private readonly cashService: CashService,
    private readonly reports: CashReportsService,
  ) {}

  // ----------------------------------------------------
  // TURNOS DE CAJA
  // ----------------------------------------------------
  @Get('active')
  getActiveSession() {
    return this.cashService.getActiveSession();
  }

  @Get('sessions')
  getAllSessions() {
    return this.cashService.getAllSessions();
  }

  @Post('open')
  openSession(@Body() body: any, @Request() req: any) {
    return this.cashService.openSession(body || {}, req.user);
  }

  @Post('close')
  closeSession(@Body() body: any, @Request() req: any) {
    return this.cashService.closeSession(body || {}, req.user);
  }

  @Post('sessions/:id/explain')
  explainDifference(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.cashService.explainDifference(id, body?.note, req.user);
  }

  @Roles('OWNER')
  @Post('reconcile/:id')
  reconcileSession(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.cashService.reconcileSession(id, body || {}, req.user);
  }

  // ----------------------------------------------------
  // MOVIMIENTOS
  // ----------------------------------------------------
  @Get('transactions')
  getTransactions(@Query('limit') limit?: string) {
    return this.cashService.getTransactions(limit ? parseInt(limit, 10) : 300);
  }

  @Post('transactions')
  createTransaction(@Body() body: any, @Request() req: any) {
    return this.cashService.createTransaction(body || {}, req.user);
  }

  @Post('expenses')
  createExpense(@Body() body: any, @Request() req: any) {
    return this.cashService.createExpense(body || {}, req.user);
  }

  @Post('advances')
  createAdvance(@Body() body: any, @Request() req: any) {
    return this.cashService.createAdvance(body || {}, req.user);
  }

  @Roles('OWNER')
  @Post('transactions/:id/void')
  voidTransaction(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.cashService.voidTransaction(id, body?.reason, req.user);
  }

  // ----------------------------------------------------
  // NÓMINA
  // ----------------------------------------------------
  @Get('payroll')
  getPayrollRecords(@Query('specialistId') specialistId?: string) {
    return this.cashService.getPayrollRecords(specialistId);
  }

  @Get('payroll/pending')
  getPendingPayroll(@Query('until') until?: string) {
    return this.cashService.getPendingPayroll(until);
  }

  @Post('payroll')
  settlePayroll(@Body() body: any, @Request() req: any) {
    return this.cashService.settlePayroll(body || {}, req.user);
  }

  @Roles('OWNER')
  @Post('payroll/:id/void')
  voidPayroll(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.cashService.voidPayroll(id, body?.reason, req.user);
  }

  // ----------------------------------------------------
  // VISTAS FINANCIERAS
  // ----------------------------------------------------
  @Get('summary')
  getCashSummary() {
    return this.reports.getCashSummary();
  }

  @Get('daily-matrix')
  getDailyMatrix(@Query('date') date?: string) {
    return this.reports.getDailyMatrix(date);
  }

  @Get('monthly-ledger')
  getMonthlyLedger(@Query('year') year?: string, @Query('month') month?: string) {
    return this.reports.getMonthlyLedger(year ? Number(year) : undefined, month ? Number(month) : undefined);
  }

  @Get('category-flow')
  getCategoryFlow(@Query('startDate') startDate?: string, @Query('endDate') endDate?: string) {
    return this.reports.getCategoryFlow(startDate, endDate);
  }
}

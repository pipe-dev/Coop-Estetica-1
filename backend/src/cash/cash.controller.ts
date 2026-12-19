import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Request,
  UseGuards,
  ForbiddenException,
  Headers,
} from '@nestjs/common';
import { CashService } from './cash.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { IdempotencyService } from '../idempotency/idempotency.service';

@UseGuards(JwtAuthGuard)
@Controller('api/cash')
export class CashController {
  constructor(
    private readonly cashService: CashService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private ensureFinancialAccess(req: any) {
    if (req.user?.role === 'SPECIALIST' || req.user?.role === 'ADMIN_PRODUCTOS') {
      throw new ForbiddenException('Acceso denegado: No tienes autorización para el módulo de caja financiera.');
    }
  }

  private async withIdempotency(
    key: string | undefined,
    endpoint: string,
    method: string,
    userId: string | undefined,
    fn: () => Promise<any>,
  ) {
    if (key) {
      const cached = await this.idempotency.check(key, endpoint, method, userId);
      if (cached) {
        return cached.body;
      }
    }

    const result = await fn();

    if (key) {
      await this.idempotency.complete(key, endpoint, method, 200, result, userId);
    }

    return result;
  }

  @Get('active')
  async getActiveSession(@Request() req: any) {
    this.ensureFinancialAccess(req);
    return this.cashService.getActiveSession();
  }

  @Get('sessions')
  async getAllSessions(@Request() req: any) {
    this.ensureFinancialAccess(req);
    return this.cashService.getAllSessions();
  }

  @Post('open')
  async openSession(@Body() body: any, @Request() req: any, @Headers('idempotency-key') idempotencyKeyHeader?: string) {
    this.ensureFinancialAccess(req);
    const key = body.idempotencyKey || idempotencyKeyHeader;
    return this.withIdempotency(
      key,
      '/api/cash/open',
      'POST',
      req.user?.id,
      () =>
        this.cashService.openSession({
          ...body,
          responsibleId: body.responsibleId || req.user?.id || '1',
          responsibleName: body.responsibleName || req.user?.name || 'Catheryne Ríos',
        }, req.user),
    );
  }

  @Post('close')
  async closeSession(@Body() body: any, @Request() req: any, @Headers('idempotency-key') idempotencyKeyHeader?: string) {
    this.ensureFinancialAccess(req);
    const key = body.idempotencyKey || idempotencyKeyHeader;
    return this.withIdempotency(
      key,
      '/api/cash/close',
      'POST',
      req.user?.id,
      () => this.cashService.closeSession(body, req.user),
    );
  }

  @Post('reconcile/:id')
  async reconcileSession(
    @Param('id') id: string,
    @Body() body: any,
    @Request() req: any,
    @Headers('idempotency-key') idempotencyKeyHeader?: string,
  ) {
    if (req.user?.role !== 'OWNER') {
      throw new ForbiddenException('Acceso denegado: Solo la Propietaria (CEO) tiene autorización para reconciliar arqueos de caja.');
    }
    const key = body.idempotencyKey || idempotencyKeyHeader;
    return this.withIdempotency(
      key,
      `/api/cash/reconcile/${id}`,
      'POST',
      req.user?.id,
      () =>
        this.cashService.reconcileSession(
          id,
          {
            ...body,
            resolvedBy: body.resolvedBy || req.user?.name || 'Catheryne Ríos (Propietaria)',
          },
          req.user,
        ),
    );
  }

  @Get('transactions')
  async getTransactions(@Query('limit') limit: string, @Request() req: any) {
    this.ensureFinancialAccess(req);
    return this.cashService.getTransactions(limit ? parseInt(limit, 10) : 300);
  }

  @Get('summary')
  async getCashSummary(@Request() req: any) {
    this.ensureFinancialAccess(req);
    return this.cashService.getCashSummary();
  }

  @Get('payroll')
  async getPayrollRecords(@Query('specialistId') specialistId: string, @Request() req: any) {
    this.ensureFinancialAccess(req);
    return this.cashService.getPayrollRecords(specialistId);
  }

  @Post('payroll')
  async settlePayroll(@Body() body: any, @Request() req: any, @Headers('idempotency-key') idempotencyKeyHeader?: string) {
    this.ensureFinancialAccess(req);
    const key = body.idempotencyKey || idempotencyKeyHeader;
    return this.withIdempotency(
      key,
      '/api/cash/payroll',
      'POST',
      req.user?.id,
      () =>
        this.cashService.settlePayroll({
          ...body,
          authorizedBy: body.authorizedBy || req.user?.name || 'Catheryne Ríos (Propietaria)',
        }, req.user),
    );
  }

  @Post('transactions')
  async createTransaction(@Body() body: any, @Request() req: any, @Headers('idempotency-key') idempotencyKeyHeader?: string) {
    this.ensureFinancialAccess(req);
    const key = body.idempotencyKey || idempotencyKeyHeader;
    return this.withIdempotency(
      key,
      '/api/cash/transactions',
      'POST',
      req.user?.id,
      () => this.cashService.createTransaction(body, req.user),
    );
  }

  // ----------------------------------------------------
  // SUITE FINANCIERA (EXCEL A WEB) ENDPOINTS
  // ----------------------------------------------------
  @Get('daily-matrix')
  async getDailyMatrix(@Query('date') date: string, @Request() req: any) {
    this.ensureFinancialAccess(req);
    return this.cashService.getDailyMatrix(date);
  }

  @Get('monthly-ledger')
  async getMonthlyLedger(
    @Query('year') year: string,
    @Query('month') month: string,
    @Request() req: any,
  ) {
    this.ensureFinancialAccess(req);
    return this.cashService.getMonthlyLedger(
      year ? parseInt(year, 10) : undefined,
      month ? parseInt(month, 10) : undefined
    );
  }

  @Get('category-flow')
  async getCategoryFlow(
    @Query('startDate') startDate: string,
    @Query('endDate') endDate: string,
    @Request() req: any,
  ) {
    this.ensureFinancialAccess(req);
    return this.cashService.getCategoryFlow(startDate, endDate);
  }

  @Post('expenses')
  async createExpense(@Body() body: any, @Request() req: any, @Headers('idempotency-key') idempotencyKeyHeader?: string) {
    this.ensureFinancialAccess(req);
    const key = body.idempotencyKey || idempotencyKeyHeader;
    return this.withIdempotency(
      key,
      '/api/cash/expenses',
      'POST',
      req.user?.id,
      () => this.cashService.createExpense(body, req.user),
    );
  }

  @Post('advances')
  async createAdvance(@Body() body: any, @Request() req: any, @Headers('idempotency-key') idempotencyKeyHeader?: string) {
    this.ensureFinancialAccess(req);
    const key = body.idempotencyKey || idempotencyKeyHeader;
    return this.withIdempotency(
      key,
      '/api/cash/advances',
      'POST',
      req.user?.id,
      () => this.cashService.createAdvance(body, req.user),
    );
  }
}

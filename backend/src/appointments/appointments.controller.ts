import { Controller, Get, Post, Put, Patch, Delete, Body, Param, Query, Request, UseGuards, ForbiddenException, Headers } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AppointmentsService } from './appointments.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { IdempotencyService } from '../idempotency/idempotency.service';

@Controller('api/appointments')
export class AppointmentsController {
  constructor(
    private readonly appointmentsService: AppointmentsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  private ensureAppointmentsAccess(req: any) {
    if (req.user?.role === 'ADMIN_PRODUCTOS') {
      throw new ForbiddenException('Acceso denegado: El Administrador de Productos no tiene acceso a la agenda.');
    }
  }

  // ----------------------------------------------------
  // PUBLIC AVAILABILITY & CONTINUOUS BLOCK CALCULATION
  // ----------------------------------------------------
  @Throttle({ short: { limit: 15, ttl: 60000 }, medium: { limit: 60, ttl: 300000 } })
  @Get('availability')
  async getAvailability(
    @Query('date') date: string,
    @Query('duration') duration?: string,
    @Query('specialistId') specialistId?: string,
  ) {
    return this.appointmentsService.getAvailability(date, Number(duration) || 60, specialistId, { rejectPast: true });
  }

  // ----------------------------------------------------
  // PUBLIC BOOKING ENDPOINT (S.H.I.E.L.D. Anti-Spam / Rate-Limited)
  // ----------------------------------------------------
  @Throttle({ short: { limit: 3, ttl: 60000 }, medium: { limit: 6, ttl: 300000 } })
  @Post('book')
  async bookAppointment(@Body() body: any) {
    return this.appointmentsService.bookAppointment(body, { rejectPast: true });
  }

  // ----------------------------------------------------
  // ADMIN WALK-IN BOOKING (Permite turnos del día para recepción)
  // ----------------------------------------------------
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post('admin-book')
  async adminBookAppointment(@Body() body: any) {
    return this.appointmentsService.bookAppointment(body, { rejectPast: false });
  }

  // ----------------------------------------------------
  // AGENDA QUERY (Protegido para Personal Autorizado)
  // ----------------------------------------------------
  @UseGuards(JwtAuthGuard)
  @Get()
  async getAgenda(
    @Request() req,
    @Query('date') dateQuery?: string,
    @Query('role') role?: string,
    @Query('specialistId') specialistId?: string,
  ) {
    this.ensureAppointmentsAccess(req);
    const userRole = req.user?.role || role || 'OWNER';
    // Seguridad IDOR: una SPECIALIST solo consulta el teamMemberId firmado dentro de su JWT
    const effectiveSpecialistId = userRole === 'SPECIALIST'
      ? req.user?.teamMemberId || undefined
      : (req.user?.teamMemberId || specialistId);
    return this.appointmentsService.getAgendaForUser(
      { id: req.user?.id || '1', role: userRole, teamMemberId: effectiveSpecialistId },
      dateQuery
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post(':id/pay')
  async payAppointment(
    @Param('id') id: string,
    @Body() body: { paymentMethod?: string; totalPrice?: number; commissionRate?: number; commissionAmount?: number; supplyCost?: number; aestheticAmount?: number; notes?: string; idempotencyKey?: string },
    @Request() req: any,
    @Headers('idempotency-key') idempotencyKeyHeader?: string,
  ) {
    const key = body.idempotencyKey || idempotencyKeyHeader;
    const endpoint = `/api/appointments/${id}/pay`;

    if (key) {
      const cached = await this.idempotency.check(key, endpoint, 'POST', req.user?.id);
      if (cached) {
        return cached.body;
      }
    }

    const result = await this.appointmentsService.payAppointment(id, body, req.user);

    if (key) {
      await this.idempotency.complete(key, endpoint, 'POST', 200, result, req.user?.id);
    }

    return result;
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/status')
  async updateStatus(
    @Param('id') id: string,
    @Body() body: { status: string; totalPrice?: number; commissionAmount?: number; commissionRate?: number; supplyCost?: number; aestheticAmount?: number; paymentMethod?: string; notes?: string },
    @Request() req: any
  ) {
    this.ensureAppointmentsAccess(req);
    if (body?.status === 'Pagada') {
      return this.appointmentsService.payAppointment(id, body, req.user);
    }
    return this.appointmentsService.updateStatus(id, body.status, req.user, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post('block')
  async blockSlot(@Body() body: any) {
    return this.appointmentsService.blockSlot(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Put(':id')
  async updateAppointment(@Param('id') id: string, @Body() body: any) {
    // El PUT de edición nunca cambia el estado de la cita.
    // Los cambios de estado solo pasan por PATCH /:id/status, POST /:id/pay y POST /:id/cancel.
    const { status, ...rest } = body || {};
    void status;
    return this.appointmentsService.updateAppointment(id, rest);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Delete(':id')
  async deleteAppointment(@Param('id') id: string) {
    return this.appointmentsService.deleteAppointment(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/cancel')
  async cancelAppointment(@Param('id') id: string, @Body() body: any, @Request() req: any, @Headers('idempotency-key') idempotencyKeyHeader?: string) {
    this.ensureAppointmentsAccess(req);
    const key = body.idempotencyKey || idempotencyKeyHeader;
    const endpoint = `/api/appointments/${id}/cancel`;

    if (key) {
      const cached = await this.idempotency.check(key, endpoint, 'POST', req.user?.id);
      if (cached) {
        return cached.body;
      }
    }

    const result = await this.appointmentsService.cancelAppointment(
      id,
      {
        ...body,
        canceledBy: body.canceledBy || req.user?.name || 'Administración',
        ownerPin: body.ownerPin || body.owner_pin,
      },
      req.user
    );

    if (key) {
      await this.idempotency.complete(key, endpoint, 'POST', 200, result, req.user?.id);
    }

    return result;
  }
}

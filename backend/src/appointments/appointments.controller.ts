import { Controller, Get, Post, Put, Patch, Delete, Body, Param, Query, Request, UseGuards, ForbiddenException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AppointmentsService } from './appointments.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@Controller('api/appointments')
export class AppointmentsController {
  constructor(private readonly appointmentsService: AppointmentsService) {}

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
    return this.appointmentsService.getAvailability(date, Number(duration) || 60, specialistId);
  }

  // ----------------------------------------------------
  // PUBLIC BOOKING ENDPOINT (S.H.I.E.L.D. Anti-Spam / Rate-Limited)
  // ----------------------------------------------------
  @Throttle({ short: { limit: 3, ttl: 60000 }, medium: { limit: 6, ttl: 300000 } })
  @Post('book')
  async bookAppointment(@Body() body: any) {
    return this.appointmentsService.bookAppointment(body);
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
    const effectiveSpecialistId = req.user?.teamMemberId || specialistId;
    return this.appointmentsService.getAgendaForUser(
      { id: req.user?.id || '1', role: userRole, teamMemberId: effectiveSpecialistId },
      dateQuery
    );
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id/status')
  async updateStatus(
    @Param('id') id: string,
    @Body() body: { status: string; commissionAmount?: number; commissionRate?: number; supplyCost?: number; aestheticAmount?: number; paymentMethod?: string },
    @Request() req: any
  ) {
    this.ensureAppointmentsAccess(req);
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
    return this.appointmentsService.updateAppointment(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Delete(':id')
  async deleteAppointment(@Param('id') id: string) {
    return this.appointmentsService.deleteAppointment(id);
  }

  @UseGuards(JwtAuthGuard)
  @Post(':id/cancel')
  async cancelAppointment(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    this.ensureAppointmentsAccess(req);
    return this.appointmentsService.cancelAppointment(
      id,
      {
        ...body,
        canceledBy: body.canceledBy || req.user?.name || 'Administración',
      },
      req.user
    );
  }
}

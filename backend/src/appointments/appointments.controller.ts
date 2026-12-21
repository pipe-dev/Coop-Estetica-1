import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, Request, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { webActor } from '../common/actor';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { getClientIp, getIdempotencyKey } from '../common/utils/client-ip';
import { AppointmentsService } from './appointments.service';

@Controller('api/appointments')
export class AppointmentsController {
  constructor(private readonly appointmentsService: AppointmentsService) {}

  // ----------------------------------------------------
  // PÁGINA PÚBLICA
  // ----------------------------------------------------
  @Throttle({ short: { limit: 30, ttl: 60000 }, medium: { limit: 150, ttl: 300000 } })
  @Get('availability')
  getAvailability(
    @Res({ passthrough: true }) res: Response,
    @Query('date') date?: string,
    @Query('duration') duration?: string,
    @Query('specialistId') specialistId?: string,
  ) {
    // Los horarios libres cambian con cada reserva: nunca se guardan en cache.
    res.setHeader('Cache-Control', 'no-store');
    return this.appointmentsService.getAvailability(date, Number(duration) || 60, specialistId);
  }

  @Throttle({ short: { limit: 3, ttl: 60000 }, medium: { limit: 6, ttl: 300000 } })
  @Post('book')
  bookPublic(@Body() body: any, @Req() req: any) {
    return this.appointmentsService.bookPublic(body || {}, webActor(getClientIp(req), getIdempotencyKey(req)));
  }

  // ----------------------------------------------------
  // AGENDA
  // ----------------------------------------------------
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS', 'SPECIALIST')
  @Get()
  getAgenda(@Request() req: any, @Query('date') date?: string) {
    return this.appointmentsService.getAgenda(req.user, date);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post('admin-book')
  bookByStaff(@Body() body: any, @Request() req: any) {
    return this.appointmentsService.bookByStaff(body || {}, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS', 'SPECIALIST')
  @Patch(':id/status')
  updateStatus(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.appointmentsService.updateStatus(id, body?.status, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post('block')
  blockSlot(@Body() body: any, @Request() req: any) {
    return this.appointmentsService.blockSlot(body || {}, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Put(':id')
  updateAppointment(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.appointmentsService.updateAppointment(id, body || {}, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Delete(':id')
  removeBlock(@Param('id') id: string, @Request() req: any) {
    return this.appointmentsService.removeBlock(id, req.user);
  }

  // ----------------------------------------------------
  // COBRO Y ANULACIÓN
  // ----------------------------------------------------
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post(':id/pay')
  payAppointment(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.appointmentsService.payAppointment(id, body || {}, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post(':id/cancel')
  cancelAppointment(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.appointmentsService.cancelAppointment(id, body || {}, req.user);
  }
}

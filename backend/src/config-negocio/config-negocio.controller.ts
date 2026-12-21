import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  UseGuards,
  Res,
  Request,
  ForbiddenException,
} from '@nestjs/common';
import { Response } from 'express';
import { ConfigNegocioService } from './config-negocio.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@Controller('api')
export class ConfigNegocioController {
  constructor(private readonly configService: ConfigNegocioService) {}

  // ----------------------------------------------------
  // CONFIGURACIÓN GENERAL (Pública - Zero Leakage)
  // ----------------------------------------------------
  @Get('config')
  async getPublicConfig(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600');
    return this.configService.getPublicConfig();
  }

  // ----------------------------------------------------
  // CONFIGURACIÓN ADMINISTRATIVA (Protegida por RBAC)
  // ----------------------------------------------------
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER')
  @Get('admin/config')
  async getAdminConfig() {
    return this.configService.getAdminConfig();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER')
  @Put('config')
  async updateConfig(@Body() body: any, @Request() req: any) {
    return this.configService.updateConfig(body, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER')
  @Put('admin/config')
  async updateAdminConfig(@Body() body: any, @Request() req: any) {
    return this.configService.updateConfig(body, req.user);
  }

  // ----------------------------------------------------
  // HORARIO DE RESERVAS (dueña y administración de servicios)
  // ----------------------------------------------------
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Get('admin/schedule')
  async getSchedule() {
    return this.configService.getSchedule();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Put('admin/schedule')
  async updateSchedule(@Body() body: any, @Request() req: any) {
    return this.configService.updateSchedule(body, req.user);
  }

  // ----------------------------------------------------
  // PLANES DE MEMBRESÍA VIP
  // ----------------------------------------------------
  @Get('memberships')
  async getMemberships(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600');
    return this.configService.getAllMemberships(false);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post('admin/memberships')
  async createMembership(@Body() body: any) {
    return this.configService.createMembership(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Put('admin/memberships/:id')
  async updateMembership(@Param('id') id: string, @Body() body: any) {
    return this.configService.updateMembership(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Delete('admin/memberships/:id')
  async deleteMembership(@Param('id') id: string) {
    return this.configService.deleteMembership(id);
  }

  // ----------------------------------------------------
  // DÍAS DE CIERRE, FESTIVOS & VACACIONES
  // ----------------------------------------------------
  @Get('closed-dates')
  async getClosedDates(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600');
    return this.configService.getAllClosedDates();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post('admin/closed-dates')
  async createClosedDate(@Body() body: any, @Request() req: any) {
    return this.configService.createClosedDate(body, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Delete('admin/closed-dates/:id')
  async deleteClosedDate(@Param('id') id: string, @Request() req: any) {
    return this.configService.deleteClosedDate(id, req.user);
  }

  // ----------------------------------------------------
  // ANUNCIOS & PROMOCIONES WEB (ADMIN PRODUCTOS / DUEÑA)
  // ----------------------------------------------------
  @Get('announcements')
  async getPublicAnnouncements(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600');
    return this.configService.getAllAnnouncements(true);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Get('admin/announcements')
  async getAdminAnnouncements() {
    return this.configService.getAllAnnouncements(false);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Post('admin/announcements')
  async createAnnouncement(@Body() body: any) {
    return this.configService.createAnnouncement(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Put('admin/announcements/:id/toggle')
  async toggleAnnouncement(@Param('id') id: string) {
    return this.configService.toggleAnnouncement(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Delete('admin/announcements/:id')
  async deleteAnnouncement(@Param('id') id: string) {
    return this.configService.deleteAnnouncement(id);
  }
}

import { Controller, Get, Post, Put, Patch, Delete, Body, Param, Query, UseGuards, Res, Request } from '@nestjs/common';
import { Response } from 'express';
import { ServicesService } from './services.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@Controller('api')
export class ServicesController {
  constructor(private readonly servicesService: ServicesService) {}

  // ----------------------------------------------------
  // PUBLIC GET (Edge Cached)
  // ----------------------------------------------------
  @Get('categories')
  async getCategories(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600');
    return this.servicesService.getAllCategories(false);
  }

  @Get('services')
  async getServices(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600');
    return this.servicesService.getAllServices(false);
  }

  // ----------------------------------------------------
  // ADMIN CATEGORIES (Protected)
  // ----------------------------------------------------
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Get('admin/categories')
  async getAdminCategories() {
    return this.servicesService.getAllCategories(true);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post('admin/categories')
  async createCategory(@Body() body: { name: string; description?: string; image?: string; order?: number }) {
    return this.servicesService.createCategory(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Put('admin/categories/:id')
  async updateCategory(@Param('id') id: string, @Body() body: any) {
    return this.servicesService.updateCategory(id, body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Delete('admin/categories/:id')
  async deleteCategory(@Param('id') id: string, @Request() req: any) {
    return this.servicesService.deleteCategory(id, req.user);
  }

  // ----------------------------------------------------
  // ADMIN SERVICES (Protected)
  // ----------------------------------------------------
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Get('admin/services')
  async getAdminServices() {
    return this.servicesService.getAllServices(true);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Post('admin/services')
  async createService(@Body() body: any) {
    return this.servicesService.createService(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Put('admin/services/:id')
  async updateService(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.servicesService.updateService(id, body, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Patch('admin/services/:id/toggle')
  async toggleService(@Param('id') id: string, @Request() req: any) {
    return this.servicesService.toggleServiceActive(id, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
  @Delete('admin/services/:id')
  async deleteService(@Param('id') id: string, @Request() req: any) {
    return this.servicesService.deleteService(id, req.user);
  }
}

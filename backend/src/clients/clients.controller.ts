import { Controller, Get, Post, Put, Delete, Body, Param, Query, UseGuards, Request } from '@nestjs/common';
import { ClientsService } from './clients.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS')
@Controller('api')
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Get('clients')
  async getAllClients(
    @Query('search') search?: string,
    @Query('limit') limit?: string,
  ) {
    return this.clientsService.getAllClients(search, limit ? Number(limit) : 300);
  }

  @Get('clients/:id')
  async getClientById(@Param('id') id: string) {
    return this.clientsService.getClientById(id);
  }

  @Post('clients')
  async createClient(@Body() body: any) {
    return this.clientsService.createClient(body);
  }

  @Put('clients/:id')
  async updateClient(@Param('id') id: string, @Body() body: any) {
    return this.clientsService.updateClient(id, body);
  }

  @Delete('clients/:id')
  async deleteClient(@Param('id') id: string, @Request() req: any) {
    return this.clientsService.deleteClient(id, req.user);
  }
}

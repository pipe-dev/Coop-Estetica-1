import { Controller, Get, Post, Put, Patch, Delete, Body, Param, UseGuards, Res, Request } from '@nestjs/common';
import { Response } from 'express';
import { ProductsService } from './products.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@Controller('api')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  // Public (Edge Cache)
  @Get('products')
  async getProducts(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=300, stale-while-revalidate=600');
    return this.productsService.getAllPublic();
  }

  // Admin Protected
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Get('admin/products')
  async getAdminProducts() {
    return this.productsService.getAllAdmin();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Post('admin/products')
  async createProduct(@Body() body: any, @Request() req: any) {
    return this.productsService.create(body, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Post('admin/products/bulk')
  async bulkCreateProductDrafts(@Body() body: any) {
    return this.productsService.bulkCreateDrafts(body);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Put('admin/products/:id')
  async updateProduct(@Param('id') id: string, @Body() body: any, @Request() req: any) {
    return this.productsService.update(id, body, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Patch('admin/products/:id/toggle')
  async toggleProduct(@Param('id') id: string) {
    return this.productsService.toggleAvailability(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_SERVICIOS', 'ADMIN_PRODUCTOS')
  @Post('admin/products/:id/sell')
  async sellProduct(@Param('id') id: string, @Body() body: { qty?: number; paymentMethod?: string; clientName?: string; notes?: string }, @Request() req: any) {
    return this.productsService.sellProduct(id, body, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Get('admin/products/sales')
  async listSales() {
    return this.productsService.listSales();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Post('admin/products/sales/:id/void')
  async voidSale(@Param('id') id: string, @Body() body: { reason?: string }, @Request() req: any) {
    return this.productsService.voidSale(id, body?.reason, req.user);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('OWNER', 'ADMIN', 'ADMIN_PRODUCTOS')
  @Delete('admin/products/:id')
  async deleteProduct(@Param('id') id: string, @Request() req: any) {
    return this.productsService.delete(id, req.user);
  }
}

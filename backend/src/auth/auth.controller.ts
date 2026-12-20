import { Body, Controller, Get, Post, Req, Request, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { getClientIp, getClientKey } from '../common/utils/client-ip';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';

@Controller('api/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  // Los intentos fallidos los bloquea PinService; este límite frena ráfagas.
  @Throttle({ short: { limit: 30, ttl: 60000 }, medium: { limit: 60, ttl: 300000 } })
  @Post('verify-pin')
  async verifyPin(@Body() body: { pin?: string }, @Req() req: any) {
    return this.authService.verifyPin(body?.pin, getClientIp(req), getClientKey(req));
  }

  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 10, ttl: 60000 }, medium: { limit: 30, ttl: 300000 } })
  @Post('change-my-pin')
  async changeOwnPin(@Body() body: { currentPin?: string; newPin?: string }, @Request() req: any) {
    return this.authService.changeOwnPin(req.user, body?.currentPin, body?.newPin);
  }

  @UseGuards(JwtAuthGuard)
  @Post('specialist-session')
  async bindSpecialistSession(@Body() body: { teamMemberId?: string }, @Request() req: any) {
    return this.authService.bindSpecialistSession(req.user, body?.teamMemberId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('profile')
  getProfile(@Request() req: any) {
    const { id, name, role, teamMemberId, personal } = req.user;
    return { id, name, role, teamMemberId, personal };
  }
}

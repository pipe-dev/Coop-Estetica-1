import { Controller, Post, Get, Query, Body, Res, UseGuards, Request, ForbiddenException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { AiService } from './ai.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@Controller('api/ai')
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 15, ttl: 60000 }, medium: { limit: 40, ttl: 300000 } })
  @Post('chat')
  async chat(@Body() body: { messages: any[] }, @Request() req: any) {
    if (req.user?.role !== 'OWNER') {
      throw new ForbiddenException('Acceso denegado: Catheryne AI es exclusiva de la Propietaria.');
    }
    return this.aiService.generateChatCompletion(body.messages || [], req.user);
  }

  @UseGuards(JwtAuthGuard)
  @Throttle({ short: { limit: 10, ttl: 60000 }, medium: { limit: 30, ttl: 300000 } })
  @Get('tts')
  async streamTts(
    @Query('text') text: string,
    @Query('voice') voice: string,
    @Res() res: Response,
    @Request() req: any
  ) {
    if (req.user?.role !== 'OWNER') {
      throw new ForbiddenException('Acceso denegado.');
    }
    return this.aiService.streamSpeech(text, voice, res);
  }
}

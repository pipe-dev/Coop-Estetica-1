import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { getClientKey } from '../utils/client-ip';

/** Límite de peticiones por visitante real (con la IP del proxy, todos compartían el mismo contador). */
@Injectable()
export class ClientThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return getClientKey(req);
  }
}

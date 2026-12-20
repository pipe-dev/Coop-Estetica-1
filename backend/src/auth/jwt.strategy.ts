import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Actor } from '../common/actor';
import { PinField, PinService } from '../common/pin.service';
import { getClientIp, getIdempotencyKey } from '../common/utils/client-ip';
import { PrismaService } from '../prisma/prisma.service';
import { getJwtSecret } from './jwt-secret';

export interface SessionPayload {
  sub: string;
  name?: string;
  teamMemberId?: string | null;
  /** Huella del PIN con el que se entró: si el PIN cambia, la sesión deja de servir. */
  pv?: string;
  /** Solo telemetría: PIN con el que se abrió la consola. */
  via?: PinField;
}

/** Sesiones abiertas con un PIN compartido. El rol sale de aquí, nunca de lo que diga el token. */
export const SHARED_SESSIONS: Record<string, { role: string; name: string; field: PinField }> = {
  'admin-owner': { role: 'OWNER', name: 'Catheryne Ríos (Propietaria)', field: 'masterPinHash' },
  'staff-admin-servicios': { role: 'ADMIN_SERVICIOS', name: 'Administradora de Servicios', field: 'servicesAdminPinHash' },
  'staff-admin-productos': { role: 'ADMIN_PRODUCTOS', name: 'Administrador de Productos', field: 'productsAdminPinHash' },
  'staff-specialist': { role: 'SPECIALIST', name: 'Especialista', field: 'specialistPinHash' },
  'telemetry-viewer': { role: 'TELEMETRY', name: 'Auditor de Telemetría', field: 'telemetryPinHash' },
};

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pins: PinService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: getJwtSecret(),
      passReqToCallback: true,
    });
  }

  async validate(req: any, payload: SessionPayload): Promise<Actor> {
    const request = { ip: getClientIp(req), idempotencyKey: getIdempotencyKey(req) };

    const shared = SHARED_SESSIONS[payload.sub];
    if (shared) {
      const hashes = await this.pins.roleHashes();
      if (payload.pv !== this.pins.version(hashes[payload.via || shared.field])) {
        throw new UnauthorizedException('El PIN de esta sesión cambió. Vuelve a entrar.');
      }
      const isSpecialist = shared.role === 'SPECIALIST';
      return {
        id: payload.sub,
        name: (isSpecialist && payload.name) || shared.name,
        role: shared.role,
        teamMemberId: isSpecialist ? payload.teamMemberId || null : null,
        personal: false,
        ...request,
      };
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, name: true, role: true, active: true, teamMemberId: true, pinHash: true },
    });
    if (!user || !user.active || payload.pv !== this.pins.version(user.pinHash)) {
      throw new UnauthorizedException('Tu usuario fue desactivado o tu PIN cambió. Vuelve a entrar.');
    }
    return {
      id: user.id,
      name: user.name,
      role: user.role,
      teamMemberId: user.teamMemberId,
      personal: true,
      ...request,
    };
  }
}

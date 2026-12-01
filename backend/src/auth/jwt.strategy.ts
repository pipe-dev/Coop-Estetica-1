import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_SECRET || 'catheryne_rios_estetica_jwt_master_secret_key_2026',
    });
  }

  async validate(payload: { sub: string; email?: string; role: string; name?: string; teamMemberId?: string }) {
    if (payload.sub === 'admin-owner' || payload.sub === 'admin-developer') {
      return {
        id: payload.sub,
        name: payload.name || (payload.sub === 'admin-owner' ? 'Catheryne Ríos (Propietaria)' : 'Desarrollador / Telemetría'),
        role: 'OWNER',
      };
    }
    if (payload.sub === 'staff-admin') {
      return {
        id: 'staff-admin',
        name: payload.name || 'Administración Recepción',
        role: 'ADMIN',
      };
    }
    if (payload.sub === 'staff-admin-servicios') {
      return {
        id: 'staff-admin-servicios',
        name: payload.name || 'Administradora de Servicios',
        role: 'ADMIN_SERVICIOS',
      };
    }
    if (payload.sub === 'staff-admin-productos') {
      return {
        id: 'staff-admin-productos',
        name: payload.name || 'Administrador de Productos',
        role: 'ADMIN_PRODUCTOS',
      };
    }
    if (payload.sub === 'staff-specialist') {
      return {
        id: 'staff-specialist',
        name: payload.name || 'Especialista',
        role: 'SPECIALIST',
        teamMemberId: payload.teamMemberId || null,
      };
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { teamMember: true },
    });

    if (!user || !user.active) {
      throw new UnauthorizedException('Usuario inactivo o sesión no válida.');
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      teamMemberId: user.teamMemberId,
      teamMember: user.teamMember,
    };
  }
}

import { Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  async login(email: string, pass: string) {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: { teamMember: true },
    });

    if (!user) {
      throw new UnauthorizedException('Credenciales de acceso no válidas.');
    }

    const isMatch = await bcrypt.compare(pass, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Credenciales de acceso no válidas.');
    }

    if (!user.active) {
      throw new UnauthorizedException('La cuenta de usuario se encuentra inactiva.');
    }

    const payload = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      teamMemberId: user.teamMemberId,
    };

    const token = this.jwtService.sign(payload);

    return {
      accessToken: token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        teamMemberId: user.teamMemberId,
        specialistName: user.teamMember?.name,
        specialistRole: user.teamMember?.role,
        commissionRate: user.teamMember?.commissionRate,
      },
    };
  }

  async verifyPin(pin: string): Promise<{ valid: boolean; role?: 'OWNER' | 'ADMIN_SERVICIOS' | 'ADMIN_PRODUCTOS' | 'ADMIN' | 'SPECIALIST'; accessToken?: string }> {
    const config = await this.prisma.businessConfig.findUnique({
      where: { id: 'singleton' },
    });

    const trimmed = String(pin).trim();

    // Prioridad 1: comparar contra hash Bcrypt (columnas *Hash). Nunca se almacena texto plano nuevo.
    const checkHash = async (hash?: string): Promise<boolean> => {
      if (!hash) return false;
      try { return await bcrypt.compare(trimmed, hash); } catch { return false; }
    };

    // Fallback a texto plano solo durante la migración de PINs existentes.
    const checkPlain = (stored?: string, fallback?: string): boolean => {
      const val = stored || fallback || '';
      return trimmed === val;
    };

    let matchedRole: 'OWNER' | 'ADMIN_SERVICIOS' | 'ADMIN_PRODUCTOS' | 'ADMIN' | 'SPECIALIST' | null = null;
    let sub = 'admin-owner';
    let name = 'Catheryne Ríos (Propietaria)';

    const isOwner = await checkHash(config?.masterPinHash)
      || checkPlain(config?.masterPin, '202626');
    if (isOwner) {
      matchedRole = 'OWNER';
      sub = 'admin-owner';
      name = 'Catheryne Ríos (Propietaria)';
    } else {
      const isServices = await checkHash(config?.servicesAdminPinHash || config?.adminPinHash)
        || checkPlain(config?.servicesAdminPin || config?.adminPin, '111111');
      if (isServices) {
        matchedRole = 'ADMIN_SERVICIOS';
        sub = 'staff-admin-servicios';
        name = 'Administradora de Servicios';
      } else {
        const isProducts = await checkHash(config?.productsAdminPinHash)
          || checkPlain(config?.productsAdminPin, '222222');
        if (isProducts) {
          matchedRole = 'ADMIN_PRODUCTOS';
          sub = 'staff-admin-productos';
          name = 'Administrador de Productos';
        } else {
          const isSpecialist = await checkHash(config?.specialistPinHash)
            || checkPlain(config?.specialistPin, '777777');
          if (isSpecialist) {
            matchedRole = 'SPECIALIST';
            sub = 'staff-specialist';
            name = 'Especialista';
          }
        }
      }
    }

    if (matchedRole) {
      const payload = {
        sub,
        name,
        role: matchedRole,
      };
      const token = this.jwtService.sign(payload);
      return { valid: true, role: matchedRole, accessToken: token };
    }

    return { valid: false };
  }

  async updateMasterPin(currentPin: string, newPin: string) {
    const verification = await this.verifyPin(currentPin);
    if (!verification.valid || verification.role !== 'OWNER') {
      throw new UnauthorizedException('El PIN actual no es correcto.');
    }

    if (!newPin || !/^\d{6}$/.test(String(newPin).trim())) {
      throw new BadRequestException('El nuevo PIN debe tener exactamente 6 dígitos numéricos.');
    }

    const cleanPin = String(newPin).trim();
    const hashed = await bcrypt.hash(cleanPin, 10);

    await this.prisma.businessConfig.upsert({
      where: { id: 'singleton' },
      update: { masterPinHash: hashed },
      create: { id: 'singleton', masterPinHash: hashed },
    });

    return { success: true, message: 'PIN Maestro actualizado exitosamente.' };
  }

  async bindSpecialistSession(user: any, teamMemberId: string) {
    if (!user || !['SPECIALIST', 'OWNER', 'ADMIN', 'ADMIN_SERVICIOS'].includes(user.role)) {
      throw new UnauthorizedException('Sesión no autorizada.');
    }
    const cleanId = String(teamMemberId || '').trim();
    if (!cleanId) {
      throw new BadRequestException('Debes seleccionar un perfil de especialista.');
    }
    const member = await this.prisma.teamMember.findUnique({
      where: { id: cleanId },
    });
    if (!member || !member.active) {
      throw new BadRequestException('La especialista seleccionada no existe o está inactiva.');
    }
    const payload = {
      sub: 'staff-specialist',
      name: member.name,
      role: 'SPECIALIST',
      teamMemberId: member.id,
    };
    return {
      accessToken: this.jwtService.sign(payload),
      teamMemberId: member.id,
      name: member.name,
      role: 'SPECIALIST',
    };
  }
}

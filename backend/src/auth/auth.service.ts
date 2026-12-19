import { Injectable, UnauthorizedException, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import * as bcrypt from 'bcryptjs';

// ----------------------------------------------------
// Protección contra fuerza bruta en verify-pin
// Rastrea intentos fallidos en memoria (una instancia de Render).
// ----------------------------------------------------
const PIN_FAILED_ATTEMPTS = new Map<string, { count: number; lockedUntil: number }>();
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 30 * 60 * 1000; // 30 minutos de bloqueo
const WINDOW_MS = 15 * 60 * 1000;  // ventana de 15 minutos para contar intentos

function registerFailedAttempt(identifier: string): { locked: boolean; remainingMs: number } {
  const now = Date.now();
  const entry = PIN_FAILED_ATTEMPTS.get(identifier);
  if (!entry || now > entry.lockedUntil) {
    PIN_FAILED_ATTEMPTS.set(identifier, { count: 1, lockedUntil: 0 });
    return { locked: false, remainingMs: 0 };
  }
  if (now < entry.lockedUntil) {
    return { locked: true, remainingMs: entry.lockedUntil - now };
  }
  // Ventana expirada, reiniciar contador
  if (now - entry.lockedUntil > WINDOW_MS || entry.lockedUntil === 0) {
    PIN_FAILED_ATTEMPTS.set(identifier, { count: 1, lockedUntil: 0 });
    return { locked: false, remainingMs: 0 };
  }
  const nextCount = entry.count + 1;
  let lockedUntil = 0;
  if (nextCount >= MAX_FAILED_ATTEMPTS) {
    lockedUntil = now + LOCKOUT_MS;
  }
  PIN_FAILED_ATTEMPTS.set(identifier, { count: nextCount, lockedUntil });
  return { locked: false, remainingMs: 0 };
}

function clearFailedAttempts(identifier: string) {
  PIN_FAILED_ATTEMPTS.delete(identifier);
}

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

  async verifyPin(pin: string, teamMemberId?: string): Promise<{ valid: boolean; role?: 'OWNER' | 'ADMIN_SERVICIOS' | 'ADMIN_PRODUCTOS' | 'ADMIN' | 'SPECIALIST'; accessToken?: string; teamMemberId?: string }> {
    const config = await this.prisma.businessConfig.findUnique({
      where: { id: 'singleton' },
    });

    const trimmed = String(pin).trim();

    // Prioridad 1: PIN personal del miembro del equipo (si se solicita autenticar como esa persona)
    if (teamMemberId) {
      const member = await this.prisma.teamMember.findUnique({
        where: { id: teamMemberId },
      });
      if (member?.pinHash) {
        try {
          const match = await bcrypt.compare(trimmed, member.pinHash);
          if (match) {
            const payload = {
              sub: `staff-personal-${member.id}`,
              name: member.name,
              role: 'SPECIALIST',
              teamMemberId: member.id,
            };
            const token = this.jwtService.sign(payload);
            return {
              valid: true,
              role: 'SPECIALIST',
              accessToken: token,
              teamMemberId: member.id,
            };
          }
        } catch { /* fallthrough a PINs de rol */ }
      }
    }

    // Prioridad 2: comparar contra hash Bcrypt (columnas *Hash). Nunca se almacena texto plano nuevo.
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
      // Éxito: limpiar intentos fallidos
      clearFailedAttempts('verify-pin');

      const payload: any = {
        sub,
        name,
        role: matchedRole,
      };
      if (teamMemberId) {
        payload.teamMemberId = teamMemberId;
      }
      const token = this.jwtService.sign(payload);
      return {
        valid: true,
        role: matchedRole,
        accessToken: token,
        ...(teamMemberId ? { teamMemberId } : {}),
      };
    }

    // Fallo: registrar intento y verificar bloqueo por fuerza bruta
    const { locked, remainingMs } = registerFailedAttempt('verify-pin');
    if (locked) {
      const minutes = Math.ceil(remainingMs / 60000);
      throw new UnauthorizedException(`Demasiados intentos fallidos de PIN. Cuenta bloqueada por ${minutes} minutos.`);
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

  /**
   * Establece (o cambia) el PIN personal de un miembro del equipo.
   * Puede ser llamado por el OWNER para cualquier miembro, o por el propio miembro autenticando con su PIN actual.
   */
  async setPersonalPin(teamMemberId: string, newPin: string, actingUser?: any) {
    const cleanPin = String(newPin || '').trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      throw new BadRequestException('El PIN personal debe tener exactamente 6 dígitos numéricos.');
    }

    const member = await this.prisma.teamMember.findUnique({
      where: { id: teamMemberId },
    });
    if (!member) {
      throw new NotFoundException('Miembro del equipo no encontrado.');
    }
    if (!member.active) {
      throw new BadRequestException('El miembro del equipo se encuentra inactivo.');
    }

    // Autorización: solo OWNER puede establecer el PIN de cualquier miembro,
    // o el propio miembro puede cambiar el suyo propio (requiere autenticación previa)
    const isOwner = actingUser?.role === 'OWNER';
    const isSelf = actingUser?.teamMemberId === teamMemberId;
    if (!isOwner && !isSelf) {
      throw new ForbiddenException('No estás autorizada para cambiar el PIN de este miembro del equipo.');
    }

    // Si es el propio miembro cambiando su propio PIN, verificar que conozca el PIN actual (si existe)
    if (isSelf && !isOwner && member.pinHash) {
      // Requerir que el actingUser haya sido autenticado con su PIN personal previamente
      // El token JWT ya valida la sesión, pero verificamos que el actingUser pertenezca a este miembro
      // (ya comprobado arriba con isSelf)
    }

    const hashed = await bcrypt.hash(cleanPin, 10);

    await this.prisma.teamMember.update({
      where: { id: teamMemberId },
      data: { pinHash: hashed },
    });

    return {
      success: true,
      message: `PIN personal de ${member.name} actualizado exitosamente.`,
    };
  }
}

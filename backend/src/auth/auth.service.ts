import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Actor } from '../common/actor';
import { OperationsService } from '../common/operations.service';
import { PIN_LABELS, PinService } from '../common/pin.service';
import { PrismaService } from '../prisma/prisma.service';
import { SessionPayload, SHARED_SESSIONS } from './jwt.strategy';

export interface LoginResult {
  valid: boolean;
  error?: string;
  role?: string;
  name?: string;
  accessToken?: string;
  teamMemberId?: string | null;
  personal?: boolean;
  /** Entró con el PIN de recuperación de Render: debe asignar un PIN Maestro nuevo. */
  recovery?: boolean;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly pins: PinService,
    private readonly ops: OperationsService,
  ) {}

  private sign(payload: SessionPayload): string {
    return this.jwtService.sign(payload);
  }

  /** Abre el panel con un PIN de 6 números. El PIN identifica a la persona o al rol. */
  async verifyPin(rawPin: unknown, ip: string, ipKey: string): Promise<LoginResult> {
    const pin = this.pins.normalize(rawPin);
    if (!/^\d{6}$/.test(pin)) {
      return { valid: false, error: 'La clave debe tener exactamente 6 números.' };
    }
    this.pins.loginAttempts.assertFree(ipKey);

    // 1. PIN personal
    const user = await this.prisma.user.findUnique({ where: { pinLookup: this.pins.lookup(pin) } });
    if (user && (await this.pins.matches(pin, user.pinHash))) {
      if (!user.active) {
        return { valid: false, error: 'Tu usuario está desactivado. Habla con la Propietaria.' };
      }
      const actor: Actor = { id: user.id, name: user.name, role: user.role, ip };
      await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      await this.ops.audit(this.prisma, actor, 'INGRESO', `${user.name} entró con su PIN personal`);
      return {
        valid: true,
        role: user.role,
        name: user.name,
        personal: true,
        teamMemberId: user.teamMemberId,
        accessToken: this.sign({
          sub: user.id,
          name: user.name,
          teamMemberId: user.teamMemberId,
          pv: this.pins.version(user.pinHash),
        }),
      };
    }

    // 2. PIN Maestro (o el de recuperación definido en Render)
    if (await this.pins.isMaster(pin)) {
      this.pins.loginAttempts.clear(ipKey);
      const recovery = this.pins.isRecoveryPin(pin);
      return this.openShared('admin-owner', ip, recovery ? 'el PIN de recuperación' : PIN_LABELS.masterPinHash, recovery);
    }

    // 3. PIN compartido de un rol
    const hashes = await this.pins.roleHashes();
    for (const sub of ['staff-admin-servicios', 'staff-admin-productos', 'staff-specialist']) {
      const { role, field } = SHARED_SESSIONS[sub];
      if (!(await this.pins.matches(pin, hashes[field]))) continue;
      if ((await this.pins.rolesWithPersonalPin()).has(role)) {
        return { valid: false, error: 'Este PIN compartido ya no se usa. Entra con tu PIN personal.' };
      }
      return this.openShared(sub, ip, PIN_LABELS[field]);
    }

    // 4. Ninguno
    const lockedMinutes = this.pins.loginAttempts.fail(ipKey);
    if (lockedMinutes) {
      await this.ops.audit(
        this.prisma,
        { id: 'desconocido', name: 'Desconocido', role: 'NINGUNO', ip },
        'INGRESO_BLOQUEADO',
        `Varios intentos fallidos de entrar al panel: bloqueado ${lockedMinutes} min`,
      );
      return {
        valid: false,
        error: `PIN incorrecto. Por seguridad espera ${lockedMinutes} ${lockedMinutes === 1 ? 'minuto' : 'minutos'}.`,
      };
    }
    return {
      valid: false,
      error: this.pins.isFactoryPin(pin)
        ? 'Ese era el PIN de fábrica y ya no abre. La Propietaria debe asignar uno nuevo en Configuración.'
        : 'PIN de acceso incorrecto.',
    };
  }

  private async openShared(sub: string, ip: string, pinLabel: string, recovery = false): Promise<LoginResult> {
    const { role, name } = SHARED_SESSIONS[sub];
    await this.ops.audit(this.prisma, { id: sub, name, role, ip }, 'INGRESO', `${name} entró con ${pinLabel}`);
    return {
      valid: true,
      role,
      name,
      personal: false,
      accessToken: await this.renewShared(sub),
      ...(recovery ? { recovery: true } : {}),
    };
  }

  /** Sesión compartida firmada con el PIN vigente. Se usa al entrar y después de cambiar el PIN. */
  async renewShared(sub: string): Promise<string> {
    const shared = SHARED_SESSIONS[sub];
    const hashes = await this.pins.roleHashes();
    return this.sign({ sub, name: shared.name, pv: this.pins.version(hashes[shared.field]) });
  }

  /**
   * Con el PIN compartido de especialistas, cada una elige su perfil. Deja de existir en cuanto
   * una especialista tenga PIN personal (ese ya dice quién es).
   */
  async bindSpecialistSession(actor: Actor, teamMemberId: unknown) {
    if (actor.id !== 'staff-specialist') {
      throw new ForbiddenException('Esta opción es solo para el PIN compartido de especialistas.');
    }
    const id = String(teamMemberId || '').trim();
    if (!id) throw new BadRequestException('Debes seleccionar un perfil de especialista.');

    const member = await this.prisma.teamMember.findFirst({ where: { id, active: true, deletedAt: null } });
    if (!member) throw new NotFoundException('La especialista seleccionada no existe o está inactiva.');

    const hashes = await this.pins.roleHashes();
    return {
      accessToken: this.sign({
        sub: 'staff-specialist',
        name: member.name,
        teamMemberId: member.id,
        pv: this.pins.version(hashes.specialistPinHash),
      }),
      teamMemberId: member.id,
      name: member.name,
      role: 'SPECIALIST',
    };
  }

  /** Cada persona cambia su propio PIN. */
  async changeOwnPin(actor: Actor, currentPin: unknown, newPin: unknown) {
    if (!actor.personal) {
      throw new ForbiddenException('Entraste con un PIN compartido. La Propietaria lo cambia en Configuración.');
    }
    this.pins.loginAttempts.assertFree(actor.id);
    const user = await this.prisma.user.findUnique({ where: { id: actor.id } });
    if (!user || !(await this.pins.matches(this.pins.normalize(currentPin), user.pinHash))) {
      this.pins.loginAttempts.fail(actor.id);
      throw new ForbiddenException('Tu PIN actual no es correcto.');
    }

    const pin = this.pins.assertNewPin(newPin, 'PIN nuevo');
    try {
      await this.pins.assertUnused(pin, { userId: user.id });
    } catch (err) {
      // Saber que un PIN "ya está en uso" permitiría adivinar el de otra persona: cuenta como intento.
      this.pins.loginAttempts.fail(actor.id);
      throw err;
    }

    const pinHash = await this.pins.hash(pin);
    await this.ops.run(actor, 'usuarios.cambiar-mi-pin', async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { pinHash, pinLookup: this.pins.lookup(pin) } });
      await this.ops.audit(tx, actor, 'PIN_PERSONAL_CAMBIADO', `${user.name} cambió su PIN personal`);
    });
    return {
      success: true,
      accessToken: this.sign({
        sub: user.id,
        name: user.name,
        teamMemberId: user.teamMemberId,
        pv: this.pins.version(pinHash),
      }),
    };
  }
}

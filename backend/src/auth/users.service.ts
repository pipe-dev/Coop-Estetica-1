import { BadRequestException, ConflictException, Injectable, NotFoundException , ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { Actor } from '../common/actor';
import { OperationsService, Tx } from '../common/operations.service';
import { PinService } from '../common/pin.service';
import { sanitizeString } from '../common/utils/sanitizer';
import { PrismaService } from '../prisma/prisma.service';

const ROLE_NAMES: Partial<Record<Role, string>> = {
  OWNER: 'Propietaria',
  ADMIN_SERVICIOS: 'Administración de servicios',
  ADMIN_PRODUCTOS: 'Administración de productos',
  SPECIALIST: 'Especialista',
};

interface UserInput {
  name?: string;
  role?: string;
  active?: boolean;
  teamMemberId?: string | null;
  pin?: string;
}

/** Personas con PIN propio. Solo las administra la Propietaria. */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pins: PinService,
    private readonly ops: OperationsService,
  ) {}

  async list() {
    const users = await this.prisma.user.findMany({
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
      include: { teamMember: { select: { id: true, name: true } } },
    });
    return users.map((user) => ({
      id: user.id,
      name: user.name,
      role: user.role,
      roleName: ROLE_NAMES[user.role] || user.role,
      active: user.active,
      hasPin: Boolean(user.pinHash),
      teamMemberId: user.teamMemberId,
      teamMemberName: user.teamMember?.name || null,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
    }));
  }

  private parseRole(value: unknown): Role {
    const role = String(value || '') as Role;
    if (!ROLE_NAMES[role]) throw new BadRequestException('Elige un rol válido para esta persona.');
    return role;
  }

  private parseName(value: unknown): string {
    const name = sanitizeString(value, 100);
    if (name.length < 2) throw new BadRequestException('Escribe el nombre de la persona.');
    return name;
  }

  /** Una especialista siempre va enlazada a su ficha del equipo: de ahí salen su agenda y sus comisiones. */
  private async resolveTeamMember(tx: Tx, role: Role, teamMemberId: unknown, userId?: string): Promise<string | null> {
    const id = String(teamMemberId || '').trim();
    if (!id) {
      if (role === 'SPECIALIST') {
        throw new BadRequestException('Elige a qué especialista del equipo corresponde este PIN.');
      }
      return null;
    }
    const member = await tx.teamMember.findFirst({ where: { id, deletedAt: null }, include: { user: true } });
    if (!member) throw new NotFoundException('La especialista seleccionada no existe.');
    if (member.user && member.user.id !== userId) {
      throw new ConflictException(`${member.name} ya tiene un usuario (${member.user.name}).`);
    }
    return member.id;
  }

  /** La administración de servicios maneja los PIN del personal, pero no toca a la Propietaria. */
  private assertCanManage(actor: Actor, targetRole: Role) {
    if (actor.role !== 'OWNER' && targetRole === 'OWNER') {
      throw new ForbiddenException('Solo la Propietaria puede crear o cambiar usuarios de Propietaria.');
    }
  }

  async create(data: UserInput, actor: Actor) {
    const name = this.parseName(data.name);
    const role = this.parseRole(data.role);
    this.assertCanManage(actor, role);
    const pin = this.pins.assertNewPin(data.pin, 'PIN personal');
    await this.pins.assertUnused(pin);
    const pinHash = await this.pins.hash(pin);

    const id = await this.ops.run(actor, 'usuarios.crear', async (tx) => {
      const teamMemberId = await this.resolveTeamMember(tx, role, data.teamMemberId);
      const user = await tx.user.create({
        data: { name, role, teamMemberId, pinHash, pinLookup: this.pins.lookup(pin) },
      });
      await this.ops.audit(tx, actor, 'USUARIO_CREADO', `Creó el usuario de ${name} (${ROLE_NAMES[role]})`, {
        usuarioId: user.id,
        rol: role,
      });
      return user.id;
    });
    return this.find(id);
  }

  async update(id: string, data: UserInput, actor: Actor) {
    const current = await this.prisma.user.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Ese usuario no existe.');
    this.assertCanManage(actor, current.role);
    if (data.role !== undefined) this.assertCanManage(actor, this.parseRole(data.role));
    if (actor.id === id && actor.role !== 'OWNER' && data.active === false) throw new ForbiddenException('No puedes desactivarte a ti misma.');

    let newPin: { pinHash: string; pinLookup: string } | null = null;
    if (this.pins.normalize(data.pin)) {
      const pin = this.pins.assertNewPin(data.pin, 'PIN personal');
      await this.pins.assertUnused(pin, { userId: id });
      newPin = { pinHash: await this.pins.hash(pin), pinLookup: this.pins.lookup(pin) };
    }

    await this.ops.run(actor, `usuarios.editar:${id}`, async (tx) => {
      const before = await tx.user.findUniqueOrThrow({ where: { id } });
      const role = data.role !== undefined ? this.parseRole(data.role) : before.role;
      const name = data.name !== undefined ? this.parseName(data.name) : before.name;
      const active = data.active !== undefined ? Boolean(data.active) : before.active;
      const teamMemberId =
        data.teamMemberId !== undefined || data.role !== undefined
          ? await this.resolveTeamMember(tx, role, data.teamMemberId ?? before.teamMemberId, id)
          : before.teamMemberId;

      await tx.user.update({ where: { id }, data: { name, role, active, teamMemberId, ...(newPin || {}) } });

      const changes: string[] = [];
      if (name !== before.name) changes.push(`nombre: ${before.name} → ${name}`);
      if (role !== before.role) changes.push(`rol: ${ROLE_NAMES[before.role] || before.role} → ${ROLE_NAMES[role]}`);
      if (active !== before.active) changes.push(active ? 'lo activó' : 'lo desactivó');
      if (teamMemberId !== before.teamMemberId) changes.push('cambió la especialista enlazada');
      if (newPin) changes.push('le asignó un PIN nuevo');
      if (changes.length > 0) {
        await this.ops.audit(tx, actor, 'USUARIO_EDITADO', `Cambió el usuario de ${before.name}: ${changes.join(', ')}`, {
          usuarioId: id,
        });
      }
    });
    return this.find(id);
  }

  private async find(id: string) {
    return (await this.list()).find((user) => user.id === id);
  }
}

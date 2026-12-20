import { SetMetadata } from '@nestjs/common';

export type AppRole = 'OWNER' | 'ADMIN' | 'ADMIN_SERVICIOS' | 'ADMIN_PRODUCTOS' | 'SPECIALIST' | 'TELEMETRY';
export const ROLES_KEY = 'roles';
export const Roles = (...roles: AppRole[]) => SetMetadata(ROLES_KEY, roles);

/**
 * Quién hace una operación. Lo arma JwtStrategy con la sesión firmada y los datos de la petición:
 * los servicios nunca toman el nombre ni el rol de lo que envía la pantalla.
 */
export interface Actor {
  id: string;
  name: string;
  role: string;
  teamMemberId?: string | null;
  /** true si entró con su PIN personal (no con el PIN compartido de un rol). */
  personal?: boolean;
  ip?: string | null;
  idempotencyKey?: string | null;
}

/** Roles que manejan agenda y dinero. */
export const FINANCIAL_ROLES = ['OWNER', 'ADMIN', 'ADMIN_SERVICIOS'];

/** Quien reserva desde la página pública, sin sesión. */
export function webActor(ip?: string | null, idempotencyKey?: string | null): Actor {
  return { id: 'web', name: 'Reserva en la página web', role: 'PUBLICO', ip, idempotencyKey };
}

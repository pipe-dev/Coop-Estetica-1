import { Injectable, ExecutionContext, HttpException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const authHeader = req.headers['authorization'];

    // Requiere estrictamente un Token Bearer JWT válido
    if (!authHeader || !authHeader.startsWith('Bearer ') || authHeader.length < 20) {
      throw new UnauthorizedException('Acceso denegado: Token de autenticación requerido.');
    }

    try {
      const result = (await super.canActivate(context)) as boolean;
      if (result && req.user) return true;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      // Falla de la base de datos: no es culpa de la sesión, no hay que expulsar a nadie.
      throw new ServiceUnavailableException('No se pudo validar tu sesión. Intenta de nuevo en unos segundos.');
    }

    throw new UnauthorizedException('Acceso denegado: Credenciales no autorizadas.');
  }

  handleRequest(err: any, user: any) {
    if (err) throw err;
    if (!user) throw new UnauthorizedException('Acceso denegado: Token inválido o sesión expirada.');
    return user;
  }
}

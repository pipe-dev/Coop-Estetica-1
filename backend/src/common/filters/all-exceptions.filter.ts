import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

/** Mensaje de los disparadores que protegen la contabilidad (ver migración contabilidad_inalterable). */
const PROTECTED_RECORD = /REGISTRO_PROTEGIDO: ([^"\\\n]+)/;

/**
 * Filtro Global de Excepciones (Security & Hardening)
 * Mapea errores conocidos de Prisma a códigos HTTP correctos sin exponer SQL/stack traces.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: any = 'Ha ocurrido un error interno en el servidor.';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      message = exception.getResponse();
    } else if (exception && typeof exception === 'object') {
      const errObj = exception as Record<string, any>;
      const protectedRecord = PROTECTED_RECORD.exec(String(errObj.message || ''));
      if (protectedRecord) {
        status = HttpStatus.CONFLICT;
        message = protectedRecord[1].trim();
      } else if (errObj.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        message = 'Ya existe un registro con ese dato único.';
      } else if (errObj.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        message = 'El registro solicitado no existe o ya fue eliminado.';
      } else if (errObj.code === 'P2003') {
        status = HttpStatus.BAD_REQUEST;
        message = 'Referencia inválida a un registro relacionado.';
      } else if (errObj.code === 'P2028') {
        status = HttpStatus.SERVICE_UNAVAILABLE;
        message = 'La base de datos está tardando en responder. No se guardó nada: intenta de nuevo.';
      } else if (errObj.name === 'PrismaClientValidationError') {
        status = HttpStatus.BAD_REQUEST;
        message = 'Datos inválidos o incompletos para procesar la solicitud.';
      } else if (errObj.name === 'PrismaClientInitializationError') {
        status = HttpStatus.SERVICE_UNAVAILABLE;
        message = 'No hay conexión con la base de datos. Intenta de nuevo en unos segundos.';
      }
    }

    if (status >= 500) {
      this.logger.error(
        `[${request.method}] ${request.path} - Error ${status}:`,
        exception instanceof Error ? exception.stack : exception,
      );
    }

    const detail = typeof message === 'object' && message !== null ? (message as Record<string, any>) : null;
    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      message: detail && 'message' in detail ? detail.message : message,
      // Código para que la pantalla sepa qué pedir (ej. PIN_MAESTRO_REQUERIDO)
      ...(detail?.code ? { code: detail.code } : {}),
    });
  }
}

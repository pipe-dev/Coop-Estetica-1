import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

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
      if (errObj.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        message = 'Ya existe un registro con ese dato único.';
      } else if (errObj.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        message = 'El registro solicitado no existe o ya fue eliminado.';
      } else if (errObj.code === 'P2003') {
        status = HttpStatus.BAD_REQUEST;
        message = 'Referencia inválida a un registro relacionado.';
      } else if (errObj.name === 'PrismaClientValidationError') {
        status = HttpStatus.BAD_REQUEST;
        message = 'Datos inválidos o incompletos para procesar la solicitud.';
      }
    }

    if (status >= 500) {
      this.logger.error(
        `[${request.method}] ${request.url} - Error 500:`,
        exception instanceof Error ? exception.stack : exception,
      );
    }

    response.status(status).json({
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      message:
        typeof message === 'object' && message !== null && 'message' in message
          ? (message as Record<string, any>).message
          : message,
    });
  }
}

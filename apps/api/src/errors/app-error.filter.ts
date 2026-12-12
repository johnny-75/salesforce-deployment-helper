import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { AppError, type ErrorBody } from './app-error.js';

interface Reply {
  status(code: number): Reply;
  send(body: unknown): void;
}

const HTTP_DEFAULTS: Record<number, { code: string; cause: string; fix: string }> = {
  400: {
    code: 'bad_request',
    cause: 'The request was not valid.',
    fix: 'Check the request and try again.',
  },
  404: {
    code: 'not_found',
    cause: 'This endpoint does not exist.',
    fix: 'Check the URL and HTTP method.',
  },
  405: {
    code: 'method_not_allowed',
    cause: 'This method is not allowed here.',
    fix: 'Check the HTTP method.',
  },
  413: {
    code: 'payload_too_large',
    cause: 'The request body is too large.',
    fix: 'Send a smaller request.',
  },
  415: {
    code: 'unsupported_media_type',
    cause: 'The request body type is not supported.',
    fix: 'Send JSON with Content-Type: application/json.',
  },
};

/** Turns every error into the standard `{ error: { code, cause, fix, requestId } }` body. */
@Catch()
export class AppErrorFilter implements ExceptionFilter {
  readonly #logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const reply = http.getResponse<Reply>();
    const requestId = String(http.getRequest<{ id?: string }>().id ?? '');

    let status: number;
    let error: Omit<ErrorBody['error'], 'requestId'>;
    if (exception instanceof AppError) {
      status = exception.status;
      error = { code: exception.code, cause: exception.cause, fix: exception.fix };
    } else if (exception instanceof HttpException && exception.getStatus() < 500) {
      status = exception.getStatus();
      error = HTTP_DEFAULTS[status] ?? {
        code: 'request_failed',
        cause: 'The request could not be processed.',
        fix: 'Check the request and try again.',
      };
    } else {
      status = 500;
      error = {
        code: 'internal_error',
        cause: 'Something went wrong on our side.',
        fix: `Try again. If it keeps happening, contact support and quote request ID ${requestId}.`,
      };
      this.#logger.error(
        `Unhandled error (request ${requestId})`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }
    const body: ErrorBody = { error: { ...error, requestId } };
    reply.status(status).send(body);
  }
}

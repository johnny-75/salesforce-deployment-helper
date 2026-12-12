/**
 * An error a user will see. Every one carries a cause and a next step (a project-wide rule),
 * serialised as `{ error: { code, cause, fix, requestId } }` by {@link AppErrorFilter}.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    override readonly cause: string,
    readonly fix: string,
  ) {
    super(cause);
    this.name = 'AppError';
  }

  static badRequest(cause: string, fix: string): AppError {
    return new AppError(400, 'bad_request', cause, fix);
  }

  static unauthenticated(
    cause = 'You are not signed in.',
    fix = 'Sign in and try again.',
  ): AppError {
    return new AppError(401, 'unauthenticated', cause, fix);
  }

  static forbidden(cause: string, fix: string): AppError {
    return new AppError(403, 'forbidden', cause, fix);
  }

  static notFound(what: string): AppError {
    return new AppError(
      404,
      'not_found',
      `${what} was not found.`,
      'Check the link or ID. It may have been removed, or it belongs to another workspace.',
    );
  }

  static conflict(cause: string, fix: string): AppError {
    return new AppError(409, 'conflict', cause, fix);
  }
}

export interface ErrorBody {
  error: { code: string; cause: string; fix: string; requestId: string };
}

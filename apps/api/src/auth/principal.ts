import type { Role } from '@sfdh/types';

/** The signed-in user a request acts as. Every tenant query is scoped to `tenantId`. */
export interface Principal {
  userId: string;
  tenantId: string;
  email: string;
  role: Role;
  /** The browser session behind the request; null for development header sign-in. */
  sessionId: string | null;
}

/** The parts of the HTTP request the auth layer reads and writes. */
export interface AuthRequest {
  id?: string;
  ip?: string;
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  principal?: Principal;
  /** Set when the session has passed the password step but not the TOTP step yet. */
  mfaPending?: boolean;
}

/** The parts of the HTTP reply controllers write to (headers, redirects). */
export interface AuthReply {
  header(name: string, value: string | string[]): AuthReply;
  status(code: number): AuthReply;
  send(body?: unknown): unknown;
}

export function requestContext(request: AuthRequest): {
  ip: string | undefined;
  userAgent: string | undefined;
} {
  const ua = request.headers['user-agent'];
  return { ip: request.ip, userAgent: typeof ua === 'string' ? ua : undefined };
}

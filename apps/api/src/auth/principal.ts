import type { Role } from '@sfdh/types';

/** The signed-in user a request acts as. Every tenant query is scoped to `tenantId`. */
export interface Principal {
  userId: string;
  tenantId: string;
  email: string;
  role: Role;
}

/** The parts of the HTTP request the auth layer reads and writes. */
export interface AuthRequest {
  id?: string;
  headers: Record<string, string | string[] | undefined>;
  principal?: Principal;
}

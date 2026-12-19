/** Codes a caller can branch on. Every error carries a cause and a next step for the user. */
export type VaultErrorCode =
  | 'secret_not_found'
  | 'secret_unreadable'
  | 'object_unreadable'
  | 'tenant_key_destroyed'
  | 'key_provider_mismatch';

const MESSAGES: Record<VaultErrorCode, { cause: string; fix: string }> = {
  secret_not_found: {
    cause: 'The stored credential for this connection no longer exists.',
    fix: 'Reconnect the org or repository to store a new credential.',
  },
  secret_unreadable: {
    cause: 'The stored credential could not be decrypted.',
    fix: 'Reconnect the org or repository. If it keeps happening, contact support.',
  },
  object_unreadable: {
    cause: 'A stored file (such as production metadata the app retrieved) could not be decrypted.',
    fix: 'Run the step that made it again, for example Retrieve from production. If it keeps happening, contact support.',
  },
  tenant_key_destroyed: {
    cause:
      'This workspace’s encryption key was destroyed, so its stored credentials are unreadable.',
    fix: 'Contact support to set up a new key, then reconnect each org and repository.',
  },
  key_provider_mismatch: {
    cause:
      'The workspace’s key is held by a different key provider than this server is set up for.',
    fix: 'Set TOKEN_VAULT_PROVIDER to the provider that holds the workspace keys.',
  },
};

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  override readonly cause: string;
  readonly fix: string;

  constructor(code: VaultErrorCode) {
    const { cause, fix } = MESSAGES[code];
    super(`${cause} ${fix}`);
    this.name = 'VaultError';
    this.code = code;
    this.cause = cause;
    this.fix = fix;
  }
}

import { randomBytes } from 'node:crypto';
import { open, pack, seal, unpack } from '../aead.js';
import type { DataKey, KeyProvider } from './types.js';

const PREFIX = 'local1';

/**
 * Per-tenant keys without a cloud KMS, for local development and the single-server staging stack.
 *
 * Each tenant gets its own random 256-bit key. It is stored only in `tenant_keys.key_ref`,
 * encrypted by the deployment's master key (TOKEN_VAULT_MASTER_KEY), so clearing that column
 * destroys it. The master key alone decrypts nothing: it only unlocks tenant keys.
 */
export class LocalKeyProvider implements KeyProvider {
  readonly name = 'local' as const;
  readonly #master: Buffer;

  constructor(masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('The vault master key must be 32 bytes');
    this.#master = Buffer.from(masterKey);
  }

  async createTenantKey(tenantId: string): Promise<string> {
    const tenantKey = randomBytes(32);
    try {
      return pack(PREFIX, seal(this.#master, tenantKey, `sfdh-tenant-key:${tenantId}`));
    } finally {
      tenantKey.fill(0);
    }
  }

  async generateDataKey(keyRef: string, tenantId: string): Promise<DataKey> {
    const plaintext = randomBytes(32);
    const tenantKey = this.#tenantKey(keyRef, tenantId);
    try {
      return {
        plaintext,
        wrapped: pack(PREFIX, seal(tenantKey, plaintext, `sfdh-data-key:${tenantId}`)),
      };
    } finally {
      tenantKey.fill(0);
    }
  }

  async unwrapDataKey(keyRef: string, tenantId: string, wrapped: string): Promise<Buffer> {
    const tenantKey = this.#tenantKey(keyRef, tenantId);
    try {
      const [iv, tag, ciphertext] = unpack(PREFIX, wrapped, 3) as [Buffer, Buffer, Buffer];
      return open(tenantKey, iv, tag, ciphertext, `sfdh-data-key:${tenantId}`);
    } finally {
      tenantKey.fill(0);
    }
  }

  async destroyTenantKey(): Promise<void> {
    // The wrapped tenant key exists only in tenant_keys.key_ref, which the vault clears.
  }

  #tenantKey(keyRef: string, tenantId: string): Buffer {
    const [iv, tag, ciphertext] = unpack(PREFIX, keyRef, 3) as [Buffer, Buffer, Buffer];
    return open(this.#master, iv, tag, ciphertext, `sfdh-tenant-key:${tenantId}`);
  }
}

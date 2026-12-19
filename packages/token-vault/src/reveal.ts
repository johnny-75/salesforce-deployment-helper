import type { Database } from '@sfdh/db';
import {
  objectAad,
  openEnvelope,
  parseEnvelope,
  parseObjectEnvelope,
  secretAad,
} from './envelope.js';
import { VaultError } from './errors.js';
import type { KeyProvider } from './providers/types.js';
import { registerSecret } from './redact.js';
import { liveKeyRef } from './tenant-key.js';

export { VaultError, type VaultErrorCode } from './errors.js';

/**
 * Read side of the token vault. Only the worker and the API's auth module may import this entry
 * point (enforced by ESLint; in AWS, only their task roles may call kms:Decrypt).
 *
 * Nothing is cached: each call reads the ciphertext, unwraps its data key and decrypts it, and the
 * plaintext exists only while `fn` runs. Keep it inside `fn` (pass it to the client that needs it,
 * never store it on the job or return it); it is redacted from logs until `fn` settles.
 */
export class SecretReader {
  readonly #db: Database;
  readonly #provider: KeyProvider;

  constructor(db: Database, provider: KeyProvider) {
    this.#db = db;
    this.#provider = provider;
  }

  async withSecret<T>(
    tenantId: string,
    secretId: string,
    fn: (plaintext: string) => Promise<T>,
  ): Promise<T> {
    const stored = await this.#db.withTenant(tenantId, async (tx) => {
      const secret = await tx.vaultSecret.findUnique({ where: { id: secretId } });
      if (!secret) throw new VaultError('secret_not_found');
      const keyRef = await liveKeyRef(tx, tenantId, this.#provider);
      if (!keyRef) throw new VaultError('secret_unreadable');
      return { keyRef, purpose: secret.purpose, ciphertext: secret.ciphertext };
    });

    let plaintext: string;
    let dataKey: Buffer | undefined;
    try {
      const parsed = parseEnvelope(stored.ciphertext);
      dataKey = await this.#provider.unwrapDataKey(stored.keyRef, tenantId, parsed.wrappedDataKey);
      const bytes = openEnvelope(dataKey, parsed, secretAad(tenantId, secretId, stored.purpose));
      plaintext = bytes.toString('utf8');
      bytes.fill(0);
    } catch {
      // The provider's or decipher's message is not shown: it can name key ARNs.
      throw new VaultError('secret_unreadable');
    } finally {
      dataKey?.fill(0);
    }

    const unregister = registerSecret(plaintext);
    try {
      return await fn(plaintext);
    } finally {
      unregister();
    }
  }

  /**
   * Decrypts a file sealed with `TokenVault.sealObject` under `objectKey`. The caller owns the
   * returned bytes; nothing is cached.
   */
  async openObject(tenantId: string, objectKey: string, envelope: Buffer): Promise<Buffer> {
    const keyRef = await this.#db.withTenant(tenantId, (tx) =>
      liveKeyRef(tx, tenantId, this.#provider),
    );
    if (!keyRef) throw new VaultError('object_unreadable');
    let dataKey: Buffer | undefined;
    try {
      const parsed = parseObjectEnvelope(envelope);
      dataKey = await this.#provider.unwrapDataKey(keyRef, tenantId, parsed.wrappedDataKey);
      return openEnvelope(dataKey, parsed, objectAad(tenantId, objectKey));
    } catch {
      throw new VaultError('object_unreadable');
    } finally {
      dataKey?.fill(0);
    }
  }
}

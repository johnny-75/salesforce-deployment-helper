import {
  type AuditActor,
  type AuditRequest,
  recordAuditEvent,
  type TenantTx,
  uuidv7,
} from '@sfdh/db';
import { objectAad, sealObjectBytes, secretAad, sealSecret } from './envelope.js';
import { VaultError } from './errors.js';
import type { KeyProvider } from './providers/types.js';
import { ensureKeyRef, liveKeyRef } from './tenant-key.js';

export interface StoreSecretInput {
  /** What the secret is, e.g. `salesforce.refresh_token`. Bound into the ciphertext. */
  purpose: string;
  plaintext: string;
}

const PURPOSE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;

/**
 * Write side of the token vault: encrypts and stores secrets, rotates and deletes them. It never
 * decrypts (see `@sfdh/token-vault/reveal`), so the API can store a token it receives without
 * being able to read stored ones back. All methods run in the caller's tenant transaction, so a
 * secret is stored together with the connection row that points at it.
 */
export class TokenVault {
  readonly #provider: KeyProvider;

  constructor(provider: KeyProvider) {
    this.#provider = provider;
  }

  get providerName(): KeyProvider['name'] {
    return this.#provider.name;
  }

  /** Encrypts and stores `plaintext`; returns the secret ID to keep on the owning row. */
  async store(tx: TenantTx, tenantId: string, input: StoreSecretInput): Promise<string> {
    if (!PURPOSE.test(input.purpose)) throw new Error(`Invalid secret purpose "${input.purpose}"`);
    const id = uuidv7();
    const ciphertext = await this.#seal(tx, tenantId, id, input.purpose, input.plaintext);
    await tx.vaultSecret.create({
      data: { id, tenantId, purpose: input.purpose, ciphertext },
    });
    return id;
  }

  /** Replaces a secret's value (e.g. a rotated refresh token), with a new data key. */
  async replace(
    tx: TenantTx,
    tenantId: string,
    secretId: string,
    plaintext: string,
  ): Promise<void> {
    const secret = await tx.vaultSecret.findUnique({ where: { id: secretId } });
    if (!secret) throw new VaultError('secret_not_found');
    const ciphertext = await this.#seal(tx, tenantId, secretId, secret.purpose, plaintext);
    await tx.vaultSecret.update({ where: { id: secretId }, data: { ciphertext } });
  }

  /**
   * Encrypts a file to store outside the database (production metadata in S3) with a fresh data
   * key under the tenant's key. `objectKey` is where it will be stored; it is bound into the
   * ciphertext. Read it back with `SecretReader.openObject` (worker only).
   */
  async sealObject(
    tx: TenantTx,
    tenantId: string,
    objectKey: string,
    plaintext: Buffer,
  ): Promise<Buffer> {
    const keyRef = await ensureKeyRef(tx, tenantId, this.#provider);
    const dataKey = await this.#provider.generateDataKey(keyRef, tenantId);
    try {
      return sealObjectBytes(
        dataKey.plaintext,
        dataKey.wrapped,
        plaintext,
        objectAad(tenantId, objectKey),
      );
    } finally {
      dataKey.plaintext.fill(0);
    }
  }

  /** Deletes a secret. Returns false if it did not exist. */
  async delete(tx: TenantTx, tenantId: string, secretId: string): Promise<boolean> {
    const { count } = await tx.vaultSecret.deleteMany({ where: { id: secretId, tenantId } });
    return count > 0;
  }

  /**
   * Crypto-shreds the tenant: makes its key unusable at the provider and clears the reference, so
   * every stored secret of the tenant becomes unreadable for good. Writes an audit event. Returns
   * false if the tenant has no live key.
   */
  async destroyTenantKey(
    tx: TenantTx,
    tenantId: string,
    actor: AuditActor,
    request?: AuditRequest,
  ): Promise<boolean> {
    const keyRef = await liveKeyRef(tx, tenantId, this.#provider).catch((err: unknown) => {
      if (err instanceof VaultError && err.code === 'tenant_key_destroyed') return null;
      throw err;
    });
    if (!keyRef) return false;
    const secrets = await tx.vaultSecret.count({ where: { tenantId } });
    await tx.tenantKey.update({
      where: { tenantId },
      data: { keyRef: null, destroyedAt: new Date() },
    });
    await recordAuditEvent(tx, {
      tenantId,
      action: 'vault.tenant_key.destroyed',
      actor,
      target: { type: 'tenant_key', id: tenantId },
      metadata: { provider: this.#provider.name, unreadableItems: secrets },
      request,
    });
    // Last, so a provider failure rolls the whole change back.
    await this.#provider.destroyTenantKey(keyRef, tenantId);
    return true;
  }

  async #seal(
    tx: TenantTx,
    tenantId: string,
    secretId: string,
    purpose: string,
    plaintext: string,
  ): Promise<string> {
    const keyRef = await ensureKeyRef(tx, tenantId, this.#provider);
    const dataKey = await this.#provider.generateDataKey(keyRef, tenantId);
    try {
      return sealSecret(
        dataKey.plaintext,
        dataKey.wrapped,
        plaintext,
        secretAad(tenantId, secretId, purpose),
      );
    } finally {
      dataKey.plaintext.fill(0);
    }
  }
}

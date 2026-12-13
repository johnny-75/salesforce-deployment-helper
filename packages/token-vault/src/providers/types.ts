/** A fresh data key: the plaintext to encrypt with (zero it after use) and its wrapped form to store. */
export interface DataKey {
  plaintext: Buffer;
  /** The data key encrypted under the tenant key. Safe to store next to the ciphertext. */
  wrapped: string;
}

/**
 * Holds one key-encryption key per tenant and wraps/unwraps data keys with it. The vault never
 * sees a tenant key, only `keyRef` (stored in `tenant_keys.key_ref`) and data keys.
 *
 * Every call binds the tenant ID (AES-GCM associated data, or the KMS encryption context), so a
 * wrapped data key copied to another tenant fails to unwrap.
 */
export interface KeyProvider {
  readonly name: 'local' | 'aws_kms';
  /** Creates the tenant's key and returns the reference to store. */
  createTenantKey(tenantId: string): Promise<string>;
  generateDataKey(keyRef: string, tenantId: string): Promise<DataKey>;
  unwrapDataKey(keyRef: string, tenantId: string, wrapped: string): Promise<Buffer>;
  /**
   * Makes the tenant key unusable at the provider. The vault also clears `key_ref`; for the local
   * provider that is the only copy, so there is nothing more to do here.
   */
  destroyTenantKey(keyRef: string, tenantId: string): Promise<void>;
}

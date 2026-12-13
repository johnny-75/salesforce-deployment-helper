import {
  CreateAliasCommand,
  CreateKeyCommand,
  DecryptCommand,
  DisableKeyCommand,
  GenerateDataKeyCommand,
  type KMSClient,
  ScheduleKeyDeletionCommand,
} from '@aws-sdk/client-kms';
import type { DataKey, KeyProvider } from './types.js';

/** The subset of KMSClient the provider uses, so tests can pass a fake. */
export type KmsSender = Pick<KMSClient, 'send'>;

export interface AwsKmsKeyProviderOptions {
  /** Prefix for each tenant key's alias; the tenant ID is appended. Default `alias/sfdh/tenant/`. */
  aliasPrefix?: string;
  /** Days before AWS deletes a destroyed tenant key (7–30). The key is disabled at once. Default 7. */
  deletionWindowDays?: number;
}

/**
 * One AWS KMS customer-managed key per tenant. Data keys come from GenerateDataKey with the
 * tenant ID as encryption context, which KMS checks again on Decrypt (and logs in CloudTrail).
 *
 * IAM: the API task role needs kms:GenerateDataKey (and kms:CreateKey, kms:CreateAlias, kms:TagResource
 * for the first secret of a tenant); only the worker and auth task roles get kms:Decrypt.
 */
export class AwsKmsKeyProvider implements KeyProvider {
  readonly name = 'aws_kms' as const;
  readonly #kms: KmsSender;
  readonly #aliasPrefix: string;
  readonly #deletionWindowDays: number;

  constructor(kms: KmsSender, options: AwsKmsKeyProviderOptions = {}) {
    this.#kms = kms;
    this.#aliasPrefix = options.aliasPrefix ?? 'alias/sfdh/tenant/';
    this.#deletionWindowDays = options.deletionWindowDays ?? 7;
    if (this.#deletionWindowDays < 7 || this.#deletionWindowDays > 30) {
      throw new Error('KMS key deletion window must be 7 to 30 days');
    }
  }

  async createTenantKey(tenantId: string): Promise<string> {
    const created = await this.#kms.send(
      new CreateKeyCommand({
        Description: `Salesforce Deployment Helper token vault, tenant ${tenantId}`,
        KeySpec: 'SYMMETRIC_DEFAULT',
        KeyUsage: 'ENCRYPT_DECRYPT',
        Tags: [{ TagKey: 'sfdh:tenant_id', TagValue: tenantId }],
      }),
    );
    const arn = created.KeyMetadata?.Arn;
    if (!arn) throw new Error('KMS CreateKey returned no key ARN');
    await this.#kms.send(
      new CreateAliasCommand({ AliasName: `${this.#aliasPrefix}${tenantId}`, TargetKeyId: arn }),
    );
    return arn;
  }

  async generateDataKey(keyRef: string, tenantId: string): Promise<DataKey> {
    const out = await this.#kms.send(
      new GenerateDataKeyCommand({
        KeyId: keyRef,
        KeySpec: 'AES_256',
        EncryptionContext: { tenant_id: tenantId },
      }),
    );
    if (!out.Plaintext || !out.CiphertextBlob) throw new Error('KMS returned no data key');
    const plaintext = Buffer.from(out.Plaintext);
    out.Plaintext.fill(0);
    return { plaintext, wrapped: Buffer.from(out.CiphertextBlob).toString('base64url') };
  }

  async unwrapDataKey(keyRef: string, tenantId: string, wrapped: string): Promise<Buffer> {
    const out = await this.#kms.send(
      new DecryptCommand({
        KeyId: keyRef,
        CiphertextBlob: Buffer.from(wrapped, 'base64url'),
        EncryptionContext: { tenant_id: tenantId },
      }),
    );
    if (!out.Plaintext) throw new Error('KMS returned no plaintext');
    const plaintext = Buffer.from(out.Plaintext);
    out.Plaintext.fill(0);
    return plaintext;
  }

  async destroyTenantKey(keyRef: string): Promise<void> {
    // Disable first: decryption stops now, not when the deletion window ends.
    await this.#kms.send(new DisableKeyCommand({ KeyId: keyRef }));
    await this.#kms.send(
      new ScheduleKeyDeletionCommand({
        KeyId: keyRef,
        PendingWindowInDays: this.#deletionWindowDays,
      }),
    );
  }
}

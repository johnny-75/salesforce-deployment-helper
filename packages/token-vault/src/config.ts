import { KMSClient } from '@aws-sdk/client-kms';
import { AwsKmsKeyProvider } from './providers/aws-kms.js';
import { LocalKeyProvider } from './providers/local.js';
import type { KeyProvider } from './providers/types.js';

/** Used only outside production when TOKEN_VAULT_MASTER_KEY is unset. Never protects real tokens. */
const DEV_MASTER_KEY = Buffer.from('sfdh-local-development-vault-key'.padEnd(32, '!').slice(0, 32));

/**
 * The key provider configured by the environment:
 *
 * - `TOKEN_VAULT_PROVIDER=local` (default): per-tenant keys wrapped by `TOKEN_VAULT_MASTER_KEY`
 *   (32 bytes, base64). Required in production; a fixed development key is used otherwise.
 * - `TOKEN_VAULT_PROVIDER=aws-kms`: a KMS key per tenant, in `AWS_REGION`, with the default AWS
 *   credential chain (the ECS task role). `TOKEN_VAULT_KMS_ALIAS_PREFIX` and
 *   `TOKEN_VAULT_KMS_DELETION_WINDOW_DAYS` are optional.
 */
export function keyProviderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (m) => console.warn(m),
): KeyProvider {
  const production = env.NODE_ENV === 'production';
  const kind = env.TOKEN_VAULT_PROVIDER || 'local';

  if (kind === 'aws-kms') {
    const region = env.AWS_REGION;
    if (!region) throw new Error('TOKEN_VAULT_PROVIDER=aws-kms needs AWS_REGION.');
    const days = env.TOKEN_VAULT_KMS_DELETION_WINDOW_DAYS;
    return new AwsKmsKeyProvider(new KMSClient({ region }), {
      ...(env.TOKEN_VAULT_KMS_ALIAS_PREFIX && { aliasPrefix: env.TOKEN_VAULT_KMS_ALIAS_PREFIX }),
      ...(days && { deletionWindowDays: Number(days) }),
    });
  }
  if (kind !== 'local') {
    throw new Error(`TOKEN_VAULT_PROVIDER must be "local" or "aws-kms", got "${kind}".`);
  }

  if (env.TOKEN_VAULT_MASTER_KEY) {
    const key = Buffer.from(env.TOKEN_VAULT_MASTER_KEY, 'base64');
    if (key.length !== 32) {
      throw new Error(
        'TOKEN_VAULT_MASTER_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32).',
      );
    }
    return new LocalKeyProvider(key);
  }
  if (production) {
    throw new Error(
      'TOKEN_VAULT_MASTER_KEY is not set. Generate one with: openssl rand -base64 32',
    );
  }
  if (env.NODE_ENV !== 'test') {
    warn('TOKEN_VAULT_MASTER_KEY is not set; using the local development key.');
  }
  return new LocalKeyProvider(DEV_MASTER_KEY);
}

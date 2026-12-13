/**
 * Token vault: Salesforce and Git tokens encrypted with a key unique to each tenant.
 *
 * - `@sfdh/token-vault`: store, rotate and delete secrets ({@link TokenVault}), key providers.
 * - `@sfdh/token-vault/reveal`: decrypt for the length of one job. Worker and auth module only.
 * - `@sfdh/token-vault/redact`: log redaction, for every process.
 */
export { keyProviderFromEnv } from './config.js';
export { VaultError, type VaultErrorCode } from './errors.js';
export {
  AwsKmsKeyProvider,
  type AwsKmsKeyProviderOptions,
  type KmsSender,
} from './providers/aws-kms.js';
export { LocalKeyProvider } from './providers/local.js';
export type { DataKey, KeyProvider } from './providers/types.js';
export { type StoreSecretInput, TokenVault } from './vault.js';

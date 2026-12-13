import type { TenantTx } from '@sfdh/db';
import { VaultError } from './errors.js';
import type { KeyProvider } from './providers/types.js';

/** The tenant's live key reference. Throws if the key was destroyed or another provider holds it. */
export async function liveKeyRef(
  tx: TenantTx,
  tenantId: string,
  provider: KeyProvider,
): Promise<string | null> {
  const key = await tx.tenantKey.findUnique({ where: { tenantId } });
  if (!key) return null;
  if (!key.keyRef) throw new VaultError('tenant_key_destroyed');
  if (key.provider !== provider.name) throw new VaultError('key_provider_mismatch');
  return key.keyRef;
}

/**
 * The tenant's key, created on first use. Two first uses can race: the loser's insert waits for
 * the winner's transaction, does nothing, and the loser's freshly made key is destroyed.
 */
export async function ensureKeyRef(
  tx: TenantTx,
  tenantId: string,
  provider: KeyProvider,
): Promise<string> {
  const existing = await liveKeyRef(tx, tenantId, provider);
  if (existing) return existing;
  const keyRef = await provider.createTenantKey(tenantId);
  const inserted = await tx.$executeRaw`
    INSERT INTO tenant_keys (tenant_id, provider, key_ref)
    VALUES (${tenantId}::uuid, ${provider.name}::key_provider, ${keyRef})
    ON CONFLICT (tenant_id) DO NOTHING`;
  if (inserted === 1) return keyRef;
  await provider.destroyTenantKey(keyRef, tenantId);
  const winner = await liveKeyRef(tx, tenantId, provider);
  if (!winner) throw new VaultError('tenant_key_destroyed');
  return winner;
}

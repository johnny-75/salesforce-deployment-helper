import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LocalKeyProvider } from './local.js';

describe('LocalKeyProvider', () => {
  const master = randomBytes(32);
  const provider = new LocalKeyProvider(master);
  const tenant = randomUUID();

  it('gives each tenant its own key, wrapped by the master key', async () => {
    const a = await provider.createTenantKey(tenant);
    const b = await provider.createTenantKey(tenant);
    expect(a).toMatch(/^local1\./);
    expect(a).not.toBe(b);
    expect(a).not.toContain(master.toString('base64url'));
  });

  it('wraps and unwraps a data key for the same tenant', async () => {
    const keyRef = await provider.createTenantKey(tenant);
    const dataKey = await provider.generateDataKey(keyRef, tenant);
    expect(dataKey.plaintext).toHaveLength(32);
    const unwrapped = await provider.unwrapDataKey(keyRef, tenant, dataKey.wrapped);
    expect(unwrapped.equals(dataKey.plaintext)).toBe(true);
  });

  it('refuses a key reference or data key moved to another tenant', async () => {
    const keyRef = await provider.createTenantKey(tenant);
    const { wrapped } = await provider.generateDataKey(keyRef, tenant);
    await expect(provider.unwrapDataKey(keyRef, randomUUID(), wrapped)).rejects.toThrow();
    const otherRef = await provider.createTenantKey(tenant);
    await expect(provider.unwrapDataKey(otherRef, tenant, wrapped)).rejects.toThrow();
  });

  it('cannot unwrap with a different master key', async () => {
    const keyRef = await provider.createTenantKey(tenant);
    const { wrapped } = await provider.generateDataKey(keyRef, tenant);
    const other = new LocalKeyProvider(randomBytes(32));
    await expect(other.unwrapDataKey(keyRef, tenant, wrapped)).rejects.toThrow();
  });

  it('rejects a master key that is not 32 bytes', () => {
    expect(() => new LocalKeyProvider(randomBytes(16))).toThrow(/32 bytes/);
  });
});

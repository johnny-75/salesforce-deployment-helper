import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AwsKmsKeyProvider, type KmsSender } from './aws-kms.js';

interface Sent {
  name: string;
  input: Record<string, unknown>;
}

/** Records every command and answers like KMS would. */
function fakeKms(): { kms: KmsSender; sent: Sent[]; dataKey: Buffer } {
  const sent: Sent[] = [];
  const dataKey = randomBytes(32);
  const send = async (command: { constructor: { name: string }; input: object }) => {
    const input = command.input as Record<string, unknown>;
    sent.push({ name: command.constructor.name, input });
    switch (command.constructor.name) {
      case 'CreateKeyCommand':
        return { KeyMetadata: { Arn: 'arn:aws:kms:eu-west-1:111122223333:key/abc' } };
      case 'GenerateDataKeyCommand':
        return { Plaintext: Uint8Array.from(dataKey), CiphertextBlob: Uint8Array.from([1, 2, 3]) };
      case 'DecryptCommand':
        return { Plaintext: Uint8Array.from(dataKey) };
      default:
        return {};
    }
  };
  return { kms: { send } as unknown as KmsSender, sent, dataKey };
}

const TENANT = '0193b6a0-0000-7000-8000-000000000001';

describe('AwsKmsKeyProvider', () => {
  it('creates a key per tenant, tagged and aliased with the tenant ID', async () => {
    const { kms, sent } = fakeKms();
    const keyRef = await new AwsKmsKeyProvider(kms).createTenantKey(TENANT);
    expect(keyRef).toBe('arn:aws:kms:eu-west-1:111122223333:key/abc');
    expect(sent[0]).toMatchObject({
      name: 'CreateKeyCommand',
      input: {
        KeySpec: 'SYMMETRIC_DEFAULT',
        KeyUsage: 'ENCRYPT_DECRYPT',
        Tags: [{ TagKey: 'sfdh:tenant_id', TagValue: TENANT }],
      },
    });
    expect(sent[1]).toMatchObject({
      name: 'CreateAliasCommand',
      input: { AliasName: `alias/sfdh/tenant/${TENANT}`, TargetKeyId: keyRef },
    });
  });

  it('binds the tenant as encryption context on GenerateDataKey and Decrypt', async () => {
    const { kms, sent, dataKey } = fakeKms();
    const provider = new AwsKmsKeyProvider(kms);
    const generated = await provider.generateDataKey('key-arn', TENANT);
    expect(generated.plaintext.equals(dataKey)).toBe(true);
    expect(generated.wrapped).toBe(Buffer.from([1, 2, 3]).toString('base64url'));
    const unwrapped = await provider.unwrapDataKey('key-arn', TENANT, generated.wrapped);
    expect(unwrapped.equals(dataKey)).toBe(true);
    for (const call of sent) {
      expect(call.input).toMatchObject({
        KeyId: 'key-arn',
        EncryptionContext: { tenant_id: TENANT },
      });
    }
    expect(sent[0]?.input).toMatchObject({ KeySpec: 'AES_256' });
    expect(Buffer.from(sent[1]?.input.CiphertextBlob as Uint8Array)).toEqual(
      Buffer.from([1, 2, 3]),
    );
  });

  it('disables the key at once, then schedules its deletion', async () => {
    const { kms, sent } = fakeKms();
    await new AwsKmsKeyProvider(kms, { deletionWindowDays: 10 }).destroyTenantKey('key-arn');
    expect(sent).toEqual([
      { name: 'DisableKeyCommand', input: { KeyId: 'key-arn' } },
      { name: 'ScheduleKeyDeletionCommand', input: { KeyId: 'key-arn', PendingWindowInDays: 10 } },
    ]);
  });

  it('rejects a deletion window AWS does not allow', () => {
    expect(() => new AwsKmsKeyProvider(fakeKms().kms, { deletionWindowDays: 3 })).toThrow(
      /7 to 30/,
    );
  });
});

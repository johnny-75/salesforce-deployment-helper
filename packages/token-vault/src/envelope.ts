import { open, pack, seal, unpack } from './aead.js';

/**
 * A stored secret: `vault1.<wrapped data key>.<iv>.<tag>.<ciphertext>`, each part base64url.
 * The data key is fresh per secret (and per rotation). The tenant, secret ID and purpose are bound
 * as associated data, so a ciphertext copied to another row, tenant or purpose fails to decrypt.
 */
const PREFIX = 'vault1';

export function secretAad(tenantId: string, secretId: string, purpose: string): string {
  return `sfdh-secret:v1:${tenantId}:${secretId}:${purpose}`;
}

export function sealSecret(
  dataKey: Buffer,
  wrappedDataKey: string,
  plaintext: string,
  aad: string,
): string {
  const body = Buffer.from(plaintext, 'utf8');
  try {
    return pack(PREFIX, [Buffer.from(wrappedDataKey, 'utf8'), ...seal(dataKey, body, aad)]);
  } finally {
    body.fill(0);
  }
}

export interface ParsedEnvelope {
  wrappedDataKey: string;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

export function parseEnvelope(envelope: string): ParsedEnvelope {
  const [wrapped, iv, tag, ciphertext] = unpack(PREFIX, envelope, 4) as [
    Buffer,
    Buffer,
    Buffer,
    Buffer,
  ];
  return { wrappedDataKey: wrapped.toString('utf8'), iv, tag, ciphertext };
}

/** Returns the plaintext bytes; the caller zeroes them once converted. */
export function openEnvelope(dataKey: Buffer, parsed: ParsedEnvelope, aad: string): Buffer {
  return open(dataKey, parsed.iv, parsed.tag, parsed.ciphertext, aad);
}

/**
 * A stored file (retrieved metadata, backups): `sfdhobj1`, the wrapped data key's length (2 bytes)
 * and the key, then IV, tag and ciphertext, all binary. Like secrets, every file has its own data
 * key, and the tenant and object key are bound as associated data, so a file copied to another
 * key or tenant fails to decrypt.
 */
const OBJECT_MAGIC = Buffer.from('sfdhobj1', 'ascii');

export function objectAad(tenantId: string, objectKey: string): string {
  return `sfdh-object:v1:${tenantId}:${objectKey}`;
}

export function sealObjectBytes(
  dataKey: Buffer,
  wrappedDataKey: string,
  plaintext: Buffer,
  aad: string,
): Buffer {
  const wrapped = Buffer.from(wrappedDataKey, 'utf8');
  if (wrapped.length > 0xffff) throw new Error('Wrapped data key is too long');
  const length = Buffer.alloc(2);
  length.writeUInt16BE(wrapped.length);
  const [iv, tag, ciphertext] = seal(dataKey, plaintext, aad);
  return Buffer.concat([OBJECT_MAGIC, length, wrapped, iv, tag, ciphertext]);
}

export function parseObjectEnvelope(envelope: Buffer): ParsedEnvelope {
  const head = OBJECT_MAGIC.length;
  if (envelope.length < head + 2 || !envelope.subarray(0, head).equals(OBJECT_MAGIC)) {
    throw new Error('Malformed object envelope');
  }
  const length = envelope.readUInt16BE(head);
  const keyEnd = head + 2 + length;
  if (envelope.length < keyEnd + 28) throw new Error('Malformed object envelope');
  return {
    wrappedDataKey: envelope.subarray(head + 2, keyEnd).toString('utf8'),
    iv: envelope.subarray(keyEnd, keyEnd + 12),
    tag: envelope.subarray(keyEnd + 12, keyEnd + 28),
    ciphertext: envelope.subarray(keyEnd + 28),
  };
}

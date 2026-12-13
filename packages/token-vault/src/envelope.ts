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

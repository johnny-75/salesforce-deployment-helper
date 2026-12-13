import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** AES-256-GCM with a random 96-bit IV. `aad` binds the ciphertext to where it belongs. */
export function seal(key: Buffer, plaintext: Buffer, aad: string): [Buffer, Buffer, Buffer] {
  if (key.length !== 32) throw new Error('AES-256-GCM needs a 32-byte key');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext];
}

/** Throws if the key, IV, tag, ciphertext or associated data do not match. */
export function open(
  key: Buffer,
  iv: Buffer,
  tag: Buffer,
  ciphertext: Buffer,
  aad: string,
): Buffer {
  if (key.length !== 32) throw new Error('AES-256-GCM needs a 32-byte key');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Malformed AES-GCM parameters');
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

const b64 = (buf: Buffer) => buf.toString('base64url');
const unb64 = (part: string | undefined): Buffer => {
  if (part === undefined || !/^[A-Za-z0-9_-]*$/.test(part)) throw new Error('Malformed envelope');
  return Buffer.from(part, 'base64url');
};

/** `<prefix>.<parts…>`, each part base64url. */
export function pack(prefix: string, parts: Buffer[]): string {
  return [prefix, ...parts.map(b64)].join('.');
}

export function unpack(prefix: string, value: string, count: number): Buffer[] {
  const [head, ...rest] = value.split('.');
  if (head !== prefix || rest.length !== count) throw new Error('Malformed envelope');
  return rest.map(unb64);
}

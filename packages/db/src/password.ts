import { randomBytes, scrypt as scryptCb, type ScryptOptions, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing for email sign-in. Lives here so the API and the seed script share one
 * implementation.
 *
 * OWASP's scrypt profile N=2^15, r=8, p=3: as strong as N=2^17, p=1 but needs 32 MiB per hash
 * instead of 128 MiB, so four parallel sign-ins (the libuv pool size) fit the API's memory limit.
 */
const SCRYPT = { N: 2 ** 15, r: 8, p: 3, keyLength: 32 };

function scrypt(password: string, salt: Buffer, keyLength: number, options: ScryptOptions) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCb(password.normalize('NFKC'), salt, keyLength, options, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** scrypt needs about 128·N·r bytes; allow twice that. */
function maxmem(N: number, r: number): number {
  return Math.max(32 * 1024 * 1024, 256 * N * r);
}

/** `scrypt$<N>$<r>$<p>$<salt>$<hash>`; parameters are stored so they can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const { N, r, p, keyLength } = SCRYPT;
  const hash = await scrypt(password, salt, keyLength, { N, r, p, maxmem: maxmem(N, r) });
  return ['scrypt', N, r, p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !n || !r || !p || !salt || !hash) return false;
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  // Refuse absurd parameters rather than let a bad row exhaust memory.
  if (params.N > 2 ** 20 || params.r > 16 || params.p > 16) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, {
    ...params,
    maxmem: maxmem(params.N, params.r),
  });
  return timingSafeEqual(actual, expected);
}

import { randomInt } from 'node:crypto';
import type { TenantTx } from '@sfdh/db';
import { sha256 } from './crypto.js';

/** Codes in one set. */
export const RECOVERY_CODE_COUNT = 10;

/** Lower-case letters and digits without look-alikes (0/o, 1/i/l). 31 symbols, ~49 bits a code. */
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
const GROUP = 5;

/** A new random code, formatted `xxxxx-xxxxx` for easy typing. */
export function generateRecoveryCode(): string {
  const chars = Array.from({ length: GROUP * 2 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return `${chars.slice(0, GROUP).join('')}-${chars.slice(GROUP).join('')}`;
}

/**
 * The code as stored: lower case, without the dash or spaces. Returns null for input that can
 * never be a recovery code, so it is rejected without a database lookup.
 */
export function normaliseRecoveryCode(input: string): string | null {
  const value = input.toLowerCase().replace(/[\s-]/g, '');
  if (value.length !== GROUP * 2) return null;
  return [...value].every((c) => ALPHABET.includes(c)) ? value : null;
}

/**
 * SHA-256 of the user ID and the normalised code. The code is high-entropy, so a slow hash adds
 * nothing; the user ID keeps the same code from matching another user's row.
 */
export function recoveryCodeHash(userId: string, normalised: string): string {
  return sha256(`${userId}:${normalised}`);
}

/**
 * Replaces the user's recovery codes with a new set of {@link RECOVERY_CODE_COUNT}, so every
 * earlier code stops working. Returns the codes in plain text: show them once, never store them.
 */
export async function replaceRecoveryCodes(
  tx: TenantTx,
  user: { id: string; tenantId: string },
): Promise<string[]> {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODE_COUNT) codes.add(generateRecoveryCode());
  await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
  await tx.mfaRecoveryCode.createMany({
    data: [...codes].map((code) => ({
      tenantId: user.tenantId,
      userId: user.id,
      codeHash: recoveryCodeHash(user.id, normaliseRecoveryCode(code) ?? code),
    })),
  });
  return [...codes];
}

/** Unused recovery codes the user has left. */
export function countRecoveryCodes(tx: TenantTx, userId: string): Promise<number> {
  return tx.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
}

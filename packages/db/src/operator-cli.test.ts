import { describe, expect, it } from 'vitest';
import { createOperator } from './operator-cli.js';

// Validation runs before any database connection, so no database is needed here.
const create = (email: string) =>
  createOperator('postgresql://unused@127.0.0.1:1/none', { email, reset: false });

describe('create-operator email check', () => {
  it.each(['', 'no-at-sign', 'a@b', 'a@b.', 'a@.b', 'a b@c.d', 'a@b..c', '@b.c'])(
    'refuses %j',
    async (email) => {
      await expect(create(email)).rejects.toThrow(/not a valid email address/);
    },
  );

  it('refuses addresses over 254 characters', async () => {
    await expect(create(`${'a'.repeat(250)}@b.co`)).rejects.toThrow(/not a valid email/);
  });

  it('answers quickly for input built to backtrack', async () => {
    const started = performance.now();
    for (const hostile of [
      `a@${'.a'.repeat(120)}`,
      `a@${'a'.repeat(240)}!`,
      `${'a@'.repeat(120)}`,
    ]) {
      await expect(create(hostile)).rejects.toThrow(/not a valid email/);
    }
    expect(performance.now() - started).toBeLessThan(100);
  });
});

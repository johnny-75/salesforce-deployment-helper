import { Prisma } from '@sfdh/db';

/** A unique constraint (or unique index) refused the write: someone got there first. */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

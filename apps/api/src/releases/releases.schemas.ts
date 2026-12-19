import { COMMIT_SHA_PATTERN, COMPONENT_CHANGES } from '@sfdh/types';
import { z } from 'zod';

export const releaseIdSchema = z.uuid({ message: 'must be a release ID' });

/** Git branch names: the characters and rules `git check-ref-format --branch` cares about most. */
export function branchNameProblem(name: string): string | null {
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) {
    return 'may only use letters, digits, ".", "_", "-" and "/"';
  }
  if (name.includes('..') || name.includes('//')) return 'must not contain ".." or "//"';
  if (name.startsWith('/') || name.endsWith('/')) return 'must not start or end with "/"';
  if (name.startsWith('-')) return 'must not start with "-"';
  if (name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))) {
    return 'parts must not start with "." or end with ".lock"';
  }
  return null;
}

const branch = z
  .string()
  .trim()
  .min(1, 'must not be empty')
  .max(255, 'must be at most 255 characters')
  .superRefine((value, ctx) => {
    const problem = branchNameProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

const baseSha = z
  .string()
  .trim()
  .regex(COMMIT_SHA_PATTERN, 'must be a commit ID: 7 to 40 hexadecimal characters')
  .transform((value) => value.toLowerCase());

export const createReleaseSchema = z.object({
  branch,
  /** Required for a project's first release; otherwise the last deployed commit is used. */
  baseSha: baseSha.optional(),
});
export type CreateReleaseInput = z.infer<typeof createReleaseSchema>;

export const rebuildManifestSchema = z.object({
  /** A different base commit. Without it the release keeps its base (re-read for last deployed). */
  baseSha: baseSha.optional(),
});
export type RebuildManifestInput = z.infer<typeof rebuildManifestSchema>;

const limit = (max: number, fallback: number) =>
  z.coerce
    .number({ message: 'must be a number' })
    .int('must be a whole number')
    .min(1, 'must be at least 1')
    .max(max, `must be at most ${max}`)
    .default(fallback);

export const listReleasesSchema = z.object({
  projectId: z.uuid({ message: 'must be a project ID' }).optional(),
  limit: limit(100, 25),
  cursor: z.uuid({ message: 'must be the nextCursor of the previous page' }).optional(),
});

export const listComponentsSchema = z.object({
  type: z.string().trim().min(1).max(100).optional(),
  change: z.enum(COMPONENT_CHANGES, { message: 'must be added, changed or deleted' }).optional(),
  limit: limit(500, 100),
  cursor: z.string().min(1).max(1000).optional(),
});

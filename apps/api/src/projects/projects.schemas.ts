import {
  DEPLOY_MODES,
  OVERRIDE_ROLES,
  PROJECT_POLICY_VERSION,
  PROJECT_WIZARD_STEPS,
  type ProjectPolicy,
  TEST_LEVELS,
} from '@sfdh/types';
import { z } from 'zod';

export const projectIdSchema = z.uuid({ message: 'must be a project ID' });
export const projectDraftIdSchema = z.uuid({ message: 'must be a project draft ID' });

const connectionId = z.uuid({ message: 'must be a connection ID' });

export const MAX_VALIDATION_ORGS = 10;

/** Settings as sent by the wizard and the settings page. Every field is optional on its own. */
const settingsShape = {
  name: z.string().trim().min(1, 'must not be empty').max(100, 'must be at most 100 characters'),
  repoConnectionId: connectionId,
  releaseBranchPattern: z.string().trim().min(1, 'must not be empty').max(200),
  prodOrgConnectionId: connectionId,
  validationOrgConnectionIds: z
    .array(connectionId)
    .max(MAX_VALIDATION_ORGS, `must list at most ${MAX_VALIDATION_ORGS} sandboxes`)
    .refine((ids) => new Set(ids).size === ids.length, 'must not list a sandbox twice'),
  /** Null: the newest version the production org supports. */
  apiVersion: z
    .string()
    .regex(/^[0-9]{2,3}\.0$/, 'must look like "62.0"')
    .nullable(),
  mode: z.enum(DEPLOY_MODES, { error: 'must be "self_deploy", "ci_gate" or "both"' }),
  policy: z.object({
    defaultTestLevel: z.enum(TEST_LEVELS, {
      error: 'must be "RunLocalTests" or "RunSpecifiedTests"',
    }),
    overrideRoles: z
      .array(z.enum(OVERRIDE_ROLES, { error: 'must be "admin" or "release_manager"' }))
      .min(1, 'must allow at least one role to override blockers')
      .refine((roles) => new Set(roles).size === roles.length, 'must not list a role twice'),
  }),
};

export const createProjectDraftSchema = z.object({ name: settingsShape.name.optional() });
export type CreateProjectDraftInput = z.infer<typeof createProjectDraftSchema>;

export const updateProjectDraftSchema = z
  .object({
    step: z.enum(PROJECT_WIZARD_STEPS, {
      error: `must be one of ${PROJECT_WIZARD_STEPS.join(', ')}`,
    }),
    ...settingsShape,
  })
  .partial();
export type UpdateProjectDraftInput = z.infer<typeof updateProjectDraftSchema>;

export const updateProjectSchema = z.object(settingsShape).partial();
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

/** What a draft holds: the same fields, all optional. */
export const projectDraftDataSchema = z.object(settingsShape).partial();
export type ProjectDraftData = z.infer<typeof projectDraftDataSchema>;

/** The stored policy, by schema version. Version 1 is the only one so far. */
const storedPolicySchema = z.object({
  version: z.literal(PROJECT_POLICY_VERSION),
  ...settingsShape.policy.shape,
});

export function parseStoredPolicy(value: unknown): ProjectPolicy {
  return storedPolicySchema.parse(value);
}

/** Reads a draft's stored data, dropping anything that no longer parses rather than failing. */
export function parseDraftData(value: unknown): ProjectDraftData {
  const object = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(projectDraftDataSchema.shape)) {
    if (!(key in object)) continue;
    const parsed = schema.safeParse(object[key]);
    if (parsed.success && parsed.data !== undefined) out[key] = parsed.data;
  }
  return out as ProjectDraftData;
}

/**
 * Release branch patterns: Git branch name characters plus `*`, which matches any characters
 * except `/`. No `..`, no empty path segments, no leading or trailing `/`, `.lock` or `.`.
 */
export function branchPatternProblem(pattern: string): string | null {
  if (!/^[A-Za-z0-9._/*-]+$/.test(pattern)) {
    return 'may only use letters, digits, ".", "_", "-", "/" and "*"';
  }
  if (pattern.includes('..') || pattern.includes('//')) return 'must not contain ".." or "//"';
  if (pattern.startsWith('/') || pattern.endsWith('/')) return 'must not start or end with "/"';
  if (pattern.startsWith('-')) return 'must not start with "-"';
  if (pattern.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))) {
    return 'parts must not start with "." or end with ".lock"';
  }
  return null;
}

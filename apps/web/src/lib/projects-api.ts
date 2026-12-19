import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { apiDelete, apiGet, apiPatch, apiPost, ApiError } from "./api-client";
import type { OrgConnection, OrgType } from "./connections-api";

/**
 * Creating projects: admins and release managers with all projects. Pass `/me` permissions for
 * the workspace, or a project's own `permissions` to ask about changing that project's settings.
 */
export const canManageProjects = (permissions: readonly string[]) =>
  permissions.includes("projects.manage");

export const MODES = ["self_deploy", "ci_gate", "both"] as const;
export type ProjectMode = (typeof MODES)[number];
export const MODE_LABELS: Record<ProjectMode, { title: string; detail: string }> = {
  self_deploy: { title: "Mode A — deploy from this app", detail: "Releases are deployed here." },
  ci_gate: { title: "Mode B — gate your own pipeline", detail: "Your CI asks before it deploys." },
  both: { title: "Both", detail: "Each release chooses." },
};
export const TEST_LEVELS = ["RunLocalTests", "RunSpecifiedTests"] as const;
export const TEST_LEVEL_LABELS: Record<(typeof TEST_LEVELS)[number], string> = {
  RunLocalTests: "Run local tests",
  RunSpecifiedTests: "Run specified tests",
};
export const OVERRIDE_ROLES = ["admin", "release_manager"] as const;
export type OverrideRole = (typeof OVERRIDE_ROLES)[number];
export const OVERRIDE_ROLE_LABELS: Record<OverrideRole, string> = {
  admin: "Admins",
  release_manager: "Release managers",
};
export const MAX_VALIDATION_ORGS = 10;

const orgSummarySchema = z.object({
  id: z.string(),
  orgId: z.string(),
  orgName: z.string().nullable(),
  orgType: z.enum(["production", "sandbox"]),
  status: z.enum(["checking", "connected", "error", "disconnected"]),
  maxApiVersion: z.string().nullable(),
});
const sharedOrgSchema = z.object({
  orgConnectionId: z.string(),
  orgName: z.string(),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
  message: z.string(),
});
const policySchema = z.object({
  defaultTestLevel: z.enum(TEST_LEVELS),
  overrideRoles: z.array(z.enum(OVERRIDE_ROLES)),
});

export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  repository: z.object({
    id: z.string(),
    fullName: z.string(),
    defaultBranch: z.string().nullable(),
    status: z.enum(["active", "disabled"]),
    selectable: z.boolean(),
  }),
  releaseBranchPattern: z.string(),
  prodOrg: orgSummarySchema,
  validationOrgs: z.array(orgSummarySchema),
  apiVersion: z.string().nullable(),
  effectiveApiVersion: z.string().nullable(),
  mode: z.enum(MODES),
  policy: policySchema.extend({ version: z.number() }),
  sharedOrgs: z.array(sharedOrgSchema),
  /** What the signed-in user may do in this project (their project role, if they have one). */
  permissions: z.array(z.string()),
  lastDeployedCommitSha: z.string().nullable(),
  lastDeployedAt: z.string().nullable(),
  createdById: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof projectSchema>;

export const projectsQuery = queryOptions({
  queryKey: ["projects"],
  queryFn: ({ signal }) =>
    apiGet("/api/v1/projects", z.object({ projects: z.array(projectSchema) }), signal),
  retry: false,
});
export const projectQuery = (id: string) =>
  queryOptions({
    queryKey: ["projects", id],
    queryFn: ({ signal }) =>
      apiGet(`/api/v1/projects/${encodeURIComponent(id)}`, projectSchema, signal),
    retry: false,
  });

export const PROJECT_ROLES = ["release_manager", "developer", "viewer"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];
export const PROJECT_ROLE_LABELS: Record<ProjectRole | "admin", string> = {
  admin: "Admin",
  release_manager: "Release manager",
  developer: "Developer",
  viewer: "Viewer",
};

const projectAccessUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  status: z.enum(["invited", "active"]),
  role: z.enum(["admin", ...PROJECT_ROLES]),
  via: z.enum(["workspace", "project"]),
});
export type ProjectAccessUser = z.infer<typeof projectAccessUserSchema>;

/** Who can work in a project. Under `["projects", id]`, so saving the project refreshes it too. */
export const projectAccessQuery = (id: string) =>
  queryOptions({
    queryKey: ["projects", id, "access"],
    queryFn: ({ signal }) =>
      apiGet(
        `/api/v1/projects/${encodeURIComponent(id)}/access`,
        z.object({ users: z.array(projectAccessUserSchema) }),
        signal,
      ),
    retry: false,
  });

/* ---------- Settings shared by the wizard and a project's page ---------- */

export type ProjectSettings = {
  name: string;
  repoConnectionId: string | null;
  releaseBranchPattern: string;
  prodOrgConnectionId: string | null;
  validationOrgConnectionIds: string[];
  apiVersion: string | null;
  mode: ProjectMode;
  policy: { defaultTestLevel: (typeof TEST_LEVELS)[number]; overrideRoles: OverrideRole[] };
};

export const settingsOf = (project: Project): ProjectSettings => ({
  name: project.name,
  repoConnectionId: project.repository.id,
  releaseBranchPattern: project.releaseBranchPattern,
  prodOrgConnectionId: project.prodOrg.id,
  validationOrgConnectionIds: project.validationOrgs.map((org) => org.id),
  apiVersion: project.apiVersion,
  mode: project.mode,
  policy: {
    defaultTestLevel: project.policy.defaultTestLevel,
    overrideRoles: project.policy.overrideRoles,
  },
});

/** Why a release branch pattern can never work, or null. `*` stands for anything except `/`. */
export function branchPatternProblem(pattern: string): string | null {
  const value = pattern.trim();
  if (!value) return "Enter a branch pattern, such as release/*.";
  if (value.length > 200) return "Use at most 200 characters.";
  if (/[\s~^:?[\\]/.test(value)) return "Branch names can't contain spaces or ~ ^ : ? [ \\.";
  if (value.startsWith("/") || value.endsWith("/")) return "Don't start or end with a slash.";
  if (value.includes("//") || value.includes("..")) return "Don't use // or .. in the pattern.";
  if (value.split("/").some((part) => part.endsWith(".lock")))
    return "No part of the pattern may end in .lock.";
  return null;
}

/** Why an API version can't be used with this production org, or null. Empty means the newest. */
export function apiVersionProblem(
  version: string | null,
  maxApiVersion: string | null | undefined,
): string | null {
  if (!version) return null;
  if (!/^\d{2,3}\.0$/.test(version)) return "Write the version like 62.0.";
  if (maxApiVersion && Number(version) > Number(maxApiVersion))
    return `API version ${version} is above what the production org supports (${maxApiVersion}). Choose ${maxApiVersion} or lower, or leave it empty to always use the newest.`;
  return null;
}

/** Checks the settings step before anything is sent; the API checks again and has the last word. */
export function checkSettings(
  settings: Pick<ProjectSettings, "releaseBranchPattern" | "apiVersion" | "policy">,
  maxApiVersion: string | null | undefined,
) {
  const problem =
    branchPatternProblem(settings.releaseBranchPattern) ??
    apiVersionProblem(settings.apiVersion, maxApiVersion) ??
    (settings.policy.overrideRoles.length === 0
      ? "Choose at least one role that may override blockers."
      : null);
  if (problem) throw new ApiError(problem, "Correct this setting and save again.");
}

/** Only the settings that differ, so the audit log records exactly what was changed. */
export function changedSettings(
  before: ProjectSettings,
  after: ProjectSettings,
): Partial<ProjectSettings> {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  return Object.fromEntries(
    (Object.keys(after) as (keyof ProjectSettings)[])
      .filter((key) => !same(before[key], after[key]))
      .map((key) => [key, after[key]]),
  );
}

export const saveProject = ({ id, changes }: { id: string; changes: Partial<ProjectSettings> }) =>
  apiPatch(`/api/v1/projects/${encodeURIComponent(id)}`, projectSchema, changes);

/** Why an org can't fill this place in a project, or null when it can. */
export function orgUnsuitable(org: Pick<OrgConnection, "orgType">, wanted: OrgType): string | null {
  if (org.orgType === wanted) return null;
  return wanted === "production"
    ? "This is a sandbox. A project's production org must be a production org."
    : "This is a production org. Releases are validated in sandboxes only.";
}

/** Tick or untick a validation sandbox; the order picked is kept and the first is the default. */
export function toggleValidationOrg(ids: readonly string[], id: string): string[] {
  if (ids.includes(id)) return ids.filter((existing) => existing !== id);
  if (ids.length >= MAX_VALIDATION_ORGS)
    throw new ApiError(
      `A project can have at most ${MAX_VALIDATION_ORGS} validation sandboxes.`,
      "Untick one before adding another.",
    );
  return [...ids, id];
}
export const makeDefaultValidationOrg = (ids: readonly string[], id: string): string[] =>
  ids.includes(id) ? [id, ...ids.filter((existing) => existing !== id)] : [...ids];

/* ---------- The New project wizard ---------- */

export const WIZARD_STEPS = [
  "name",
  "repository",
  "production_org",
  "validation_orgs",
  "settings",
] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
export const STEP_LABELS: Record<WizardStep, string> = {
  name: "Name",
  repository: "Repository",
  production_org: "Production org",
  validation_orgs: "Validation sandboxes",
  settings: "Settings",
};
const FIELD_STEP: Record<string, WizardStep> = {
  name: "name",
  repoConnectionId: "repository",
  prodOrgConnectionId: "production_org",
  validationOrgConnectionIds: "validation_orgs",
  releaseBranchPattern: "settings",
  apiVersion: "settings",
  mode: "settings",
  policy: "settings",
};
/** The step where a problem is fixed. */
export const stepOfProblem = (field: string): WizardStep => FIELD_STEP[field] ?? "settings";

const problemSchema = z.object({
  field: z.string(),
  code: z.string(),
  cause: z.string(),
  fix: z.string(),
});
export const draftSchema = z.object({
  id: z.string(),
  step: z.enum(WIZARD_STEPS),
  values: z.object({
    name: z.string().nullable().optional(),
    repoConnectionId: z.string().nullable(),
    releaseBranchPattern: z.string(),
    prodOrgConnectionId: z.string().nullable(),
    validationOrgConnectionIds: z.array(z.string()),
    apiVersion: z.string().nullable(),
    mode: z.enum(MODES),
    policy: policySchema,
  }),
  problems: z.array(problemSchema),
  sharedOrgs: z.array(sharedOrgSchema),
  lastError: z.object({ code: z.string(), cause: z.string(), fix: z.string() }).nullable(),
  awaitingInstallation: z
    .object({ id: z.string(), accountLogin: z.string(), synced: z.boolean() })
    .nullable(),
  defaultApiVersion: z.string().nullable(),
  connections: z.object({
    canManage: z.boolean(),
    admins: z.array(z.object({ id: z.string(), name: z.string().nullable(), email: z.string() })),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
  expiresAt: z.string(),
});
export type ProjectDraft = z.infer<typeof draftSchema>;
export type DraftChanges = Partial<ProjectSettings> & { step?: WizardStep };

/** The wizard re-reads its draft every 2 seconds while GitHub's repositories are being listed. */
export const draftIsWaiting = (draft: Pick<ProjectDraft, "awaitingInstallation">) =>
  draft.awaitingInstallation !== null && !draft.awaitingInstallation.synced;

/** A problem that only means "not chosen yet" on a step the user hasn't reached is not shown as a fault. */
export function problemsToShow(draft: Pick<ProjectDraft, "problems" | "step">) {
  const reached = WIZARD_STEPS.indexOf(draft.step);
  return draft.problems.filter(
    (problem) =>
      !problem.code.endsWith("_required") ||
      WIZARD_STEPS.indexOf(stepOfProblem(problem.field)) < reached,
  );
}

const draftPath = (id: string) => `/api/v1/project-drafts/${encodeURIComponent(id)}`;
export const draftsQuery = queryOptions({
  queryKey: ["project-drafts"],
  queryFn: ({ signal }) =>
    apiGet("/api/v1/project-drafts", z.object({ drafts: z.array(draftSchema) }), signal),
  retry: false,
});
export const draftQuery = (id: string) =>
  queryOptions({
    queryKey: ["project-drafts", id],
    queryFn: ({ signal }) => apiGet(draftPath(id), draftSchema, signal),
    retry: false,
  });
export const startDraft = () => apiPost("/api/v1/project-drafts", draftSchema, {});
export const saveDraft = ({ id, changes }: { id: string; changes: DraftChanges }) =>
  apiPatch(draftPath(id), draftSchema, changes);
/** Creates the project; nothing exists as a project before this succeeds. */
export const finishDraft = (id: string) => apiPost(`${draftPath(id)}/finish`, projectSchema);
export const cancelDraft = (id: string) => apiDelete(draftPath(id), z.void());

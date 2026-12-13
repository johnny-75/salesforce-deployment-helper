import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { apiGet, apiPost, ApiError } from "./api-client";
import type { StatusTone } from "@/components/ui/status-indicator";

/** Connecting orgs and installing the GitHub App is for admins; everyone signed in may look. */
export const canManageConnections = (permissions: readonly string[]) =>
  permissions.includes("connections.manage");

const explanationSchema = z.object({ code: z.string(), cause: z.string(), fix: z.string() });
export type Explanation = z.infer<typeof explanationSchema>;

/* ---------- Salesforce orgs (SFDH-202) ---------- */

export const ORG_TYPES = ["production", "sandbox"] as const;
export type OrgType = (typeof ORG_TYPES)[number];

export const orgConnectionSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  orgType: z.enum(ORG_TYPES),
  orgName: z.string().nullable(),
  instanceUrl: z.string(),
  loginUrl: z.string(),
  username: z.string().nullable(),
  salesforceUserId: z.string(),
  status: z.enum(["checking", "connected", "error"]),
  missingPermissions: z.array(z.object({ permission: z.string(), label: z.string() })),
  warning: explanationSchema.nullable(),
  lastError: explanationSchema.nullable(),
  lastCheckedAt: z.string().nullable(),
  maxApiVersion: z.string().nullable().optional(),
  connectedById: z.string().nullable(),
  connectedAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrgConnection = z.infer<typeof orgConnectionSchema>;

export const orgConnectionsQuery = queryOptions({
  queryKey: ["org-connections"],
  queryFn: ({ signal }) =>
    apiGet(
      "/api/v1/org-connections",
      z.object({ connections: z.array(orgConnectionSchema) }),
      signal,
    ),
  retry: false,
});

export const orgLabel = (org: Pick<OrgConnection, "orgName" | "orgId">) => org.orgName ?? org.orgId;

/** One status per org: the check's result, with missing permissions shown as a warning. */
export function orgStatus(org: Pick<OrgConnection, "status" | "warning">): {
  tone: StatusTone;
  label: string;
} {
  if (org.status === "checking") return { tone: "neutral", label: "Checking…" };
  if (org.status === "error") return { tone: "danger", label: "Needs attention" };
  return org.warning
    ? { tone: "warning", label: "Connected, permissions missing" }
    : { tone: "success", label: "Connected" };
}

const myDomainHost = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.sandbox)?\.my\.salesforce\.com$/;

/**
 * What the page sends to start connecting an org. A sandbox signs in at test.salesforce.com,
 * which the API chooses from `orgType`; a blank My Domain is left out.
 */
export function orgConnectInput(input: {
  orgType: OrgType;
  myDomain?: string | undefined;
  returnTo?: string | undefined;
  projectDraftId?: string | undefined;
}) {
  const myDomain = (input.myDomain ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  if (myDomain && !myDomainHost.test(myDomain))
    throw new ApiError(
      `${myDomain} is not a Salesforce My Domain address.`,
      "Enter the org's My Domain login address, such as acme.my.salesforce.com, or leave it empty.",
    );
  if (myDomain && myDomain.includes(".sandbox.") !== (input.orgType === "sandbox"))
    throw new ApiError(
      input.orgType === "sandbox"
        ? `${myDomain} is a production address, but you chose a sandbox.`
        : `${myDomain} is a sandbox address, but you chose a production org.`,
      "Choose the org type that matches the address, or correct the address.",
    );
  return {
    orgType: input.orgType,
    ...(myDomain ? { myDomain } : {}),
    ...(input.projectDraftId
      ? { projectDraftId: input.projectDraftId }
      : { returnTo: input.returnTo ?? "/settings/orgs" }),
  };
}

/** Answers with the Salesforce address to open as a full-page navigation, never with fetch. */
export const startOrgConnect = (input: Parameters<typeof orgConnectInput>[0]) =>
  apiPost(
    "/api/v1/org-connections/oauth/start",
    z.object({ authorizeUrl: z.string().url(), expiresAt: z.string() }),
    orgConnectInput(input),
  );

export const checkOrgAgain = (id: string) =>
  apiPost(
    `/api/v1/org-connections/${encodeURIComponent(id)}/check`,
    z.object({ connection: orgConnectionSchema, check: z.literal("queued") }),
  );

/* ---------- GitHub App and repositories (SFDH-203) ---------- */

export const installationSchema = z.object({
  id: z.string(),
  provider: z.string(),
  installationId: z.string(),
  accountLogin: z.string(),
  accountType: z.string(),
  repositorySelection: z.enum(["selected", "all"]),
  status: z.enum(["active", "suspended", "removed"]),
  missingPermissions: z.array(z.string()),
  warning: explanationSchema.nullable(),
  lastError: explanationSchema.nullable(),
  lastSyncedAt: z.string().nullable(),
  activeRepositoryCount: z.number(),
  manageUrl: z.string(),
  installedById: z.string().nullable(),
  installedAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type GitInstallation = z.infer<typeof installationSchema>;

export const repositorySchema = z.object({
  id: z.string(),
  gitInstallationId: z.string(),
  provider: z.string(),
  repositoryId: z.string(),
  fullName: z.string(),
  defaultBranch: z.string().nullable(),
  private: z.boolean(),
  status: z.enum(["active", "disabled"]),
  selectable: z.boolean(),
  disabledReason: z.string().nullable(),
  disabledReasonText: z.string().nullable(),
  disabledAt: z.string().nullable(),
  url: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Repository = z.infer<typeof repositorySchema>;

export const installationsQuery = queryOptions({
  queryKey: ["git-installations"],
  queryFn: ({ signal }) =>
    apiGet(
      "/api/v1/git-installations",
      z.object({ installations: z.array(installationSchema) }),
      signal,
    ),
  retry: false,
});

const repositoriesSchema = z.object({ repositories: z.array(repositorySchema) });
/** Every repository the app can read or once could, for the Repositories page. */
export const repositoriesQuery = queryOptions({
  queryKey: ["repo-connections", "all"],
  queryFn: ({ signal }) => apiGet("/api/v1/repo-connections", repositoriesSchema, signal),
  retry: false,
});
/** Only what a project can use now: projects never pick from anything else. */
export const selectableRepositoriesQuery = queryOptions({
  queryKey: ["repo-connections", "selectable"],
  queryFn: ({ signal }) =>
    apiGet("/api/v1/repo-connections?selectable=true", repositoriesSchema, signal),
  retry: false,
});

export function installationStatus(
  installation: Pick<GitInstallation, "status" | "warning" | "lastError">,
): { tone: StatusTone; label: string } {
  if (installation.status === "removed") return { tone: "danger", label: "Uninstalled on GitHub" };
  if (installation.status === "suspended") return { tone: "danger", label: "Suspended on GitHub" };
  if (installation.lastError) return { tone: "danger", label: "Last sync failed" };
  return installation.warning
    ? { tone: "warning", label: "Active, needs attention" }
    : { tone: "success", label: "Active" };
}

/** Answers with the GitHub address to open as a full-page navigation, never with fetch. */
export const startGithubInstall = (input: { returnTo?: string; projectDraftId?: string } = {}) =>
  apiPost(
    "/api/v1/git-installations/github/start",
    z.object({ installUrl: z.string().url(), expiresAt: z.string() }),
    input.projectDraftId
      ? { projectDraftId: input.projectDraftId }
      : { returnTo: input.returnTo ?? "/settings/repositories" },
  );

export const syncInstallation = (id: string) =>
  apiPost(
    `/api/v1/git-installations/${encodeURIComponent(id)}/sync`,
    z.object({ installation: installationSchema, sync: z.literal("queued") }),
  );

/* ---------- Coming back from Salesforce or GitHub ---------- */

/** What the API adds to the page address when it sends the browser back. */
export const callbackSearchSchema = z.object({
  orgConnectionId: z.string().optional().catch(undefined),
  gitInstallationId: z.string().optional().catch(undefined),
  updated: z.string().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  cause: z.string().optional().catch(undefined),
  fix: z.string().optional().catch(undefined),
});
export type CallbackSearch = z.infer<typeof callbackSearchSchema>;

/** A failed approval, as a cause and a next step; null when the browser came back without one. */
export function callbackError(
  search: Pick<CallbackSearch, "error" | "cause" | "fix">,
  service: "Salesforce" | "GitHub",
): ApiError | null {
  if (!search.error) return null;
  return new ApiError(
    search.cause ?? `${service} did not finish the connection (${search.error}).`,
    search.fix ?? "Start again from this page. If it keeps failing, ask your workspace admin.",
    undefined,
    search.error,
  );
}

/**
 * A check or sync asked for from the page: wait until its timestamp changes, at most a minute.
 * `previous` is the timestamp when it was asked for.
 */
export type PendingRefresh = { id: string; previous: string | null; until: number };
export function stillWaiting(
  pending: PendingRefresh,
  current: string | null | undefined,
  now: number,
): boolean {
  return current !== undefined && current === pending.previous && now < pending.until;
}

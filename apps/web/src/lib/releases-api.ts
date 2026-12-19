import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { CHECK_IDS, RELEASE_STATES, SEVERITIES } from "@/lib/types";
import { isInProgress } from "@/lib/release-report";
import { apiGet, apiPost, ApiError } from "./api-client";

// The reference for these endpoints is apps/docs/pages/api/releases.md.

/**
 * Creating a release and building its manifest again: admins, release managers and developers.
 * Pass the project's (or release's) `permissions`: users limited to selected projects have a role per project.
 */
export const canCreateReleases = (permissions: readonly string[]) =>
  permissions.includes("releases.create");

export const COMPONENT_CHANGES = ["added", "changed", "deleted"] as const;
export type ComponentChange = (typeof COMPONENT_CHANGES)[number];
export const CHANGE_LABELS: Record<ComponentChange, string> = {
  added: "Added",
  changed: "Changed",
  deleted: "Deleted",
};

export const MANIFEST_STATUSES = ["building", "ready", "failed"] as const;
export type ManifestStatus = (typeof MANIFEST_STATUSES)[number];

/** How a manifest status is shown: a status dot tone and a label. */
export function manifestStatus(status: ManifestStatus): {
  tone: "success" | "warning" | "danger";
  label: string;
} {
  if (status === "building") return { tone: "warning", label: "Working out the components…" };
  if (status === "failed") return { tone: "danger", label: "Could not work out the components" };
  return { tone: "success", label: "Components known" };
}

/**
 * Retrieving the components from production (the first step of the drift check): admins,
 * release managers and developers. Pass the release's `permissions`.
 */
export const canRunChecks = (permissions: readonly string[]) => permissions.includes("checks.run");

export const PROD_RETRIEVAL_STATUSES = [
  "queued",
  "retrieving",
  "paused",
  "ready",
  "failed",
] as const;
export type ProdRetrievalStatus = (typeof PROD_RETRIEVAL_STATUSES)[number];

export const isRetrievalActive = (status: ProdRetrievalStatus) =>
  status === "queued" || status === "retrieving" || status === "paused";

/** How a production retrieval is shown: a status dot tone and a label. */
export function prodRetrievalStatus(
  retrieval: Pick<ProdRetrieval, "status" | "stale" | "batchCount" | "batchesStored">,
): { tone: "success" | "warning" | "danger" | "neutral"; label: string } {
  switch (retrieval.status) {
    case "queued":
      return { tone: "neutral", label: "Waiting to retrieve…" };
    case "retrieving":
      return {
        tone: "warning",
        label:
          retrieval.batchCount > 1
            ? `Retrieving from production… (batch ${Math.min(retrieval.batchesStored + 1, retrieval.batchCount)} of ${retrieval.batchCount})`
            : "Retrieving from production…",
      };
    case "paused":
      return { tone: "warning", label: "Paused: production API requests are low" };
    case "failed":
      return { tone: "danger", label: "Could not retrieve from production" };
    default:
      return retrieval.stale
        ? { tone: "neutral", label: "Retrieved for an older list of components" }
        : { tone: "success", label: "Retrieved from production" };
  }
}

/** A Git commit ID as the API accepts it: 7 to 40 hex characters. */
export const COMMIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/i;

/** Checks a base commit typed by a person; empty is allowed when `optional`. */
export function baseCommitProblem(value: string, optional: boolean): string | null {
  const trimmed = value.trim();
  if (!trimmed) return optional ? null : "Enter the commit ID production matches now.";
  return COMMIT_SHA_PATTERN.test(trimmed)
    ? null
    : "A commit ID is 7 to 40 characters of 0–9 and a–f, as shown by GitHub or git log.";
}

/** Same rule as the API: `*` matches anything but `/`. */
export function branchMatchesPattern(pattern: string, branch: string): boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${source}$`).test(branch);
}

const findingSchema = z.object({
  id: z.string(),
  check: z.enum(CHECK_IDS),
  severity: z.enum(SEVERITIES),
  component: z.string().nullish(),
  cause: z.string(),
  fix: z.string(),
  overrideReason: z.string().nullish(),
});

const checkRunSchema = z.object({
  id: z.string(),
  trigger: z.enum(["ui", "api"]).nullish(),
  status: z.string(),
  result: z.enum(["pass", "fail"]).nullish(),
  startedAt: z.string().nullish(),
  finishedAt: z.string().nullish(),
  findings: z.array(findingSchema),
});

const problemSchema = z.object({ code: z.string(), cause: z.string(), fix: z.string() });

const manifestSummarySchema = z.object({
  status: z.enum(MANIFEST_STATUSES),
  componentCount: z.number(),
  deletedCount: z.number(),
});

const releaseSummarySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  branch: z.string(),
  commitSha: z.string().nullable(),
  state: z.enum(RELEASE_STATES),
  createdBy: z.string(),
  createdById: z.string().nullable(),
  approvedBy: z.string().nullable(),
  findingCounts: z
    .object({ pass: z.number(), warning: z.number(), blocker: z.number() })
    .nullable(),
  manifest: manifestSummarySchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Release = z.infer<typeof releaseSummarySchema>;

const prodRetrievalSchema = z.object({
  id: z.string(),
  status: z.enum(PROD_RETRIEVAL_STATUSES),
  stale: z.boolean(),
  apiVersion: z.string(),
  componentCount: z.number(),
  batchCount: z.number(),
  batchesStored: z.number(),
  inProdCount: z.number(),
  notInProdCount: z.number(),
  unknownCount: z.number(),
  pausedReason: problemSchema.nullable(),
  resumeAt: z.string().nullable(),
  error: problemSchema.nullable(),
  requestedBy: z.string(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type ProdRetrieval = z.infer<typeof prodRetrievalSchema>;

const releaseDetailSchema = releaseSummarySchema.extend({
  baseSha: z.string(),
  baseSource: z.enum(["last_deployed", "picked"]),
  latestCheckRun: checkRunSchema.nullable(),
  manifest: manifestSummarySchema.extend({
    error: problemSchema.nullable(),
    builtAt: z.string().nullable(),
    types: z.array(z.object({ type: z.string(), count: z.number() })),
    unresolvedFiles: z.array(z.object({ path: z.string(), reason: z.string() })),
    unresolvedCount: z.number(),
    sourceApiVersion: z.string().nullable(),
  }),
  /** The latest retrieval of the components from production; null before the first. */
  prodRetrieval: prodRetrievalSchema.nullable(),
  /** The signed-in user's permissions in the release's project. */
  permissions: z.array(z.string()),
});
export type ReleaseDetail = z.infer<typeof releaseDetailSchema>;

const componentSchema = z.object({
  type: z.string(),
  fullName: z.string(),
  change: z.enum(COMPONENT_CHANGES),
  paths: z.array(z.string()),
  /** The component in production, from the latest finished retrieval of this build. */
  prod: z
    .object({
      inProd: z.boolean().nullable(),
      lastModifiedBy: z.string().nullable(),
      lastModifiedAt: z.string().nullable(),
    })
    .nullable(),
});
export type ReleaseComponent = z.infer<typeof componentSchema>;

const releasesPageSchema = z.object({
  releases: z.array(releaseSummarySchema),
  nextCursor: z.string().nullable(),
});
const componentsPageSchema = z.object({
  components: z.array(componentSchema),
  nextCursor: z.string().nullable(),
});

const POLL_MS = 3_000;
const PAGE = 25;

/** True while a worker is still changing the release: a manifest build or a check/deploy job. */
export const isReleaseBusy = (release: Pick<Release, "state" | "manifest">) =>
  release.manifest.status === "building" || isInProgress(release.state);

/** The release page also follows a retrieval from production until it finishes. */
const isDetailBusy = (release: ReleaseDetail) =>
  isReleaseBusy(release) ||
  (release.prodRetrieval !== null && isRetrievalActive(release.prodRetrieval.status));

export const releasesQuery = (filter: { projectId?: string } = {}) =>
  infiniteQueryOptions({
    queryKey: ["releases", "list", filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(PAGE) });
      if (filter.projectId) params.set("projectId", filter.projectId);
      if (pageParam) params.set("cursor", pageParam);
      return apiGet(`/api/v1/releases?${params.toString()}`, releasesPageSchema, signal);
    },
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
    // Re-read while a build on a loaded page is still running.
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) => page.releases.some(isReleaseBusy)) ? POLL_MS : false,
  });

export const releaseQuery = (releaseId: string) =>
  queryOptions({
    queryKey: ["releases", releaseId],
    queryFn: ({ signal }) =>
      apiGet(`/api/v1/releases/${encodeURIComponent(releaseId)}`, releaseDetailSchema, signal),
    retry: false,
    refetchInterval: (query) =>
      query.state.data && isDetailBusy(query.state.data) ? POLL_MS : false,
  });

/**
 * One build's components. The build time and the finished retrieval are in the key, so a new
 * build reads its own list and a finished retrieval adds the production details.
 */
export const releaseComponentsQuery = (
  releaseId: string,
  builtAt: string | null,
  retrievedAt: string | null,
  change: ComponentChange | null,
) =>
  infiniteQueryOptions({
    queryKey: ["releases", releaseId, "components", builtAt, retrievedAt, change],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: "100" });
      if (change) params.set("change", change);
      if (pageParam) params.set("cursor", pageParam);
      return apiGet(
        `/api/v1/releases/${encodeURIComponent(releaseId)}/components?${params.toString()}`,
        componentsPageSchema,
        signal,
      );
    },
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
    staleTime: Infinity,
  });

function cleanBase(baseSha: string): string | undefined {
  const trimmed = baseSha.trim().toLowerCase();
  return trimmed || undefined;
}

export function createRelease(input: {
  projectId: string;
  branch: string;
  baseSha: string;
}): Promise<ReleaseDetail> {
  const branch = input.branch.trim();
  if (!branch) {
    return Promise.reject(
      new ApiError("No branch is entered.", "Enter the release branch, for example release/1.4."),
    );
  }
  return apiPost(
    `/api/v1/projects/${encodeURIComponent(input.projectId)}/releases`,
    releaseDetailSchema,
    {
      branch,
      baseSha: cleanBase(input.baseSha),
    },
  );
}

export function rebuildManifest(releaseId: string, baseSha = ""): Promise<ReleaseDetail> {
  return apiPost(
    `/api/v1/releases/${encodeURIComponent(releaseId)}/manifest`,
    releaseDetailSchema,
    { baseSha: cleanBase(baseSha) },
  );
}

/** Starts retrieving the components from production, or returns the retrieval already running. */
export function retrieveFromProd(releaseId: string): Promise<ProdRetrieval> {
  return apiPost(
    `/api/v1/releases/${encodeURIComponent(releaseId)}/prod-retrievals`,
    prodRetrievalSchema,
    {},
  );
}

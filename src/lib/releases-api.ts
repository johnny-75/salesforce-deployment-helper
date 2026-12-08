import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { CHECK_IDS, RELEASE_STATES, SEVERITIES } from '@/domain/sfdh/types';
import { isInProgress } from '@/domain/sfdh/report';
import { apiGet } from './api-client';

// The contract these schemas expect is written down in docs/web-api-contract.md.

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
  trigger: z.enum(['ui', 'api']).nullish(),
  status: z.string(),
  result: z.enum(['pass', 'fail']).nullish(),
  startedAt: z.string().nullish(),
  finishedAt: z.string().nullish(),
  findings: z.array(findingSchema),
});

const releaseSummarySchema = z.object({
  id: z.string(),
  projectName: z.string().nullish(),
  branch: z.string(),
  commitSha: z.string(),
  state: z.enum(RELEASE_STATES),
  createdBy: z.string(),
  approvedBy: z.string().nullish(),
  updatedAt: z.string().nullish(),
  findingCounts: z.object({ pass: z.number(), warning: z.number(), blocker: z.number() }).nullish(),
});

const releaseDetailSchema = releaseSummarySchema.extend({
  baseSha: z.string().nullish(),
  latestCheckRun: checkRunSchema.nullish(),
});

export type ReleaseSummary = z.infer<typeof releaseSummarySchema>;
export type ReleaseDetail = z.infer<typeof releaseDetailSchema>;
export type CheckRun = z.infer<typeof checkRunSchema>;

const POLL_MS = 5_000;

export const releasesQuery = queryOptions({
  queryKey: ['releases'],
  queryFn: ({ signal }) => apiGet('/api/releases', z.array(releaseSummarySchema), signal),
  retry: false,
});

export const releaseQuery = (releaseId: string) =>
  queryOptions({
    queryKey: ['releases', releaseId],
    queryFn: ({ signal }) => apiGet(`/api/releases/${encodeURIComponent(releaseId)}`, releaseDetailSchema, signal),
    retry: false,
    // Jobs run in workers; keep the page current while one is in flight.
    refetchInterval: (query) => (query.state.data && isInProgress(query.state.data.state) ? POLL_MS : false),
  });

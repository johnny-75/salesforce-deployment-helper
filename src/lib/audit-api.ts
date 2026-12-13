import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { apiGet } from "./api-client";

// Matches GET /v1/audit-events in the API reference (docs site: API reference → Audit log).

const auditEventSchema = z.object({
  id: z.string(),
  occurredAt: z.string(),
  action: z.string(),
  actionLabel: z.string(),
  actor: z.object({
    type: z.enum(["user", "system", "api_token", "operator"]),
    id: z.string().nullable(),
    email: z.string().nullable(),
  }),
  target: z
    .object({ type: z.string(), id: z.string().nullable(), label: z.string().nullable() })
    .nullable(),
  before: z.unknown(),
  after: z.unknown(),
  metadata: z.unknown(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
});

export type AuditEvent = z.infer<typeof auditEventSchema>;

const pageSchema = z.object({
  events: z.array(auditEventSchema),
  nextCursor: z.string().nullable(),
});

const actionsSchema = z.object({
  actions: z.array(z.object({ action: z.string(), label: z.string() })),
});

/** What the filter bar can set. Empty strings mean "any". Dates are YYYY-MM-DD, local time. */
export interface AuditFilters {
  action: string;
  actorEmail: string;
  from: string;
  to: string;
}

export const EMPTY_FILTERS: AuditFilters = { action: "", actorEmail: "", from: "", to: "" };

/** Query string for the API. `to` is inclusive in the UI, so it is sent as the next midnight. */
export function filterParams(filters: AuditFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.action) params.set("action", filters.action);
  if (filters.actorEmail.trim()) params.set("actorEmail", filters.actorEmail.trim());
  if (filters.from) params.set("from", new Date(`${filters.from}T00:00:00`).toISOString());
  if (filters.to) {
    const end = new Date(`${filters.to}T00:00:00`);
    end.setDate(end.getDate() + 1);
    params.set("to", end.toISOString());
  }
  return params;
}

export function exportUrl(filters: AuditFilters, format: "csv" | "json"): string {
  const params = filterParams(filters);
  params.set("format", format);
  return `/api/v1/audit-events/export?${params.toString()}`;
}

export const auditActionsQuery = queryOptions({
  queryKey: ["audit-actions"],
  queryFn: ({ signal }) => apiGet("/api/v1/audit-events/actions", actionsSchema, signal),
  staleTime: Infinity,
  retry: false,
});

export const auditEventsQuery = (filters: AuditFilters) =>
  infiniteQueryOptions({
    queryKey: ["audit-events", filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = filterParams(filters);
      params.set("limit", "50");
      if (pageParam) params.set("cursor", pageParam);
      return apiGet(`/api/v1/audit-events?${params.toString()}`, pageSchema, signal);
    },
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });

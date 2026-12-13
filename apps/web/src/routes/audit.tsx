import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { AppHeader } from "@/components/app-header";
import { formatDateTime } from "@/components/releases/labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  type AuditEvent,
  type AuditFilters,
  auditActionsQuery,
  auditEventsQuery,
  EMPTY_FILTERS,
  exportUrl,
} from "@/lib/audit-api";

export const Route = createFileRoute("/audit")({
  head: () => ({
    meta: [
      { title: "Audit log · Salesforce Prod Deployment Helper" },
      {
        name: "description",
        content:
          "Who did what in this workspace, and when: sign-ins, user changes and connections.",
      },
    ],
  }),
  component: AuditPage,
});

const selectClass =
  "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function AuditPage() {
  // The form edits a draft; the list only reloads when the user applies it.
  const [draft, setDraft] = useState<AuditFilters>(EMPTY_FILTERS);
  const [filters, setFilters] = useState<AuditFilters>(EMPTY_FILTERS);
  const actions = useQuery(auditActionsQuery);
  const events = useInfiniteQuery(auditEventsQuery(filters));

  const apply = (e: FormEvent) => {
    e.preventDefault();
    setFilters(draft);
  };
  const clear = () => {
    setDraft(EMPTY_FILTERS);
    setFilters(EMPTY_FILTERS);
  };
  const rows = events.data?.pages.flatMap((page) => page.events) ?? [];

  return (
    <div className="min-h-screen">
      <AppHeader />
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-semibold">Audit log</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Every sign-in and every change to users and connections in this workspace. Entries
              can't be edited or deleted.
            </p>
          </div>
          <div className="flex gap-2">
            <Button asChild variant="outline" size="sm">
              <a href={exportUrl(filters, "csv")} download>
                <Download aria-hidden="true" /> Export CSV
              </a>
            </Button>
            <Button asChild variant="outline" size="sm">
              <a href={exportUrl(filters, "json")} download>
                <Download aria-hidden="true" /> Export JSON
              </a>
            </Button>
          </div>
        </div>

        <form
          onSubmit={apply}
          aria-label="Filter the audit log"
          className="mt-6 grid gap-4 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-5"
        >
          <div className="space-y-1.5 lg:col-span-2">
            <Label htmlFor="audit-action">Action</Label>
            <select
              id="audit-action"
              className={selectClass}
              value={draft.action}
              onChange={(e) => setDraft({ ...draft, action: e.target.value })}
            >
              <option value="">All actions</option>
              {actions.data?.actions.map((a) => (
                <option key={a.action} value={a.action}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="audit-actor">Who (email)</Label>
            <Input
              id="audit-actor"
              placeholder="jane@"
              value={draft.actorEmail}
              onChange={(e) => setDraft({ ...draft, actorEmail: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="audit-from">From</Label>
            <Input
              id="audit-from"
              type="date"
              value={draft.from}
              onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="audit-to">To</Label>
            <Input
              id="audit-to"
              type="date"
              value={draft.to}
              onChange={(e) => setDraft({ ...draft, to: e.target.value })}
            />
          </div>
          <div className="flex gap-2 sm:col-span-2 lg:col-span-5">
            <Button type="submit" size="sm">
              Apply filters
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={clear}>
              Clear
            </Button>
          </div>
        </form>

        <div className="mt-6">
          {events.isPending ? (
            <div className="space-y-3" role="status" aria-label="Loading the audit log">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : events.isError ? (
            <ApiErrorPanel
              error={events.error}
              onRetry={() => void events.refetch()}
              retrying={events.isFetching}
            />
          ) : rows.length === 0 ? (
            <div className="rounded-lg border border-dashed p-10 text-center">
              <p className="font-medium">No events match</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Clear the filters or widen the dates to see more.
              </p>
            </div>
          ) : (
            <>
              <AuditTable events={rows} />
              {events.hasNextPage && (
                <div className="mt-4 flex justify-center">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void events.fetchNextPage()}
                    disabled={events.isFetchingNextPage}
                  >
                    {events.isFetchingNextPage ? "Loading…" : "Load older events"}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}

function actorName(event: AuditEvent): string {
  if (event.actor.type === "system") return "System";
  if (event.actor.type === "api_token") return `API token ${event.actor.id ?? ""}`.trim();
  return event.actor.email ?? "Unknown user";
}

function AuditTable({ events }: { events: AuditEvent[] }) {
  return (
    <div className="rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>When</TableHead>
            <TableHead>Who</TableHead>
            <TableHead>What</TableHead>
            <TableHead>Details</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.map((event) => (
            <TableRow key={event.id} className="align-top">
              <TableCell className="whitespace-nowrap text-muted-foreground">
                <time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time>
              </TableCell>
              <TableCell className="break-all">{actorName(event)}</TableCell>
              <TableCell>
                <div className="font-medium">{event.actionLabel}</div>
                {event.target?.label && (
                  <div className="mt-0.5 break-all text-xs text-muted-foreground">
                    {event.target.label}
                  </div>
                )}
              </TableCell>
              <TableCell>
                <EventDetails event={event} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function hasContent(value: unknown): boolean {
  return value !== null && value !== undefined && JSON.stringify(value) !== "{}";
}

function EventDetails({ event }: { event: AuditEvent }) {
  const parts: [string, unknown][] = [
    ["Before", event.before],
    ["After", event.after],
    ["Details", event.metadata],
  ];
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Show</summary>
      <dl className="mt-2 space-y-2">
        {parts
          .filter(([, value]) => hasContent(value))
          .map(([label, value]) => (
            <div key={label}>
              <dt className="font-medium">{label}</dt>
              <dd>
                <pre className="mt-0.5 max-w-xs overflow-x-auto whitespace-pre-wrap break-all rounded bg-muted p-2 font-mono">
                  {JSON.stringify(value, null, 2)}
                </pre>
              </dd>
            </div>
          ))}
        <div>
          <dt className="font-medium">Request</dt>
          <dd className="break-all text-muted-foreground">
            IP {event.ip ?? "unknown"} · request {event.requestId ?? "none"}
            {event.userAgent && <div className="mt-0.5">{event.userAgent}</div>}
          </dd>
        </div>
      </dl>
    </details>
  );
}

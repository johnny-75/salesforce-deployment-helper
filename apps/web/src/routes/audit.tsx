import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { type FormEvent, useState } from "react";
import { QueryState } from "@/components/feedback/query-state";
import { Field } from "@/components/forms/field";
import { NativeSelect } from "@/components/forms/native-select";
import { EmptyState, Page, Panel } from "@/components/layout/page";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import { pageHead } from "@/lib/page-head";
import { StackedCell, StackedTable } from "@/components/layout/stacked-table";

export const Route = createFileRoute("/audit")({
  head: pageHead("Audit log", {
    description:
      "Who did what in this workspace, and when: sign-ins, user changes and connections.",
  }),
  component: AuditPage,
});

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
    <Page
      title="Audit log"
      description="Every sign-in and every change to users and connections in this workspace. Entries can't be edited or deleted."
      actions={
        <>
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
        </>
      }
    >
      <form
        onSubmit={apply}
        aria-label="Filter the audit log"
        className="grid items-end gap-4 rounded-xl border bg-card p-5 shadow-xs sm:grid-cols-2 xl:grid-cols-[2fr_2fr_1fr_1fr_auto]"
      >
        <Field label="Action" id="audit-action">
          {(props) => (
            <NativeSelect
              {...props}
              value={draft.action}
              onChange={(e) => setDraft({ ...draft, action: e.target.value })}
            >
              <option value="">All actions</option>
              {actions.data?.actions.map((a) => (
                <option key={a.action} value={a.action}>
                  {a.label}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label="Who (email)" id="audit-actor">
          {(props) => (
            <Input
              {...props}
              placeholder="jane@"
              value={draft.actorEmail}
              onChange={(e) => setDraft({ ...draft, actorEmail: e.target.value })}
            />
          )}
        </Field>
        <Field label="From" id="audit-from">
          {(props) => (
            <Input
              {...props}
              type="date"
              value={draft.from}
              onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            />
          )}
        </Field>
        <Field label="To" id="audit-to">
          {(props) => (
            <Input
              {...props}
              type="date"
              value={draft.to}
              onChange={(e) => setDraft({ ...draft, to: e.target.value })}
            />
          )}
        </Field>
        <div className="flex gap-2 sm:col-span-2 xl:col-span-1">
          <Button type="submit">Apply filters</Button>
          <Button type="button" variant="ghost" onClick={clear}>
            Clear
          </Button>
        </div>
      </form>

      <div>
        <QueryState
          query={events}
          loading="Loading the audit log"
          rows={3}
          isEmpty={() => rows.length === 0}
          empty={
            <EmptyState title="No events match">
              Clear the filters or widen the dates to see more.
            </EmptyState>
          }
        >
          {() => (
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
        </QueryState>
      </div>
    </Page>
  );
}

function actorName(event: AuditEvent): string {
  if (event.actor.type === "system") return "System";
  if (event.actor.type === "api_token") return `API token ${event.actor.id ?? ""}`.trim();
  if (event.actor.type === "operator")
    return `Platform operator${event.actor.email ? ` ${event.actor.email}` : ""}`;
  return event.actor.email ?? "Unknown user";
}

function AuditTable({ events }: { events: AuditEvent[] }) {
  return (
    <Panel flush aria-label="Events">
      <StackedTable>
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
              <StackedCell className="whitespace-nowrap text-muted-foreground">
                <time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time>
              </StackedCell>
              <StackedCell label="Who" className="break-all">
                {actorName(event)}
              </StackedCell>
              <StackedCell label="What">
                <div className="font-medium">{event.actionLabel}</div>
                {event.target?.label && (
                  <div className="mt-0.5 break-all text-xs text-muted-foreground">
                    {event.target.label}
                  </div>
                )}
              </StackedCell>
              <StackedCell label="Details">
                <EventDetails event={event} />
              </StackedCell>
            </TableRow>
          ))}
        </TableBody>
      </StackedTable>
    </Panel>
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
                <pre className="mt-0.5 max-w-xl overflow-x-auto whitespace-pre-wrap break-all rounded bg-muted p-2 font-mono">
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

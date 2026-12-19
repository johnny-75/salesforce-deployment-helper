import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { QueryState } from "@/components/feedback/query-state";
import { EmptyState, Page, Panel } from "@/components/layout/page";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { operatorAuditQuery, type OperatorAuditEvent } from "@/lib/operator-api";
import { pageHead } from "@/lib/page-head";
import { StackedCell, StackedTable } from "@/components/layout/stacked-table";

export const Route = createFileRoute("/operator/audit")({
  head: pageHead("Operator audit log", { operator: true }),
  component: OperatorAuditPage,
});

function OperatorAuditPage() {
  const events = useInfiniteQuery(operatorAuditQuery);
  const rows = events.data?.pages.flatMap((page) => page.events) ?? [];
  return (
    <Page
      title="Operator audit log"
      description="What operators did across all workspaces: sign-ins, workspaces created, invitations sent again and emergency recoveries. Entries can't be edited or deleted."
    >
      <QueryState
        query={events}
        loading="Loading the operator audit log"
        rows={3}
        isEmpty={() => rows.length === 0}
        empty={
          <EmptyState title="No events yet">
            Operator actions appear here as they happen.
          </EmptyState>
        }
      >
        {() => (
          <>
            <Panel flush aria-label="Events">
              <StackedTable>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Operator</TableHead>
                    <TableHead>What</TableHead>
                    <TableHead>Details</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((event) => (
                    <EventRow key={event.id} event={event} />
                  ))}
                </TableBody>
              </StackedTable>
            </Panel>
            {events.hasNextPage && (
              <div className="flex justify-center">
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
    </Page>
  );
}

function EventRow({ event }: { event: OperatorAuditEvent }) {
  const hasDetails =
    event.metadata !== null &&
    event.metadata !== undefined &&
    JSON.stringify(event.metadata) !== "{}";
  return (
    <TableRow className="align-top">
      <TableCell className="whitespace-nowrap text-muted-foreground">
        <time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time>
      </TableCell>
      <TableCell className="break-all">
        {event.operator.email ?? "Server command"}
        {event.operator.email && !event.operator.id && (
          <div className="text-xs text-muted-foreground">Not a signed-in operator</div>
        )}
      </TableCell>
      <TableCell>
        <div className="font-medium">{event.label}</div>
        {event.target?.label && (
          <div className="mt-0.5 break-all text-xs text-muted-foreground">
            {event.target.type === "tenant" ? "Workspace" : "Operator"} {event.target.label}
          </div>
        )}
      </TableCell>
      <TableCell>
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
            Show
          </summary>
          <dl className="mt-2 space-y-2">
            {hasDetails && (
              <div>
                <dt className="font-medium">Details</dt>
                <dd>
                  <pre className="mt-0.5 max-w-xl overflow-x-auto whitespace-pre-wrap break-all rounded bg-muted p-2 font-mono">
                    {JSON.stringify(event.metadata, null, 2)}
                  </pre>
                </dd>
              </div>
            )}
            <div>
              <dt className="font-medium">Request</dt>
              <dd className="break-all text-muted-foreground">
                IP {event.ip ?? "unknown"} · request {event.requestId ?? "none"}
                {event.userAgent && <div className="mt-0.5">{event.userAgent}</div>}
              </dd>
            </div>
          </dl>
        </details>
      </TableCell>
    </TableRow>
  );
}

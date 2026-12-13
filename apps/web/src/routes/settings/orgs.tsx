import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Cloud, CloudCog, FlaskConical, RefreshCw, TriangleAlert } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { ConnectOrgForm } from "@/components/connections/connect-org-form";
import { ExplainedNotice } from "@/components/connections/explained-notice";
import { OrgSummary } from "@/components/connections/org-card";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  callbackError,
  callbackSearchSchema,
  canManageConnections,
  checkOrgAgain,
  orgConnectionsQuery,
  orgLabel,
  stillWaiting,
  type OrgConnection,
  type PendingRefresh,
} from "@/lib/connections-api";
import { meQuery } from "@/lib/password-reset-api";

export const Route = createFileRoute("/settings/orgs")({
  validateSearch: (search) => callbackSearchSchema.parse(search),
  head: () => ({ meta: [{ title: "Salesforce orgs · Salesforce Prod Deployment Helper" }] }),
  component: OrgsPage,
});

function OrgsPage() {
  const search = Route.useSearch();
  const me = useQuery(meQuery);
  const manage = canManageConnections(me.data?.permissions ?? []);
  const [pending, setPending] = useState<PendingRefresh[]>([]);
  const orgs = useQuery({
    ...orgConnectionsQuery,
    refetchInterval: (query) =>
      pending.length ||
      query.state.data?.connections.some((connection) => connection.status === "checking")
        ? 2000
        : false,
  });
  const list = orgs.data?.connections ?? [];
  useEffect(() => {
    if (!pending.length || !orgs.data) return;
    const remaining = pending.filter((check) =>
      stillWaiting(
        check,
        orgs.data.connections.find((org) => org.id === check.id)?.lastCheckedAt,
        Date.now(),
      ),
    );
    if (remaining.length !== pending.length) setPending(remaining);
  }, [orgs.data, orgs.dataUpdatedAt, pending]);

  const failure = callbackError(search, "Salesforce");
  const added = list.find((org) => org.id === search.orgConnectionId);
  const attention = list.filter((org) => org.status === "error" || org.warning).length;
  return (
    <Page
      title="Salesforce orgs"
      description="The production orgs and sandboxes this workspace can check and deploy to. Projects pick from these."
    >
      <StatGrid>
        <StatCard
          label="Production orgs"
          value={list.filter((org) => org.orgType === "production").length}
          icon={Cloud}
        />
        <StatCard
          label="Sandboxes"
          value={list.filter((org) => org.orgType === "sandbox").length}
          icon={FlaskConical}
        />
        <StatCard
          label="Need attention"
          value={attention}
          icon={TriangleAlert}
          tone={attention ? "warning" : "success"}
          hint={attention ? "Missing permissions or a failed check" : "All checks passed"}
        />
        <StatCard
          label="Being checked"
          value={list.filter((org) => org.status === "checking").length}
          icon={CloudCog}
        />
      </StatGrid>
      {failure && (
        <ExplainedNotice
          tone="danger"
          title="The org was not connected"
          cause={failure.reason}
          fix={failure.nextStep}
        />
      )}
      {added && (
        <p role="status" className="text-sm text-success">
          {orgLabel(added)} is connected.{" "}
          {added.status === "checking" ? "We are checking it now; this takes a few seconds." : ""}
        </p>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel title="Connected orgs" description="Production orgs first, then sandboxes.">
          {orgs.isPending ? (
            <div className="space-y-3" role="status" aria-label="Loading orgs">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          ) : orgs.isError ? (
            <ApiErrorPanel
              error={orgs.error}
              onRetry={() => void orgs.refetch()}
              retrying={orgs.isFetching}
            />
          ) : list.length === 0 ? (
            <EmptyState title="No org is connected yet.">
              {manage
                ? "Connect your production org and at least one sandbox to set up a project."
                : "Ask a workspace admin to connect your production org and a sandbox."}
            </EmptyState>
          ) : (
            <ul className="divide-y">
              {list.map((org) => (
                <OrgRow
                  key={org.id}
                  org={org}
                  manage={manage}
                  waiting={pending.some((check) => check.id === org.id)}
                  onQueued={(check) =>
                    setPending((current) => [
                      ...current.filter((existing) => existing.id !== check.id),
                      check,
                    ])
                  }
                />
              ))}
            </ul>
          )}
        </Panel>
        <Panel
          title="Connect an org"
          description="Uses Salesforce's own sign-in with the api and refresh_token scopes only."
        >
          {manage ? (
            <ConnectOrgForm />
          ) : (
            <p className="text-sm text-muted-foreground">
              Only workspace admins can connect orgs. You can see the orgs that are connected and
              how their last check went.
            </p>
          )}
        </Panel>
      </div>
    </Page>
  );
}

function OrgRow({
  org,
  manage,
  waiting,
  onQueued,
}: {
  org: OrgConnection;
  manage: boolean;
  waiting: boolean;
  onQueued: (check: PendingRefresh) => void;
}) {
  const client = useQueryClient();
  const check = useMutation({
    mutationFn: () => checkOrgAgain(org.id),
    onSuccess: () => {
      onQueued({ id: org.id, previous: org.lastCheckedAt, until: Date.now() + 60000 });
      void client.invalidateQueries({ queryKey: ["org-connections"] });
    },
  });
  const busy = check.isPending || waiting || org.status === "checking";
  return (
    <li className="flex flex-wrap items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-80 space-y-3">
        <OrgSummary org={org} />
        {check.isError && (
          <ApiErrorPanel
            error={check.error}
            onRetry={() => check.mutate()}
            retrying={check.isPending}
          />
        )}
      </div>
      {manage && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => check.mutate()}
          aria-label={`Check ${orgLabel(org)} again`}
        >
          <RefreshCw className={busy ? "animate-spin" : undefined} />
          {busy ? "Checking…" : "Check again"}
        </Button>
      )}
    </li>
  );
}

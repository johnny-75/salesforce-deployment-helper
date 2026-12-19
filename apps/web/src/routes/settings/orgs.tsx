import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Cloud, CloudCog, FlaskConical, RefreshCw, TriangleAlert } from "lucide-react";
import { ConnectOrgForm } from "@/components/connections/connect-org-form";
import { OrgSummary } from "@/components/connections/org-card";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { ExplainedNotice } from "@/components/feedback/explained-notice";
import { QueryState } from "@/components/feedback/query-state";
import { SuccessNotice } from "@/components/feedback/success-notice";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { Button } from "@/components/ui/button";
import { usePermission } from "@/hooks/use-permission";
import { useTrackedRefresh } from "@/hooks/use-tracked-refresh";
import {
  callbackError,
  callbackSearchSchema,
  canManageConnections,
  checkOrgAgain,
  orgConnectionsQuery,
  orgLabel,
  type OrgConnection,
} from "@/lib/connections-api";
import { pageHead } from "@/lib/page-head";

export const Route = createFileRoute("/settings/orgs")({
  validateSearch: (search) => callbackSearchSchema.parse(search),
  head: pageHead("Salesforce orgs"),
  component: OrgsPage,
});

function OrgsPage() {
  const search = Route.useSearch();
  const manage = usePermission(canManageConnections);
  const {
    query: orgs,
    track,
    isWaiting,
  } = useTrackedRefresh({
    query: orgConnectionsQuery,
    items: (data) => data.connections,
    stamp: (org) => org.lastCheckedAt,
    pollWhile: (data) => data.connections.some((org) => org.status === "checking"),
  });
  const list = orgs.data?.connections ?? [];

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
        <SuccessNotice>
          {orgLabel(added)} is connected.{" "}
          {added.status === "checking" ? "We are checking it now; this takes a few seconds." : ""}
        </SuccessNotice>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel title="Connected orgs" description="Production orgs first, then sandboxes.">
          <QueryState
            query={orgs}
            loading="Loading orgs"
            rowHeight="h-20"
            isEmpty={(data) => data.connections.length === 0}
            empty={
              <EmptyState title="No org is connected yet.">
                {manage
                  ? "Connect your production org and at least one sandbox to set up a project."
                  : "Ask a workspace admin to connect your production org and a sandbox."}
              </EmptyState>
            }
          >
            {(data) => (
              <ul className="divide-y">
                {data.connections.map((org) => (
                  <OrgRow
                    key={org.id}
                    org={org}
                    manage={manage}
                    waiting={isWaiting(org.id)}
                    onQueued={() => track(org)}
                  />
                ))}
              </ul>
            )}
          </QueryState>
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
  onQueued: () => void;
}) {
  const client = useQueryClient();
  const check = useMutation({
    mutationFn: () => checkOrgAgain(org.id),
    onSuccess: () => {
      onQueued();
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

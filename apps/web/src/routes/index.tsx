import { createFileRoute, Link } from "@tanstack/react-router";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowRight,
  CircleAlert,
  KeyRound,
  Loader,
  RefreshCw,
  Rocket,
  TriangleAlert,
} from "lucide-react";
import { z } from "zod";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { StateBadge } from "@/components/releases/badges";
import { formatDateTime, shortSha } from "@/components/releases/labels";
import { Button } from "@/components/ui/button";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet } from "@/lib/api-client";
import { recoveryCodesAreLow } from "@/lib/mfa-api";
import { meQuery } from "@/lib/password-reset-api";
import { isInProgress } from "@/lib/release-report";
import { releasesQuery } from "@/lib/releases-api";
import { canManageUsers } from "@/lib/users-api";

const healthOptions = queryOptions({
  queryKey: ["health"],
  queryFn: ({ signal }) => apiGet("/api/health", z.object({ status: z.string() }), signal),
  staleTime: 30_000,
  retry: false,
});

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Salesforce Prod Deployment Helper" },
      { name: "description", content: "Salesforce Prod Deployment Helper application status." },
      { property: "og:title", content: "Salesforce Prod Deployment Helper" },
      {
        property: "og:description",
        content: "Salesforce Prod Deployment Helper application status.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

const RECENT = 6;

function Index() {
  const health = useQuery(healthOptions);
  const me = useQuery(meQuery);
  const releases = useQuery(releasesQuery);
  const list = releases.data ?? [];
  const blocked = list.filter((release) => (release.findingCounts?.blocker ?? 0) > 0).length;
  const running = list.filter((release) => isInProgress(release.state)).length;
  const count = (value: number) => (releases.isSuccess ? value : "—");
  const recent = [...list]
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .slice(0, RECENT);
  const user = me.data?.user;
  const usesAuthenticator = user?.hasPassword && user.mfaEnabled;
  const remaining = me.data?.recoveryCodesRemaining ?? 0;
  const apiStatus = health.isFetching
    ? "checking…"
    : health.isError
      ? "unreachable"
      : health.data?.status;

  return (
    <Page
      title={user?.name ? `Welcome, ${user.name}` : "Overview"}
      description={
        me.data
          ? `Salesforce Prod Deployment Helper · ${me.data.tenant.name}`
          : "Salesforce Prod Deployment Helper"
      }
      actions={
        <Button asChild>
          <Link to="/releases">
            View releases <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
      }
    >
      <StatGrid>
        <StatCard label="Releases" value={count(list.length)} icon={Rocket} />
        <StatCard
          label="Blocked"
          value={count(blocked)}
          hint="Have unresolved blockers"
          icon={CircleAlert}
          tone={blocked > 0 ? "danger" : "default"}
        />
        <StatCard
          label="In progress"
          value={count(running)}
          hint="Checking, backing up or deploying"
          icon={Loader}
          tone="warning"
        />
        <div role="status" aria-live="polite" className="relative">
          <StatCard
            label="API status:"
            value={
              <StatusIndicator
                tone={
                  health.isFetching
                    ? "warning"
                    : health.isError
                      ? "danger"
                      : apiStatus === "ok"
                        ? "success"
                        : "neutral"
                }
              >
                {apiStatus ?? "Unknown"}
              </StatusIndicator>
            }
            icon={Activity}
            tone={
              health.isFetching
                ? "warning"
                : health.isError
                  ? "danger"
                  : apiStatus === "ok"
                    ? "success"
                    : "default"
            }
          />
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-3 top-3"
            title="Check API status"
            aria-label="Check API status"
            disabled={health.isFetching}
            onClick={() => void health.refetch()}
          >
            <RefreshCw className={health.isFetching ? "animate-spin" : ""} />
          </Button>
        </div>
      </StatGrid>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel
          title="Recent releases"
          description="The latest activity across your releases."
          flush={releases.isSuccess && recent.length > 0}
          action={
            <Button asChild variant="ghost" size="sm">
              <Link to="/releases">
                All releases <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
          }
        >
          {releases.isPending ? (
            <div className="space-y-3" role="status" aria-label="Loading releases">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : releases.isError ? (
            <ApiErrorPanel
              error={releases.error}
              onRetry={() => void releases.refetch()}
              retrying={releases.isFetching}
            />
          ) : recent.length === 0 ? (
            <EmptyState title="No releases yet">
              Create a release from a branch to run its checks; it will show up here.
            </EmptyState>
          ) : (
            <ul className="divide-y">
              {recent.map((release) => (
                <li key={release.id}>
                  <Link
                    to="/releases/$releaseId"
                    params={{ releaseId: release.id }}
                    className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 transition-colors hover:bg-muted/60"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{release.branch}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {release.projectName ? `${release.projectName} · ` : ""}
                        <span className="font-mono">{shortSha(release.commitSha)}</span>
                        {release.updatedAt ? ` · ${formatDateTime(release.updatedAt)}` : ""}
                      </span>
                    </span>
                    <StateBadge state={release.state} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-1">
          {me.data && (
            <Panel
              title="Your account"
              action={
                <Button asChild variant="ghost" size="sm">
                  <Link to="/security">
                    Security <ArrowRight aria-hidden="true" />
                  </Link>
                </Button>
              }
            >
              <p className="break-all font-medium">{me.data.user.email}</p>
              <p className="text-sm capitalize text-muted-foreground">
                {me.data.user.role.replace("_", " ")} · {me.data.tenant.name}
              </p>
              {usesAuthenticator && (
                <p
                  className={
                    recoveryCodesAreLow(remaining)
                      ? "mt-4 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm"
                      : "mt-4 flex items-start gap-2 rounded-lg bg-muted p-3 text-sm"
                  }
                >
                  {recoveryCodesAreLow(remaining) ? (
                    <TriangleAlert size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
                  ) : (
                    <KeyRound size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
                  )}
                  <span>
                    {remaining} of 10 recovery {remaining === 1 ? "code" : "codes"} left
                    {recoveryCodesAreLow(remaining) ? ". Generate a new set soon." : "."}
                  </span>
                </p>
              )}
            </Panel>
          )}
          <Panel title="Shortcuts">
            <ul className="-m-2 text-sm">
              {[
                { to: "/audit", label: "Review the audit log", show: true },
                { to: "/users", label: "See who has access", show: true },
                {
                  to: "/settings/sso",
                  label: "Manage single sign-on",
                  show: canManageUsers(me.data?.permissions ?? []),
                },
              ]
                .filter((item) => item.show)
                .map((item) => (
                  <li key={item.to}>
                    <Link
                      to={item.to}
                      className="flex items-center justify-between gap-3 rounded-lg p-2 hover:bg-muted"
                    >
                      {item.label}
                      <ArrowRight size={14} aria-hidden="true" className="text-muted-foreground" />
                    </Link>
                  </li>
                ))}
            </ul>
          </Panel>
        </div>
      </div>
    </Page>
  );
}

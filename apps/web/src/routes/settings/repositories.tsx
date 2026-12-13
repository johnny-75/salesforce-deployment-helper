import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ExternalLink, FolderGit2, Github, Lock, RefreshCw, TriangleAlert } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { ExplainedNotice } from "@/components/connections/explained-notice";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { formatDateTime } from "@/components/releases/labels";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusIndicator } from "@/components/ui/status-indicator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  callbackError,
  callbackSearchSchema,
  canManageConnections,
  installationStatus,
  installationsQuery,
  repositoriesQuery,
  startGithubInstall,
  stillWaiting,
  syncInstallation,
  type GitInstallation,
  type PendingRefresh,
} from "@/lib/connections-api";
import { meQuery } from "@/lib/password-reset-api";

export const Route = createFileRoute("/settings/repositories")({
  validateSearch: (search) => callbackSearchSchema.parse(search),
  head: () => ({ meta: [{ title: "Repositories · Salesforce Prod Deployment Helper" }] }),
  component: RepositoriesPage,
});

function RepositoriesPage() {
  const search = Route.useSearch();
  const me = useQuery(meQuery);
  const manage = canManageConnections(me.data?.permissions ?? []);
  const client = useQueryClient();
  const [pending, setPending] = useState<PendingRefresh[]>([]);
  const installations = useQuery({
    ...installationsQuery,
    refetchInterval: (query) =>
      pending.length ||
      query.state.data?.installations.some(
        (installation) =>
          installation.id === search.gitInstallationId && !installation.lastSyncedAt,
      )
        ? 2000
        : false,
  });
  const repositories = useQuery(repositoriesQuery);
  const installs = installations.data?.installations ?? [];
  const repos = repositories.data?.repositories ?? [];
  const syncedAt = installs.map((installation) => installation.lastSyncedAt).join();
  useEffect(() => {
    // A finished sync may have added, renamed or disabled repositories.
    void client.invalidateQueries({ queryKey: ["repo-connections"] });
  }, [client, syncedAt]);
  useEffect(() => {
    if (!pending.length || !installations.data) return;
    const remaining = pending.filter((sync) =>
      stillWaiting(
        sync,
        installations.data.installations.find((installation) => installation.id === sync.id)
          ?.lastSyncedAt,
        Date.now(),
      ),
    );
    if (remaining.length !== pending.length) setPending(remaining);
  }, [installations.data, installations.dataUpdatedAt, pending]);

  const install = useMutation({
    mutationFn: () => startGithubInstall(),
    gcTime: 0,
    onSuccess: ({ installUrl }) => window.location.assign(installUrl),
  });
  const leaving = install.isPending || install.isSuccess;
  const failure = callbackError(search, "GitHub");
  const added = installs.find((installation) => installation.id === search.gitInstallationId);
  const selectable = repos.filter((repository) => repository.selectable).length;
  const error = installations.error ?? repositories.error;
  return (
    <Page
      title="Repositories"
      description="The GitHub repositories this workspace may read. The GitHub App is installed on chosen repositories only, so it cannot read the rest of your code."
      actions={
        manage && (
          <Button onClick={() => install.mutate()} disabled={leaving}>
            <Github />
            {leaving ? "Opening GitHub…" : "Install GitHub App"}
          </Button>
        )
      }
    >
      <StatGrid>
        <StatCard label="Installations" value={installs.length} icon={Github} />
        <StatCard
          label="Selectable repositories"
          value={selectable}
          icon={FolderGit2}
          tone="success"
          hint="Projects can use these"
        />
        <StatCard
          label="Disabled repositories"
          value={repos.length - selectable}
          icon={TriangleAlert}
          tone={repos.length - selectable ? "warning" : "default"}
          hint="Removed on GitHub, or the app is not active"
        />
        <StatCard
          label="Private"
          value={repos.filter((repository) => repository.private).length}
          icon={Lock}
        />
      </StatGrid>
      {install.isError && (
        <ApiErrorPanel
          error={install.error}
          onRetry={() => install.mutate()}
          retrying={install.isPending}
        />
      )}
      {failure && (
        <ExplainedNotice
          tone="danger"
          title="The GitHub App was not installed"
          cause={failure.reason}
          fix={failure.nextStep}
        />
      )}
      {added && (
        <p role="status" className="text-sm text-success">
          The GitHub App is installed on {added.accountLogin}.{" "}
          {added.lastSyncedAt ? "" : "We are listing its repositories now."}
        </p>
      )}
      {search.updated === "github" && (
        <p role="status" className="text-sm text-success">
          The repository selection was changed on GitHub and is up to date here.
        </p>
      )}
      {error ? (
        <ApiErrorPanel
          error={error}
          onRetry={() => void (installations.isError ? installations : repositories).refetch()}
          retrying={installations.isFetching || repositories.isFetching}
        />
      ) : installations.isPending || repositories.isPending ? (
        <div className="space-y-3" role="status" aria-label="Loading repositories">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : installs.length === 0 ? (
        <EmptyState title="The GitHub App is not installed yet.">
          {manage
            ? 'Install it and choose "Only select repositories" on GitHub, so the app can read just the repositories you pick.'
            : "Ask a workspace admin to install the GitHub App on the repositories your projects need."}
        </EmptyState>
      ) : (
        <div className="grid items-start gap-6 xl:grid-cols-[24rem_minmax(0,1fr)]">
          <div className="space-y-6">
            {installs.map((installation) => (
              <InstallationPanel
                key={installation.id}
                installation={installation}
                manage={manage}
                waiting={pending.some((sync) => sync.id === installation.id)}
                onQueued={(sync) =>
                  setPending((current) => [
                    ...current.filter((existing) => existing.id !== sync.id),
                    sync,
                  ])
                }
              />
            ))}
          </div>
          <Panel
            title="Repositories"
            description="Only selectable repositories can be picked for a project."
            flush
          >
            {repos.length === 0 ? (
              <p className="p-5 text-sm text-muted-foreground">
                No repository has been listed yet. If you just installed the app, this takes a few
                seconds.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Repository</TableHead>
                    <TableHead>Default branch</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {repos.map((repository) => (
                    <TableRow key={repository.id}>
                      <TableCell>
                        <a
                          href={repository.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 font-medium underline-offset-4 hover:underline"
                        >
                          {repository.private && (
                            <Lock
                              size={14}
                              aria-label="Private"
                              className="text-muted-foreground"
                            />
                          )}
                          <span className="break-all">{repository.fullName}</span>
                        </a>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {repository.defaultBranch ?? "Known after the next sync"}
                      </TableCell>
                      <TableCell>
                        <StatusIndicator tone={repository.selectable ? "success" : "danger"}>
                          {repository.selectable
                            ? "Selectable"
                            : (repository.disabledReasonText ??
                              "Not selectable: its installation is not active.")}
                        </StatusIndicator>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Panel>
        </div>
      )}
    </Page>
  );
}

function InstallationPanel({
  installation,
  manage,
  waiting,
  onQueued,
}: {
  installation: GitInstallation;
  manage: boolean;
  waiting: boolean;
  onQueued: (sync: PendingRefresh) => void;
}) {
  const client = useQueryClient();
  const status = installationStatus(installation);
  const sync = useMutation({
    mutationFn: () => syncInstallation(installation.id),
    onSuccess: () => {
      onQueued({
        id: installation.id,
        previous: installation.lastSyncedAt,
        until: Date.now() + 60000,
      });
      void client.invalidateQueries({ queryKey: ["git-installations"] });
    },
  });
  const busy = sync.isPending || waiting;
  return (
    <Panel
      title={installation.accountLogin}
      description={`GitHub ${installation.accountType.toLowerCase()} · ${
        installation.repositorySelection === "all" ? "All repositories" : "Selected repositories"
      }`}
    >
      <div className="space-y-3 text-sm">
        <StatusIndicator tone={status.tone}>{status.label}</StatusIndicator>
        <p className="text-muted-foreground">
          {installation.activeRepositoryCount} active{" "}
          {installation.activeRepositoryCount === 1 ? "repository" : "repositories"} · Last synced{" "}
          {formatDateTime(installation.lastSyncedAt) ?? "not yet"}
        </p>
        {installation.warning && (
          <ExplainedNotice
            tone="warning"
            cause={installation.warning.cause}
            fix={installation.warning.fix}
          >
            {installation.missingPermissions.length > 0 && (
              <p className="font-mono text-xs">{installation.missingPermissions.join(", ")}</p>
            )}
          </ExplainedNotice>
        )}
        {installation.lastError && (
          <ExplainedNotice
            tone="danger"
            cause={installation.lastError.cause}
            fix={installation.lastError.fix}
          />
        )}
        {sync.isError && (
          <ApiErrorPanel error={sync.error} onRetry={() => sync.mutate()} retrying={busy} />
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" asChild>
            <a href={installation.manageUrl} target="_blank" rel="noreferrer">
              <ExternalLink />
              Manage on GitHub
            </a>
          </Button>
          {manage && installation.status !== "removed" && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => sync.mutate()}>
              <RefreshCw className={busy ? "animate-spin" : undefined} />
              {busy ? "Syncing…" : "Sync"}
            </Button>
          )}
        </div>
      </div>
    </Panel>
  );
}

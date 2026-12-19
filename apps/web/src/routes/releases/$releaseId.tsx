import { type FormEvent, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  Check,
  CircleAlert,
  CircleCheck,
  CloudDownload,
  Loader,
  RefreshCw,
  X,
} from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { ExplainedNotice } from "@/components/feedback/explained-notice";
import { QueryState } from "@/components/feedback/query-state";
import { Field } from "@/components/forms/field";
import { NativeSelect } from "@/components/forms/native-select";
import { EmptyState, Fact, Facts, Page, Panel } from "@/components/layout/page";
import { StackedCell, StackedTable } from "@/components/layout/stacked-table";
import { SeverityBadge, StateBadge } from "@/components/releases/badges";
import { CHECK_LABELS, STATE_LABELS } from "@/components/releases/labels";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ApiError } from "@/lib/api-client";
import { formatDateTime, plural, shortSha } from "@/lib/format";
import { pageHead } from "@/lib/page-head";
import {
  countBySeverity,
  groupByCheck,
  isInProgress,
  isOverridden,
  releaseSteps,
  unresolvedBlockers,
} from "@/lib/release-report";
import {
  baseCommitProblem,
  canCreateReleases,
  canRunChecks,
  CHANGE_LABELS,
  COMPONENT_CHANGES,
  type ComponentChange,
  isRetrievalActive,
  manifestStatus,
  type ProdRetrieval,
  prodRetrievalStatus,
  rebuildManifest,
  type ReleaseComponent,
  type ReleaseDetail,
  releaseComponentsQuery,
  releaseQuery,
  retrieveFromProd,
} from "@/lib/releases-api";
import type { CheckRun, Finding, ReleaseState } from "@/lib/types";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/releases/$releaseId")({
  head: pageHead("Release check report", {
    description:
      "The state of one release and every finding from its latest checks, each with a cause and a next step.",
    noIndex: true,
  }),
  component: ReleasePage,
});

function ReleasePage() {
  const { releaseId } = Route.useParams();
  const release = useQuery(releaseQuery(releaseId));
  return (
    <Page
      title={release.data?.branch ?? "Release"}
      description={release.data?.projectName}
      actions={release.data && <StateBadge state={release.data.state} />}
      back={
        <Link
          to="/releases"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={14} aria-hidden="true" /> All releases
        </Link>
      }
    >
      <div>
        {release.isPending ? (
          <div className="space-y-4" role="status" aria-label="Loading release">
            <Skeleton className="h-10 w-2/3" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : release.isError ? (
          <ApiErrorPanel
            error={release.error}
            onRetry={() => void release.refetch()}
            retrying={release.isFetching}
          />
        ) : (
          <ReleaseReport release={release.data} />
        )}
      </div>
    </Page>
  );
}

function ReleaseReport({ release }: { release: ReleaseDetail }) {
  const run = release.latestCheckRun ?? null;
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-8 xl:order-1">
        <ManifestSection release={release} />
        <section aria-labelledby="report-heading">
          <h2 id="report-heading" className="text-lg font-semibold">
            Check report
          </h2>
          {run ? (
            <CheckReport run={run} live={isInProgress(release.state)} />
          ) : (
            <div className="mt-4">
              <EmptyState title="No checks have run yet">
                Run the checks on this release to see drift, pre-flight and validation findings
                here.
              </EmptyState>
            </div>
          )}
        </section>
      </div>
      <div className="order-first grid gap-6 md:grid-cols-2 xl:order-2 xl:grid-cols-1">
        <Panel title="Details">
          <Facts layout="grid">
            <Fact label="Project">{release.projectName}</Fact>
            <Fact label="Created by">{release.createdBy}</Fact>
            <Fact label="Branch head" fallback="Not read yet">
              {release.commitSha && (
                <span className="font-mono">{shortSha(release.commitSha)}</span>
              )}
            </Fact>
            <Fact label="Compared with">
              <span className="font-mono">{shortSha(release.baseSha)}</span>
              <span className="block text-xs text-muted-foreground">
                {release.baseSource === "picked" ? "Picked base commit" : "Last deployed commit"}
              </span>
            </Fact>
            <Fact label="Approved by" fallback="Not approved">
              {release.approvedBy}
            </Fact>
            <Fact label="Components read" fallback="Not yet">
              {release.manifest.builtAt && (
                <span className="whitespace-nowrap">
                  {formatDateTime(release.manifest.builtAt)}
                </span>
              )}
            </Fact>
          </Facts>
        </Panel>
        <Panel title="Progress">
          <StateSteps state={release.state} />
        </Panel>
      </div>
    </div>
  );
}

/** Errors about the base commit: building again needs a different one. */
const BASE_PROBLEMS = new Set(["base_commit_not_found", "last_deployed_commit_not_found"]);

function ManifestSection({ release }: { release: ReleaseDetail }) {
  const canCreate = canCreateReleases(release.permissions);
  const [rebuilding, setRebuilding] = useState(false);
  const { manifest } = release;
  const status = manifestStatus(manifest.status);
  const canRebuild = canCreate && release.state === "draft";
  return (
    <section aria-labelledby="components-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 id="components-heading" className="text-lg font-semibold">
            Components
          </h2>
          <p className="text-sm text-muted-foreground">
            What the branch changes since{" "}
            {release.baseSource === "picked" ? "the picked base commit" : "the last deploy"}: the
            deploy manifest and the destructive changes list.
          </p>
        </div>
        {canRebuild && manifest.status !== "building" && (
          <Button variant="outline" className="min-h-10" onClick={() => setRebuilding(true)}>
            <RefreshCw />
            Build again
          </Button>
        )}
      </div>

      {manifest.status === "building" && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-xl border bg-muted p-4 text-sm"
        >
          <Loader
            size={18}
            aria-hidden="true"
            className="shrink-0 animate-spin motion-reduce:animate-none"
          />
          <span>
            {status.label} The app is reading both commits from GitHub; this page refreshes on its
            own.
          </span>
        </div>
      )}

      {manifest.status === "failed" && manifest.error && (
        <ExplainedNotice
          tone="danger"
          title={status.label}
          cause={manifest.error.cause}
          fix={manifest.error.fix}
        />
      )}

      {manifest.status === "ready" && <ManifestReady release={release} />}

      {canRebuild && rebuilding && (
        <RebuildDialog
          release={release}
          needsBase={BASE_PROBLEMS.has(manifest.error?.code ?? "")}
          onClose={() => setRebuilding(false)}
        />
      )}
    </section>
  );
}

function ManifestReady({ release }: { release: ReleaseDetail }) {
  const { manifest } = release;
  const [change, setChange] = useState<ComponentChange | null>(null);
  const retrieval = release.prodRetrieval;
  // Production details exist for this build once a retrieval of it has finished.
  const retrievedAt =
    retrieval?.status === "ready" && !retrieval.stale ? retrieval.finishedAt : null;
  const components = useInfiniteQuery(
    releaseComponentsQuery(release.id, manifest.builtAt, retrievedAt, change),
  );
  const rows = components.data?.pages.flatMap((page) => page.components) ?? [];
  if (manifest.componentCount === 0 && manifest.unresolvedCount === 0) {
    return (
      <EmptyState title="No component changes">
        The branch changes no metadata since {shortSha(release.baseSha)}. Push changes to{" "}
        {release.branch} and choose Build again.
      </EmptyState>
    );
  }
  return (
    <>
      {manifest.deletedCount > 0 && (
        <ExplainedNotice
          tone="warning"
          title={`${plural(manifest.deletedCount, "component")} will be deleted in production`}
          cause="Their files are gone from the release branch, so they are in the destructive changes list. Deletions run after the deploy."
          fix="Check each deleted component below. If one should stay, restore its files on the branch and build again."
        />
      )}
      {manifest.unresolvedCount > 0 && (
        <ExplainedNotice
          tone="warning"
          title={`${plural(manifest.unresolvedCount, "changed file")} not in the release`}
          cause="The app could not tell which metadata type these files belong to."
          fix="Check the file names and folders (sf project deploy start --dry-run shows the same problem), or add the files to .forceignore if they are not metadata."
        >
          <ul className="mt-2 space-y-1">
            {manifest.unresolvedFiles.map((file) => (
              <li key={file.path} className="break-all font-mono text-xs">
                {file.path}
              </li>
            ))}
            {manifest.unresolvedCount > manifest.unresolvedFiles.length && (
              <li className="text-xs text-muted-foreground">
                and {manifest.unresolvedCount - manifest.unresolvedFiles.length} more
              </li>
            )}
          </ul>
        </ExplainedNotice>
      )}
      {manifest.componentCount > 0 && (
        <>
          <ProdRetrievalPanel release={release} />
          <ul aria-label="Components by type" className="flex flex-wrap gap-2">
            {manifest.types.map((type) => (
              <li key={type.type} className="rounded-full border bg-card px-3 py-1 text-xs">
                <span className="font-medium">{type.type}</span>{" "}
                <span className="text-muted-foreground">{type.count}</span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {plural(manifest.componentCount, "component")}
              {manifest.deletedCount > 0 ? `, ${manifest.deletedCount} deleted` : ""}
              {manifest.sourceApiVersion
                ? ` · source API version ${manifest.sourceApiVersion}`
                : ""}
            </p>
            <Field label="Show" className="w-full sm:w-48">
              {(props) => (
                <NativeSelect
                  {...props}
                  className="h-10"
                  value={change ?? ""}
                  onChange={(event) =>
                    setChange((event.target.value || null) as ComponentChange | null)
                  }
                >
                  <option value="">All changes</option>
                  {COMPONENT_CHANGES.map((value) => (
                    <option key={value} value={value}>
                      {CHANGE_LABELS[value]} only
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          </div>
          <QueryState
            query={components}
            loading="Loading components"
            rows={3}
            isEmpty={() => rows.length === 0}
            empty={<EmptyState title="Nothing to show">No components have this change.</EmptyState>}
          >
            {() => (
              <Panel flush aria-label="Components in the release">
                <StackedTable>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Component</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Change</TableHead>
                      <TableHead>Files</TableHead>
                      {retrievedAt && <TableHead>In production</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((component) => (
                      <TableRow key={`${component.type}:${component.fullName}`}>
                        <StackedCell className="break-all font-mono text-xs">
                          {component.fullName}
                        </StackedCell>
                        <StackedCell label="Type">{component.type}</StackedCell>
                        <StackedCell label="Change">
                          <StatusIndicator tone={CHANGE_TONES[component.change]}>
                            {CHANGE_LABELS[component.change]}
                          </StatusIndicator>
                        </StackedCell>
                        <StackedCell label="Files" className="text-xs text-muted-foreground">
                          <ul className="space-y-0.5">
                            {component.paths.map((path) => (
                              <li key={path} className="break-all font-mono">
                                {path}
                              </li>
                            ))}
                          </ul>
                        </StackedCell>
                        {retrievedAt && (
                          <StackedCell label="In production" className="text-xs">
                            <ProdCell prod={component.prod} />
                          </StackedCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </StackedTable>
              </Panel>
            )}
          </QueryState>
          {components.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                className="min-h-10"
                onClick={() => void components.fetchNextPage()}
                disabled={components.isFetchingNextPage}
              >
                {components.isFetchingNextPage ? "Loading…" : "Load more components"}
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}

/** Who last changed the component in production and when, or why that is not known. */
function ProdCell({ prod }: { prod: ReleaseComponent["prod"] }) {
  if (!prod || prod.inProd === null) {
    return <span className="text-muted-foreground">Unknown</span>;
  }
  if (!prod.inProd) return <span className="text-muted-foreground">Not in production</span>;
  return (
    <span className="block min-w-0">
      <span className="block break-words">{prod.lastModifiedBy ?? "Someone"}</span>
      {prod.lastModifiedAt && (
        <span className="block whitespace-nowrap text-muted-foreground">
          {formatDateTime(prod.lastModifiedAt)}
        </span>
      )}
    </span>
  );
}

/**
 * The production versions of the components: the first step of the drift check. Shows the latest
 * retrieval (progress, a pause and why, a failure with its next step) and starts a new one.
 */
function ProdRetrievalPanel({ release }: { release: ReleaseDetail }) {
  const client = useQueryClient();
  const retrieval = release.prodRetrieval;
  const canRun = canRunChecks(release.permissions);
  const active = retrieval !== null && isRetrievalActive(retrieval.status);
  const start = useMutation({
    mutationFn: () => retrieveFromProd(release.id),
    onSuccess: (started: ProdRetrieval) => {
      client.setQueryData<ReleaseDetail>(["releases", release.id], (old) =>
        old ? { ...old, prodRetrieval: started } : old,
      );
      void client.invalidateQueries({ queryKey: ["audit-events"] });
    },
  });
  const status = retrieval && prodRetrievalStatus(retrieval);
  return (
    <section
      aria-labelledby="prod-heading"
      className="space-y-3 rounded-xl border bg-card p-4 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 id="prod-heading" className="font-medium">
            Production versions
          </h3>
          {retrieval && status ? (
            <>
              <div role="status" className="flex items-center gap-2 text-sm">
                {active && retrieval.status !== "paused" && (
                  <Loader
                    size={14}
                    aria-hidden="true"
                    className="shrink-0 animate-spin motion-reduce:animate-none"
                  />
                )}
                <StatusIndicator tone={status.tone}>{status.label}</StatusIndicator>
              </div>
              <RetrievalSummary retrieval={retrieval} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Not retrieved yet. Retrieving reads what each component looks like in production now,
              and who last changed it there, so changes made outside Git are not overwritten unseen.
            </p>
          )}
        </div>
        {canRun && !active && (
          <Button
            variant="outline"
            className="min-h-10"
            onClick={() => start.mutate()}
            disabled={start.isPending}
          >
            <CloudDownload />
            {start.isPending
              ? "Starting…"
              : retrieval
                ? "Retrieve again"
                : "Retrieve from production"}
          </Button>
        )}
      </div>

      {retrieval?.status === "paused" && retrieval.pausedReason && (
        <ExplainedNotice
          tone="warning"
          title="Waiting for the org’s API requests to free up"
          cause={retrieval.pausedReason.cause}
          fix={retrieval.pausedReason.fix}
        >
          {retrieval.resumeAt && (
            <p className="mt-2 text-xs text-muted-foreground">
              Looks again at {formatDateTime(retrieval.resumeAt)}.
            </p>
          )}
        </ExplainedNotice>
      )}
      {retrieval?.status === "failed" && retrieval.error && (
        <ExplainedNotice
          tone="danger"
          title="Could not retrieve from production"
          cause={retrieval.error.cause}
          fix={
            canRun
              ? retrieval.error.fix
              : "Ask a release manager or developer of the project to retrieve again."
          }
        />
      )}
      {retrieval?.status === "ready" && retrieval.stale && (
        <p className="text-sm text-muted-foreground">
          The components were built again after this retrieval.{" "}
          {canRun
            ? "Choose Retrieve again to read production for the new list."
            : "Ask a release manager or developer of the project to retrieve again."}
        </p>
      )}
      {start.error && (
        <ApiErrorPanel
          error={start.error}
          onRetry={() => start.mutate()}
          retrying={start.isPending}
        />
      )}
    </section>
  );
}

function RetrievalSummary({ retrieval }: { retrieval: ProdRetrieval }) {
  if (retrieval.status === "ready") {
    return (
      <p className="text-sm text-muted-foreground">
        {plural(retrieval.inProdCount, "component")} in production
        {retrieval.notInProdCount > 0 ? `, ${retrieval.notInProdCount} not there yet` : ""}
        {retrieval.unknownCount > 0 ? `, ${retrieval.unknownCount} unknown` : ""}
        {retrieval.finishedAt ? ` · ${formatDateTime(retrieval.finishedAt)}` : ""} · by{" "}
        {retrieval.requestedBy}
      </p>
    );
  }
  return (
    <p className="text-sm text-muted-foreground">
      {plural(retrieval.componentCount, "component")} · started by {retrieval.requestedBy}
      {" · "}
      <span className="whitespace-nowrap">{formatDateTime(retrieval.createdAt)}</span>
    </p>
  );
}

const CHANGE_TONES: Record<ComponentChange, "success" | "neutral" | "danger"> = {
  added: "success",
  changed: "neutral",
  deleted: "danger",
};

function RebuildDialog({
  release,
  needsBase,
  onClose,
}: {
  release: ReleaseDetail;
  needsBase: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [baseSha, setBaseSha] = useState("");
  const rebuild = useMutation({
    mutationFn: () => {
      const problem = baseCommitProblem(baseSha, !needsBase);
      if (problem) return Promise.reject(new ApiError("The base commit is not usable.", problem));
      return rebuildManifest(release.id, baseSha);
    },
    onSuccess: (updated) => {
      client.setQueryData(["releases", release.id], updated);
      void client.invalidateQueries({ queryKey: ["releases", "list"] });
      void client.invalidateQueries({ queryKey: ["audit-events"] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>Build the components again</DialogTitle>
        <DialogDescription>
          Reads the newest commit of {release.branch} and compares it with the base commit again.
        </DialogDescription>
        <form
          className="space-y-5"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            rebuild.mutate();
          }}
        >
          <Field
            label={needsBase ? "Base commit" : "Different base commit (optional)"}
            hint={
              needsBase
                ? "The current base commit is not in the repository. Enter the commit production matches now."
                : `Leave empty to keep comparing with ${
                    release.baseSource === "picked"
                      ? shortSha(release.baseSha)
                      : "the last deployed commit"
                  }. A change is recorded in the audit log.`
            }
          >
            {(props) => (
              <Input
                {...props}
                className="h-10 font-mono"
                value={baseSha}
                maxLength={40}
                autoComplete="off"
                spellCheck={false}
                placeholder="a1b2c3d"
                required={needsBase}
                onChange={(event) => setBaseSha(event.target.value)}
              />
            )}
          </Field>
          {rebuild.error && (
            <ApiErrorPanel error={rebuild.error} onRetry={() => rebuild.reset()} retrying={false} />
          )}
          <DialogFooter className="flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={rebuild.isPending}>
              {rebuild.isPending ? "Starting…" : "Build again"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function StateSteps({ state }: { state: ReleaseState }) {
  return (
    <ol aria-label="Release progress" className="space-y-3">
      {releaseSteps(state).map((step, index) => (
        <li
          key={step.state}
          aria-current={step.status === "current" ? "step" : undefined}
          className={cn(
            "flex items-center gap-2.5 text-sm",
            step.status === "upcoming" && "text-muted-foreground",
            step.status === "current" && "font-semibold",
            step.status === "failed" && "font-semibold text-destructive",
          )}
        >
          <span
            className={cn(
              "flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px]",
              step.status === "done" && "border-primary bg-primary text-primary-foreground",
              step.status === "current" && "border-primary text-primary",
              step.status === "failed" &&
                "border-destructive bg-destructive text-destructive-foreground",
            )}
          >
            {step.status === "done" ? (
              <Check size={12} aria-hidden="true" />
            ) : step.status === "failed" ? (
              <X size={12} aria-hidden="true" />
            ) : (
              index + 1
            )}
          </span>
          {step.status === "failed" ? "Deploy failed" : STATE_LABELS[step.state]}
        </li>
      ))}
    </ol>
  );
}

function CheckReport({ run, live }: { run: CheckRun; live: boolean }) {
  const counts = countBySeverity(run.findings);
  const blocking = unresolvedBlockers(run.findings).length;
  const finished = run.result != null;
  const started = formatDateTime(run.startedAt);
  const ended = formatDateTime(run.finishedAt);
  return (
    <>
      <div
        role="status"
        className={cn(
          "mt-4 flex items-start gap-3 rounded-xl border p-4 text-sm",
          blocking > 0
            ? "border-destructive/30 bg-destructive/5"
            : finished
              ? "border-success/30 bg-success/5"
              : "bg-muted",
        )}
      >
        {blocking > 0 ? (
          <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-destructive" />
        ) : finished ? (
          <CircleCheck size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-success" />
        ) : null}
        <div className="min-w-0">
          <p className="font-semibold">
            {blocking > 0
              ? `${blocking} ${blocking === 1 ? "blocker stops" : "blockers stop"} this release`
              : finished
                ? "No unresolved blockers"
                : "Checks are still running"}
          </p>
          <p className="mt-1 text-muted-foreground">
            {blocking > 0
              ? "Fix each blocker below and run the checks again, or ask a release manager to override it with a reason."
              : finished
                ? "Nothing in this run stops the release. Review any warnings before approval."
                : live
                  ? "Findings appear here as they arrive; this page refreshes every few seconds."
                  : "Findings so far are listed below."}
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <SeverityBadge severity="blocker" count={counts.blocker} muted={counts.blocker === 0} />
        <SeverityBadge severity="warning" count={counts.warning} muted={counts.warning === 0} />
        <SeverityBadge severity="pass" count={counts.pass} muted={counts.pass === 0} />
        <span>
          <StatusIndicator
            tone={
              run.result === "pass"
                ? "success"
                : run.result === "fail"
                  ? "danger"
                  : live
                    ? "warning"
                    : "neutral"
            }
          >
            Run status: {run.status}
          </StatusIndicator>
          {run.trigger ? ` · started from ${run.trigger === "ui" ? "the app" : "the API"}` : ""}
          {started ? ` · ${started}` : ""}
          {ended ? ` to ${ended}` : ""}
        </span>
      </div>

      <div className="mt-6 space-y-6">
        {groupByCheck(run.findings).map((group) => (
          <section
            key={group.check}
            aria-labelledby={`check-${group.check}`}
            className="overflow-hidden rounded-xl border bg-card shadow-xs"
          >
            <h3
              id={`check-${group.check}`}
              className="border-b bg-muted/50 px-4 py-3 font-semibold"
            >
              {CHECK_LABELS[group.check]}
            </h3>
            {group.findings.length === 0 ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">
                No findings reported for this check.
              </p>
            ) : (
              <ul className="divide-y">
                {group.findings.map((finding) => (
                  <FindingRow key={finding.id} finding={finding} />
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

function FindingRow({ finding }: { finding: Finding }) {
  const overridden = isOverridden(finding);
  return (
    <li className="px-4 py-4" data-testid="finding">
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={finding.severity} muted={overridden} />
        {overridden ? (
          <span className="text-xs font-medium text-muted-foreground">Overridden</span>
        ) : null}
        <span className="min-w-0 break-all font-mono text-sm">
          {finding.component ?? "Whole org"}
        </span>
      </div>
      <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-[6rem_minmax(0,1fr)]">
        <dt className="font-semibold">Cause</dt>
        <dd className="break-words">{finding.cause}</dd>
        <dt className="font-semibold">Next step</dt>
        <dd className="break-words">{finding.fix}</dd>
        {overridden ? (
          <>
            <dt className="font-semibold">Override</dt>
            <dd className="break-words">{finding.overrideReason}</dd>
          </>
        ) : null}
      </dl>
    </li>
  );
}

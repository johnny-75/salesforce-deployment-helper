import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, Check, CircleAlert, CircleCheck, X } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { AppHeader } from "@/components/app-header";
import { SeverityBadge, StateBadge } from "@/components/releases/badges";
import { CHECK_LABELS, STATE_LABELS, formatDateTime, shortSha } from "@/components/releases/labels";
import { Skeleton } from "@/components/ui/skeleton";
import {
  countBySeverity,
  groupByCheck,
  isInProgress,
  isOverridden,
  releaseSteps,
  unresolvedBlockers,
} from "@/lib/release-report";
import type { CheckRun, Finding, ReleaseDetail, ReleaseState } from "@/lib/types";
import { releaseQuery } from "@/lib/releases-api";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/releases/$releaseId")({
  head: () => ({
    meta: [
      { title: "Release check report · Salesforce Prod Deployment Helper" },
      {
        name: "description",
        content:
          "The state of one release and every finding from its latest checks, each with a cause and a next step.",
      },
      { property: "og:title", content: "Release check report · Salesforce Prod Deployment Helper" },
      {
        property: "og:description",
        content:
          "The state of one release and every finding from its latest checks, each with a cause and a next step.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ReleasePage,
});

function ReleasePage() {
  const { releaseId } = Route.useParams();
  const release = useQuery(releaseQuery(releaseId));
  return (
    <div className="min-h-screen">
      <AppHeader />
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-8">
        <Link
          to="/releases"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={14} aria-hidden="true" /> All releases
        </Link>
        <div className="mt-6">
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
      </main>
    </div>
  );
}

function ReleaseReport({ release }: { release: ReleaseDetail }) {
  const run = release.latestCheckRun ?? null;
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <h1 className="min-w-0 break-words text-3xl font-semibold">{release.branch}</h1>
        <div className="shrink-0 pt-1.5">
          <StateBadge state={release.state} />
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
        <Fact label="Project" value={release.projectName ?? "—"} />
        <Fact label="Commit" value={shortSha(release.commitSha)} mono />
        <Fact label="Created by" value={release.createdBy} />
        <Fact label="Approved by" value={release.approvedBy ?? "Not approved"} />
      </dl>

      <StateSteps state={release.state} />

      <section aria-labelledby="report-heading" className="mt-10">
        <h2 id="report-heading" className="text-xl font-semibold">
          Check report
        </h2>
        {run ? (
          <CheckReport run={run} live={isInProgress(release.state)} />
        ) : (
          <div className="mt-4 rounded-lg border border-dashed p-8 text-center">
            <p className="font-medium">No checks have run yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Run the checks on this release to see drift, pre-flight and validation findings here.
            </p>
          </div>
        )}
      </section>
    </>
  );
}

function Fact({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 truncate", mono && "font-mono")}>{value}</dd>
    </div>
  );
}

function StateSteps({ state }: { state: ReleaseState }) {
  return (
    <ol aria-label="Release progress" className="mt-8 flex flex-wrap gap-x-2 gap-y-3 border-y py-4">
      {releaseSteps(state).map((step, index) => (
        <li
          key={step.state}
          aria-current={step.status === "current" ? "step" : undefined}
          className={cn(
            "flex items-center gap-1.5 text-sm",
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
          {index < 6 ? (
            <span aria-hidden="true" className="ml-1 text-muted-foreground">
              ›
            </span>
          ) : null}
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
          "mt-4 flex items-start gap-3 rounded-lg border p-4 text-sm",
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
          Run status: {run.status}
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
            className="rounded-lg border"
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

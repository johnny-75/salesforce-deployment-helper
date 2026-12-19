import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { QueryState } from "@/components/feedback/query-state";
import { CircleAlert, CircleCheck, Loader, Rocket } from "lucide-react";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { SeverityBadge, StateBadge } from "@/components/releases/badges";
import { formatDateTime, shortSha } from "@/lib/format";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { isInProgress } from "@/lib/release-report";
import { releasesQuery } from "@/lib/releases-api";
import type { Release } from "@/lib/types";
import { pageHead } from "@/lib/page-head";
import { StackedCell, StackedTable } from "@/components/layout/stacked-table";

export const Route = createFileRoute("/releases/")({
  head: pageHead("Releases", {
    description: "Every production release, its state and the result of its latest checks.",
  }),
  component: ReleasesPage,
});

function ReleasesPage() {
  const releases = useQuery(releasesQuery);
  const blocked = (releases.data ?? []).filter(
    (release) => (release.findingCounts?.blocker ?? 0) > 0,
  ).length;
  return (
    <Page
      title="Releases"
      description="Where each release stands and what its latest checks found."
    >
      <QueryState
        query={releases}
        loading="Loading releases"
        rows={3}
        isEmpty={(data) => data.length === 0}
        empty={
          <EmptyState title="No releases yet">
            Create a release from a branch to run its checks; it will show up here.
          </EmptyState>
        }
      >
        {(data) => (
          <>
            <StatGrid>
              <StatCard label="Releases" value={data.length} icon={Rocket} />
              <StatCard
                label="Blocked"
                value={blocked}
                hint="Have unresolved blockers"
                icon={CircleAlert}
                tone={blocked > 0 ? "danger" : "default"}
              />
              <StatCard
                label="In progress"
                value={data.filter((release) => isInProgress(release.state)).length}
                hint="Checking, backing up or deploying"
                icon={Loader}
                tone="warning"
              />
              <StatCard
                label="Deployed"
                value={data.filter((release) => release.state === "deployed").length}
                icon={CircleCheck}
                tone="success"
              />
            </StatGrid>
            <ReleaseTable releases={data} />
          </>
        )}
      </QueryState>
    </Page>
  );
}

function ReleaseTable({ releases }: { releases: Release[] }) {
  return (
    <Panel flush aria-label="All releases">
      <StackedTable>
        <TableHeader>
          <TableRow>
            <TableHead>Release</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Latest checks</TableHead>
            <TableHead>Created by</TableHead>
            <TableHead>Updated</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {releases.map((release) => (
            <TableRow key={release.id}>
              <StackedCell>
                <Link
                  to="/releases/$releaseId"
                  params={{ releaseId: release.id }}
                  className="font-medium text-foreground underline-offset-4 hover:underline"
                >
                  {release.branch}
                </Link>
                <div className="mt-0.5 whitespace-nowrap text-xs text-muted-foreground">
                  {release.projectName ? `${release.projectName} · ` : ""}
                  <span className="font-mono">{shortSha(release.commitSha)}</span>
                </div>
              </StackedCell>
              <StackedCell label="State">
                <StateBadge state={release.state} />
              </StackedCell>
              <StackedCell label="Latest checks">
                {release.findingCounts ? (
                  <div className="flex flex-wrap gap-1">
                    <SeverityBadge
                      severity="blocker"
                      count={release.findingCounts.blocker}
                      muted={release.findingCounts.blocker === 0}
                    />
                    <SeverityBadge
                      severity="warning"
                      count={release.findingCounts.warning}
                      muted={release.findingCounts.warning === 0}
                    />
                  </div>
                ) : (
                  <span className="text-sm text-muted-foreground">Not run</span>
                )}
              </StackedCell>
              <StackedCell label="Created by" className="whitespace-nowrap">
                {release.createdBy}
              </StackedCell>
              <StackedCell label="Updated" className="whitespace-nowrap text-muted-foreground">
                {formatDateTime(release.updatedAt) ?? "—"}
              </StackedCell>
            </TableRow>
          ))}
        </TableBody>
      </StackedTable>
    </Panel>
  );
}

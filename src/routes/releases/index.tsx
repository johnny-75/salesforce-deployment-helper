import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { CircleAlert, CircleCheck, Loader, Rocket } from "lucide-react";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { SeverityBadge, StateBadge } from "@/components/releases/badges";
import { formatDateTime, shortSha } from "@/components/releases/labels";
import { Skeleton } from "@/components/ui/skeleton";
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

export const Route = createFileRoute("/releases/")({
  head: () => ({
    meta: [
      { title: "Releases · Salesforce Prod Deployment Helper" },
      {
        name: "description",
        content: "Every production release, its state and the result of its latest checks.",
      },
      { property: "og:title", content: "Releases · Salesforce Prod Deployment Helper" },
      {
        property: "og:description",
        content: "Every production release, its state and the result of its latest checks.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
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
      ) : releases.data.length === 0 ? (
        <EmptyState title="No releases yet">
          Create a release from a branch to run its checks; it will show up here.
        </EmptyState>
      ) : (
        <>
          <StatGrid>
            <StatCard label="Releases" value={releases.data.length} icon={Rocket} />
            <StatCard
              label="Blocked"
              value={blocked}
              hint="Have unresolved blockers"
              icon={CircleAlert}
              tone={blocked > 0 ? "danger" : "default"}
            />
            <StatCard
              label="In progress"
              value={releases.data.filter((release) => isInProgress(release.state)).length}
              hint="Checking, backing up or deploying"
              icon={Loader}
              tone="warning"
            />
            <StatCard
              label="Deployed"
              value={releases.data.filter((release) => release.state === "deployed").length}
              icon={CircleCheck}
              tone="success"
            />
          </StatGrid>
          <ReleaseTable releases={releases.data} />
        </>
      )}
    </Page>
  );
}

function ReleaseTable({ releases }: { releases: Release[] }) {
  return (
    <Panel flush aria-label="All releases">
      <Table>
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
              <TableCell>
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
              </TableCell>
              <TableCell>
                <StateBadge state={release.state} />
              </TableCell>
              <TableCell>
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
              </TableCell>
              <TableCell className="whitespace-nowrap">{release.createdBy}</TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">
                {formatDateTime(release.updatedAt) ?? "—"}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}

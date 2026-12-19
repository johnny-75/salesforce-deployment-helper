import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CircleAlert, Loader, Plus, Rocket, Trash2 } from "lucide-react";
import { QueryState } from "@/components/feedback/query-state";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { ReleaseTable } from "@/components/releases/release-table";
import { NewReleaseDialog } from "@/components/releases/new-release-dialog";
import { Button } from "@/components/ui/button";
import { pageHead } from "@/lib/page-head";
import { projectsQuery } from "@/lib/projects-api";
import { canCreateReleases, isReleaseBusy, releasesQuery } from "@/lib/releases-api";

export const Route = createFileRoute("/releases/")({
  head: pageHead("Releases", {
    description: "Every production release, its state and the components it changes.",
  }),
  component: ReleasesPage,
});

function ReleasesPage() {
  const releases = useInfiniteQuery(releasesQuery());
  // Any project the user may create releases in (shared cache with the Projects page).
  const canCreate =
    useQuery({
      ...projectsQuery,
      select: (data) => data.projects.some((p) => canCreateReleases(p.permissions)),
    }).data ?? false;
  const [creating, setCreating] = useState(false);
  const rows = releases.data?.pages.flatMap((page) => page.releases) ?? [];
  // Counts cover the releases loaded so far; "+" says there are older ones.
  const more = releases.hasNextPage ? "+" : "";
  return (
    <Page
      title="Releases"
      description="Where each release stands and which components it changes."
      actions={
        canCreate && (
          <Button onClick={() => setCreating(true)}>
            <Plus />
            New release
          </Button>
        )
      }
    >
      <QueryState
        query={releases}
        loading="Loading releases"
        rows={3}
        isEmpty={() => rows.length === 0}
        empty={
          <EmptyState title="No releases yet">
            {canCreate
              ? "Create a release from a branch: the app works out its components and runs its checks."
              : "Ask a developer or release manager to create a release from a branch; it will show up here."}
          </EmptyState>
        }
      >
        {() => (
          <>
            <StatGrid>
              <StatCard label="Releases" value={`${rows.length}${more}`} icon={Rocket} />
              <StatCard
                label="Blocked"
                value={rows.filter((r) => (r.findingCounts?.blocker ?? 0) > 0).length}
                hint="Have unresolved blockers"
                icon={CircleAlert}
              />
              <StatCard
                label="In progress"
                value={rows.filter(isReleaseBusy).length}
                hint="Working out components, checking or deploying"
                icon={Loader}
                tone="warning"
              />
              <StatCard
                label="With deletions"
                value={rows.filter((r) => r.manifest.deletedCount > 0).length}
                hint="Delete components in production"
                icon={Trash2}
              />
            </StatGrid>
            <ReleaseTable releases={rows} />
            {releases.hasNextPage && (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  className="min-h-10"
                  onClick={() => void releases.fetchNextPage()}
                  disabled={releases.isFetchingNextPage}
                >
                  {releases.isFetchingNextPage ? "Loading…" : "Load older releases"}
                </Button>
              </div>
            )}
          </>
        )}
      </QueryState>
      {canCreate && creating && <NewReleaseDialog open onClose={() => setCreating(false)} />}
    </Page>
  );
}

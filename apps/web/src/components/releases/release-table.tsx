import { Link } from "@tanstack/react-router";
import { Panel } from "@/components/layout/page";
import { StackedCell, StackedTable } from "@/components/layout/stacked-table";
import { StateBadge } from "@/components/releases/badges";
import { TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { formatDateTime, plural, shortSha } from "@/lib/format";
import { manifestStatus, type Release } from "@/lib/releases-api";

/** The components column: how many, how many deleted, or how the build stands. */
export function ManifestCell({ manifest }: { manifest: Release["manifest"] }) {
  if (manifest.status !== "ready") {
    const status = manifestStatus(manifest.status);
    return (
      <StatusIndicator tone={status.tone}>
        {manifest.status === "building" ? "Working out…" : "Failed"}
      </StatusIndicator>
    );
  }
  return (
    <span className="text-sm">
      {plural(manifest.componentCount, "component")}
      {manifest.deletedCount > 0 && (
        <span className="block text-xs text-destructive">{manifest.deletedCount} deleted</span>
      )}
    </span>
  );
}

/** Releases as a table on desktop and one card per release on phones. */
export function ReleaseTable({
  releases,
  label = "Releases",
}: {
  releases: Release[];
  label?: string;
}) {
  return (
    <Panel flush aria-label={label}>
      <StackedTable>
        <TableHeader>
          <TableRow>
            <TableHead>Release</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Components</TableHead>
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
                  className="break-all font-medium text-foreground underline-offset-4 hover:underline"
                >
                  {release.branch}
                </Link>
                <div className="mt-0.5 break-words text-xs text-muted-foreground">
                  {release.projectName}
                  {release.commitSha && (
                    <>
                      {" · "}
                      <span className="font-mono">{shortSha(release.commitSha)}</span>
                    </>
                  )}
                </div>
              </StackedCell>
              <StackedCell label="State">
                <StateBadge state={release.state} />
              </StackedCell>
              <StackedCell label="Components">
                <ManifestCell manifest={release.manifest} />
              </StackedCell>
              <StackedCell label="Created by" className="break-words">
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

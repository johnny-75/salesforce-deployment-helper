import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Cloud, FolderKanban, GitBranch, Hourglass, Plus } from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { QueryState } from "@/components/feedback/query-state";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { StatusIndicator } from "@/components/ui/status-indicator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { orgStatus } from "@/lib/connections-api";
import { usePermission } from "@/hooks/use-permission";
import {
  MODE_LABELS,
  STEP_LABELS,
  canManageProjects,
  cancelDraft,
  draftsQuery,
  projectsQuery,
} from "@/lib/projects-api";
import { pageHead } from "@/lib/page-head";
import { meQuery } from "@/lib/password-reset-api";
import { StackedCell, StackedTable } from "@/components/layout/stacked-table";

export const Route = createFileRoute("/projects/")({
  head: pageHead("Projects"),
  component: ProjectsPage,
});

function ProjectsPage() {
  const manage = usePermission(canManageProjects);
  const limited = useQuery({
    ...meQuery,
    select: (me) => me.user.projectAccess === "selected",
  }).data;
  const projects = useQuery(projectsQuery);
  const drafts = useQuery({ ...draftsQuery, enabled: manage });
  const client = useQueryClient();
  const [error, setError] = useState<unknown>();
  const cancel = useMutation({
    mutationFn: cancelDraft,
    onMutate: () => setError(undefined),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["project-drafts"] }),
    onError: setError,
  });
  const list = projects.data?.projects ?? [];
  const unfinished = drafts.data?.drafts ?? [];
  const newProject = manage && (
    <Button asChild>
      <Link to="/projects/new">
        <Plus />
        New project
      </Link>
    </Button>
  );
  return (
    <Page
      title="Projects"
      description="Each project ties one repository to one production org, so every release knows where it comes from and where it goes."
      actions={newProject}
    >
      <StatGrid>
        <StatCard label="Projects" value={list.length} icon={FolderKanban} />
        <StatCard
          label="Production orgs in use"
          value={new Set(list.map((project) => project.prodOrg.id)).size}
          icon={Cloud}
        />
        <StatCard
          label="Repositories in use"
          value={new Set(list.map((project) => project.repository.id)).size}
          icon={GitBranch}
        />
        <StatCard
          label="Unfinished"
          value={manage ? unfinished.length : "—"}
          icon={Hourglass}
          tone={unfinished.length ? "warning" : "default"}
          hint={
            manage ? "Wizards you started, kept 24 hours" : "Shown to people who create projects"
          }
        />
      </StatGrid>
      {error !== undefined && (
        <ApiErrorPanel error={error} onRetry={() => setError(undefined)} retrying={false} />
      )}
      {manage && unfinished.length > 0 && (
        <Panel
          title="Unfinished"
          description="Only you can see these. Each is kept for 24 hours after its last change."
        >
          <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {unfinished.map((draft) => (
              <li
                key={draft.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 text-sm"
              >
                <div className="min-w-0">
                  <p className="break-words font-medium">
                    {draft.values.name || "Untitled project"}
                  </p>
                  <StatusIndicator tone={draft.lastError ? "danger" : "warning"}>
                    {draft.lastError
                      ? `Stopped at ${STEP_LABELS[draft.step]}: a connection failed`
                      : `At step: ${STEP_LABELS[draft.step]}`}
                  </StatusIndicator>
                  <p className="text-xs text-muted-foreground">
                    Kept until {formatDateTime(draft.expiresAt)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" asChild>
                    <Link to="/projects/new/$draftId" params={{ draftId: draft.id }}>
                      Resume
                    </Link>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={cancel.isPending}
                    aria-label={`Discard ${draft.values.name || "untitled project"}`}
                    onClick={() => cancel.mutate(draft.id)}
                  >
                    Discard
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <QueryState
        query={projects}
        loading="Loading projects"
        isEmpty={() => list.length === 0}
        empty={
          <EmptyState title="No projects yet.">
            {manage
              ? "Start with New project: name it, pick its repository, its production org and the sandboxes to validate in."
              : limited
                ? "You have access to selected projects only, and none are chosen yet. Ask a workspace admin to give you a role in your team’s projects."
                : "An admin or release manager can create the first project."}
          </EmptyState>
        }
      >
        {() => (
          <Panel flush aria-label="Projects">
            <StackedTable>
              <TableHeader>
                <TableRow>
                  <TableHead>Project</TableHead>
                  <TableHead>Repository</TableHead>
                  <TableHead>Production org</TableHead>
                  <TableHead>Sandboxes</TableHead>
                  <TableHead>Mode</TableHead>
                  <TableHead>API version</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((project) => {
                  const status = orgStatus({ status: project.prodOrg.status, warning: null });
                  return (
                    <TableRow key={project.id}>
                      <StackedCell>
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: project.id }}
                          className="font-medium underline-offset-4 hover:underline"
                        >
                          {project.name}
                        </Link>
                      </StackedCell>
                      <StackedCell label="Repository">
                        <StatusIndicator
                          tone={project.repository.selectable ? "success" : "danger"}
                        >
                          {project.repository.fullName}
                          {project.repository.selectable ? "" : " (not readable)"}
                        </StatusIndicator>
                      </StackedCell>
                      <StackedCell label="Production org">
                        <StatusIndicator tone={status.tone}>
                          {project.prodOrg.orgName ?? project.prodOrg.orgId}
                          {project.prodOrg.status === "connected" ? "" : ` (${status.label})`}
                        </StatusIndicator>
                      </StackedCell>
                      <StackedCell label="Sandboxes">{project.validationOrgs.length}</StackedCell>
                      <StackedCell label="Mode" className="whitespace-nowrap">
                        {MODE_LABELS[project.mode].title.split(" — ")[0]}
                      </StackedCell>
                      <StackedCell label="API version" className="font-mono text-xs">
                        {project.effectiveApiVersion ?? "Unknown"}
                      </StackedCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </StackedTable>
          </Panel>
        )}
      </QueryState>
    </Page>
  );
}

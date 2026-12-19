import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Eye, Pencil } from "lucide-react";
import { z } from "zod";
import { ExplainedNotice } from "@/components/feedback/explained-notice";
import { QueryState } from "@/components/feedback/query-state";
import { SuccessNotice } from "@/components/feedback/success-notice";
import { BackLink, EmptyState, Fact, Facts, Page, Panel } from "@/components/layout/page";
import { ProjectEditDialog } from "@/components/projects/project-edit-dialog";
import { formatDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { orgStatus } from "@/lib/connections-api";
import { pageHead } from "@/lib/page-head";
import { meQuery } from "@/lib/password-reset-api";
import {
  MODE_LABELS,
  OVERRIDE_ROLE_LABELS,
  PROJECT_ROLE_LABELS,
  TEST_LEVEL_LABELS,
  canManageProjects,
  projectAccessQuery,
  projectQuery,
  type Project,
} from "@/lib/projects-api";

export const Route = createFileRoute("/projects/$projectId")({
  validateSearch: (search) =>
    z.object({ created: z.boolean().optional().catch(undefined) }).parse(search),
  head: pageHead("Project"),
  component: ProjectPage,
});

function ProjectPage() {
  const { projectId } = Route.useParams();
  const { created } = Route.useSearch();
  const me = useQuery(meQuery);
  const project = useQuery(projectQuery(projectId));
  // The project's own permissions: a user limited to selected projects has a role per project.
  const manage = canManageProjects(project.data?.permissions ?? []);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");
  const data = project.data;
  return (
    <Page
      title={data?.name ?? "Project"}
      description={
        data
          ? `Created ${formatDateTime(data.createdAt)} · Last changed ${formatDateTime(data.updatedAt)}`
          : undefined
      }
      back={<BackLink to="/projects">Projects</BackLink>}
      actions={
        data &&
        (manage ? (
          <Button onClick={() => setEditing(true)}>
            <Pencil />
            Edit settings
          </Button>
        ) : (
          me.data && (
            <span className="inline-flex items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-sm text-muted-foreground">
              <Eye size={14} aria-hidden="true" />
              {me.data.user.projectAccess === "selected"
                ? "Read-only: your role in this project can’t change its settings"
                : "Read-only: admins and release managers can change these settings"}
            </span>
          )
        ))
      }
    >
      <QueryState query={project} loading="Loading the project" rowHeight="h-40">
        {(data) => (
          <>
            {(message || created) && (
              <SuccessNotice>{message || "The project was created."}</SuccessNotice>
            )}
            {!data.repository.selectable && (
              <ExplainedNotice
                tone="danger"
                title="The GitHub App can no longer read this repository"
                cause={`${data.repository.fullName} was removed from the GitHub App installation, or the app is not active.`}
                fix="Add the repository back to the installation on GitHub (Repositories → Manage on GitHub). Checks fail until then."
              />
            )}
            {data.sharedOrgs.map((org) => (
              <ExplainedNotice
                key={org.orgConnectionId}
                tone="warning"
                title="Shared org"
                cause={org.message}
              />
            ))}
            <div className="grid items-start gap-6 lg:grid-cols-2 2xl:grid-cols-4">
              <Panel title="Repository" description="Where releases come from">
                <Facts>
                  <Fact label="Repository">
                    <StatusIndicator tone={data.repository.selectable ? "success" : "danger"}>
                      {data.repository.fullName}
                    </StatusIndicator>
                  </Fact>
                  <Fact label="Default branch">
                    <code className="text-xs">
                      {data.repository.defaultBranch ?? "Not read yet"}
                    </code>
                  </Fact>
                  <Fact label="Release branch pattern">
                    <code className="text-xs">{data.releaseBranchPattern}</code>
                  </Fact>
                </Facts>
              </Panel>
              <Panel title="Production org" description="Where releases go">
                <OrgFacts org={data.prodOrg} />
              </Panel>
              <Panel title="Validation sandboxes" description="In order; the first is the default">
                <ol className="space-y-4">
                  {data.validationOrgs.map((org, position) => (
                    <li key={org.id} className="space-y-2">
                      {position === 0 && <Badge>Default</Badge>}
                      <OrgFacts org={org} />
                    </li>
                  ))}
                </ol>
              </Panel>
              <Panel title="Settings" description="What every release follows">
                <Facts>
                  <Fact label="API version">
                    {data.effectiveApiVersion ?? "Unknown until the org is checked"}
                    <span className="block text-xs text-muted-foreground">
                      {data.apiVersion ? "Fixed" : "Always the newest the production org supports"}
                    </span>
                  </Fact>
                  <Fact label="Mode">
                    {MODE_LABELS[data.mode].title}
                    <span className="block text-xs text-muted-foreground">
                      {MODE_LABELS[data.mode].detail}
                    </span>
                  </Fact>
                  <Fact label="Default test level">
                    {TEST_LEVEL_LABELS[data.policy.defaultTestLevel]}
                  </Fact>
                  <Fact label="Who may override blockers">
                    {data.policy.overrideRoles
                      .map((role) => OVERRIDE_ROLE_LABELS[role])
                      .join(" and ")}
                  </Fact>
                </Facts>
              </Panel>
            </div>
            <ProjectAccessPanel projectId={data.id} />
            {manage && editing && (
              <ProjectEditDialog
                project={data}
                open
                onClose={() => setEditing(false)}
                onSaved={(text) => {
                  setMessage(text);
                  setEditing(false);
                }}
              />
            )}
          </>
        )}
      </QueryState>
    </Page>
  );
}

function OrgFacts({ org }: { org: Project["prodOrg"] }) {
  const status = orgStatus({ status: org.status, warning: null });
  return (
    <Facts>
      <Fact label="Org">
        <StatusIndicator tone={status.tone}>
          {org.orgName ?? org.orgId} · {status.label}
        </StatusIndicator>
      </Fact>
      <Fact label="Org ID">
        <span className="break-all font-mono text-xs">{org.orgId}</span>
      </Fact>
      <Fact label="Newest API version">{org.maxApiVersion ?? "Not read yet"}</Fact>
    </Facts>
  );
}

/** Who can work in the project: everyone with all projects, plus users given a role in it. */
function ProjectAccessPanel({ projectId }: { projectId: string }) {
  const access = useQuery(projectAccessQuery(projectId));
  return (
    <Panel
      title="People with access"
      description="Admins and users with all projects have their workspace role here. Admins can limit other users to selected projects on the Users page."
    >
      <QueryState
        query={access}
        loading="Loading who has access"
        isEmpty={(data) => data.users.length === 0}
        empty={
          <EmptyState title="No one has access yet.">
            An admin can give people access on the Users page.
          </EmptyState>
        }
      >
        {(data) => (
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {data.users.map((user) => (
              <li key={user.id} className="min-w-0 rounded-lg border p-3 text-sm">
                <p className="break-words font-medium">{user.name ?? user.email}</p>
                {user.name && (
                  <p className="break-all text-xs text-muted-foreground">{user.email}</p>
                )}
                <p className="mt-1 text-muted-foreground">
                  {PROJECT_ROLE_LABELS[user.role]} ·{" "}
                  {user.via === "project" ? "this project only" : "all projects"}
                  {user.status === "invited" && " · invited"}
                </p>
              </li>
            ))}
          </ul>
        )}
      </QueryState>
    </Panel>
  );
}

import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, Eye, Pencil } from "lucide-react";
import { z } from "zod";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { ExplainedNotice } from "@/components/connections/explained-notice";
import { Page, Panel } from "@/components/layout/page";
import { ProjectEditDialog } from "@/components/projects/project-edit-dialog";
import { formatDateTime } from "@/components/releases/labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { orgStatus } from "@/lib/connections-api";
import { meQuery } from "@/lib/password-reset-api";
import {
  MODE_LABELS,
  OVERRIDE_ROLE_LABELS,
  TEST_LEVEL_LABELS,
  canManageProjects,
  projectQuery,
  type Project,
} from "@/lib/projects-api";

export const Route = createFileRoute("/projects/$projectId")({
  validateSearch: (search) =>
    z.object({ created: z.boolean().optional().catch(undefined) }).parse(search),
  head: () => ({ meta: [{ title: "Project · Salesforce Prod Deployment Helper" }] }),
  component: ProjectPage,
});

function ProjectPage() {
  const { projectId } = Route.useParams();
  const { created } = Route.useSearch();
  const me = useQuery(meQuery);
  const manage = canManageProjects(me.data?.permissions ?? []);
  const project = useQuery(projectQuery(projectId));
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
      back={
        <Link
          to="/projects"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Projects
        </Link>
      }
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
              Read-only: admins and release managers can change these settings
            </span>
          )
        ))
      }
    >
      {project.isPending ? (
        <div className="space-y-3" role="status" aria-label="Loading the project">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : project.isError || !data ? (
        <ApiErrorPanel
          error={project.error}
          onRetry={() => void project.refetch()}
          retrying={project.isFetching}
        />
      ) : (
        <>
          {(message || created) && (
            <p role="status" className="text-sm text-success">
              {message || "The project was created."}
            </p>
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
                  <code className="text-xs">{data.repository.defaultBranch ?? "Not read yet"}</code>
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

function Facts({ children }: { children: ReactNode }) {
  return <dl className="space-y-3 text-sm">{children}</dl>;
}
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words font-medium">{children}</dd>
    </div>
  );
}

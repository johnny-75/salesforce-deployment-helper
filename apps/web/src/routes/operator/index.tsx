import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Building2, Clock, LifeBuoy, MailWarning, Send, Users } from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { QueryState } from "@/components/feedback/query-state";
import { EmptyState, Page, Panel, StatCard, StatGrid } from "@/components/layout/page";
import { CreateWorkspaceForm } from "@/components/operator/create-workspace-form";
import { OneTimeLinkPanel } from "@/components/operator/one-time-link-panel";
import { RecoveryDialog } from "@/components/operator/recovery-dialog";
import { formatDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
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
import {
  canResendInvitation,
  invitationLink,
  operatorMeQuery,
  resendInvitation,
  workspacesQuery,
  type OneTimeLink,
  type OperatorWorkspace,
} from "@/lib/operator-api";
import { pageHead } from "@/lib/page-head";
import { StackedCell, StackedTable } from "@/components/layout/stacked-table";

export const Route = createFileRoute("/operator/")({
  head: pageHead("Workspaces", { operator: true }),
  component: OperatorWorkspacesPage,
});

function OperatorWorkspacesPage() {
  const me = useQuery(operatorMeQuery);
  const workspaces = useQuery(workspacesQuery);
  const [link, setLink] = useState<OneTimeLink>();
  const [recovering, setRecovering] = useState<OperatorWorkspace>();
  const list = workspaces.data?.workspaces ?? [];
  const waiting = list.filter(canResendInvitation).length;
  return (
    <Page
      title="Workspaces"
      description="Create a workspace for a new customer and invite its first admin. You see workspace details only, never what is inside a workspace."
    >
      <StatGrid>
        <StatCard label="Workspaces" value={workspaces.data ? list.length : "—"} icon={Building2} />
        <StatCard
          label="Waiting for first admin"
          value={workspaces.data ? waiting : "—"}
          hint="Invitation not accepted yet"
          icon={MailWarning}
          tone={waiting > 0 ? "warning" : "default"}
        />
        <StatCard
          label="Users"
          value={workspaces.data ? list.reduce((sum, item) => sum + item.userCount, 0) : "—"}
          hint="Across all workspaces, invited included"
          icon={Users}
        />
        <StatCard
          label="Session ends"
          value={
            me.data
              ? new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(
                  new Date(me.data.sessionExpiresAt),
                )
              : "—"
          }
          hint={
            me.data ? `Or after ${me.data.idleTimeoutMinutes} minutes without activity` : undefined
          }
          icon={Clock}
        />
      </StatGrid>
      {link && <OneTimeLinkPanel link={link} onDismiss={() => setLink(undefined)} />}
      <div className="grid items-start gap-6 min-[1700px]:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="order-last min-w-0 min-[1700px]:order-none">
          <QueryState
            query={workspaces}
            loading="Loading workspaces"
            isEmpty={() => list.length === 0}
            empty={
              <EmptyState title="No workspaces yet">
                Create the first one with the form on this page.
              </EmptyState>
            }
          >
            {() => (
              <Panel flush aria-label="All workspaces">
                <StackedTable>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Workspace</TableHead>
                      <TableHead>Created</TableHead>
                      <TableHead>Users</TableHead>
                      <TableHead>First admin</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {list.map((workspace) => (
                      <WorkspaceRow
                        key={workspace.id}
                        workspace={workspace}
                        onLink={setLink}
                        onRecover={() => setRecovering(workspace)}
                      />
                    ))}
                  </TableBody>
                </StackedTable>
              </Panel>
            )}
          </QueryState>
        </div>
        <Panel
          title="Create workspace"
          description="Customers can't sign up themselves."
          className="min-[1700px]:sticky min-[1700px]:top-20"
        >
          <CreateWorkspaceForm onLink={setLink} />
        </Panel>
      </div>
      {recovering && (
        <RecoveryDialog
          key={recovering.id}
          workspace={recovering}
          onClose={() => setRecovering(undefined)}
          onLink={setLink}
        />
      )}
    </Page>
  );
}

function WorkspaceRow({
  workspace,
  onLink,
  onRecover,
}: {
  workspace: OperatorWorkspace;
  onLink: (link: OneTimeLink | undefined) => void;
  onRecover: () => void;
}) {
  const client = useQueryClient();
  const [error, setError] = useState<unknown>();
  const resend = useMutation({
    mutationFn: () => resendInvitation(workspace.id),
    gcTime: 0,
    onSuccess: (invitation) => {
      onLink(invitationLink(workspace.slug, invitation));
      resend.reset();
      void client.invalidateQueries({ queryKey: ["operator", "workspaces"] });
    },
    onError: (value) => {
      setError(value);
      resend.reset();
      // Refused because it was accepted meanwhile: show the row as it now is.
      void client.invalidateQueries({ queryKey: ["operator", "workspaces"] });
    },
  });
  const admin = workspace.firstAdmin;
  return (
    <>
      <TableRow>
        <TableCell className="min-w-40">
          <p className="break-words font-medium">{workspace.name}</p>
          <p className="font-mono text-xs text-muted-foreground">{workspace.slug}</p>
        </TableCell>
        <TableCell className="whitespace-nowrap text-muted-foreground">
          <time dateTime={workspace.createdAt}>{formatDateTime(workspace.createdAt)}</time>
        </TableCell>
        <TableCell>{workspace.userCount}</TableCell>
        <TableCell className="min-w-48">
          {admin ? (
            <>
              <p className="break-all">{admin.email}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant={admin.accepted ? "secondary" : "outline"}>
                  <StatusIndicator tone={admin.accepted ? "success" : "warning"}>
                    {admin.accepted ? "Accepted" : "Not accepted yet"}
                  </StatusIndicator>
                </Badge>
                {admin.status === "disabled" && (
                  <StatusIndicator tone="danger">Deactivated</StatusIndicator>
                )}
                {!admin.accepted && admin.inviteExpiresAt && (
                  <span>Link expires {formatDateTime(admin.inviteExpiresAt)}</span>
                )}
              </div>
            </>
          ) : (
            <StatusIndicator tone="warning" className="text-muted-foreground">
              No admin
            </StatusIndicator>
          )}
        </TableCell>
        <TableCell>
          <div className="flex flex-wrap gap-2">
            {canResendInvitation(workspace) && (
              <Button
                size="sm"
                variant="outline"
                disabled={resend.isPending}
                aria-label={`Send the invitation for ${workspace.slug} again`}
                onClick={() => {
                  setError(undefined);
                  onLink(undefined);
                  resend.mutate();
                }}
              >
                <Send aria-hidden="true" />
                {resend.isPending ? "Sending…" : "Send again"}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              aria-label={`Emergency admin recovery for ${workspace.slug}`}
              onClick={onRecover}
            >
              <LifeBuoy aria-hidden="true" />
              Emergency recovery
            </Button>
          </div>
        </TableCell>
      </TableRow>
      {error != null && (
        <TableRow>
          <TableCell colSpan={5}>
            <ApiErrorPanel error={error} onRetry={() => setError(undefined)} retrying={false} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

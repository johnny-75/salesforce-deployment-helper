import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { EmptyState, LoadingRows, Page } from "@/components/layout/page";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ConnectionForm } from "@/components/sso/connection-form";
import { ConnectionPanel, type PendingCheck } from "@/components/sso/connection-panel";
import { ApiError } from "@/lib/api-client";
import { meQuery } from "@/lib/password-reset-api";
import { canManageUsers } from "@/lib/users-api";
import { ssoQuery, type SsoConnection } from "@/lib/sso-api";
import { pageHead } from "@/lib/page-head";
import { SuccessNotice } from "@/components/feedback/success-notice";

export const Route = createFileRoute("/settings/sso")({
  head: pageHead("Single sign-on"),
  component: SsoPage,
});
function SsoPage() {
  const me = useQuery(meQuery);
  const manage = canManageUsers(me.data?.permissions ?? []);
  const [editor, setEditor] = useState<{ connection?: SsoConnection } | null>(null);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<PendingCheck[]>([]);
  const connections = useQuery({
    ...ssoQuery,
    enabled: manage,
    refetchInterval: pending.length ? 2000 : false,
  });
  useEffect(() => {
    if (!pending.length || !connections.data) return;
    const remaining = pending.filter((check) => {
      const domain = connections.data?.connections
        .find((connection) => connection.id === check.id)
        ?.domains.find((domain) => domain.domain === check.domain);
      return domain && domain.lastCheckedAt === check.previous && Date.now() < check.until;
    });
    if (remaining.length !== pending.length) {
      setPending(remaining);
      setMessage("DNS check status updated. Review the domain result below.");
    }
  }, [connections.data, connections.dataUpdatedAt, pending]);
  const error = me.error ?? connections.error;
  return (
    <Page
      title="Single sign-on"
      description={
        me.data ? `Identity providers and email domains for ${me.data.tenant.name}.` : undefined
      }
      actions={
        manage && (
          <Button onClick={() => setEditor({})}>
            <Plus />
            Add connection
          </Button>
        )
      }
    >
      {error ? (
        <ApiErrorPanel
          error={error}
          onRetry={() => void (me.isError ? me.refetch() : connections.refetch())}
          retrying={me.isFetching || connections.isFetching}
        />
      ) : me.isPending ? (
        <LoadingRows label="Loading single sign-on" />
      ) : !manage ? (
        <div>
          <ApiErrorPanel
            error={
              new ApiError(
                "You do not have permission to manage single sign-on.",
                "Ask a workspace admin to manage these connections.",
              )
            }
            onRetry={() => void me.refetch()}
            retrying={me.isFetching}
          />
        </div>
      ) : connections.isPending ? (
        <LoadingRows label="Loading connections" />
      ) : (
        <>
          {message && <SuccessNotice>{message}</SuccessNotice>}
          {connections.data?.connections.map((connection) => (
            <ConnectionPanel
              key={connection.id}
              connection={connection}
              workspace={me.data?.tenant.slug ?? ""}
              onEdit={() => setEditor({ connection })}
              onRemoved={() => setMessage("Connection removed.")}
              pending={pending}
              onQueued={(check) =>
                setPending((current) => [
                  ...current.filter(
                    (existing) => !(existing.id === check.id && existing.domain === check.domain),
                  ),
                  check,
                ])
              }
            />
          ))}
          {connections.data?.connections.length === 0 && (
            <EmptyState title="No single sign-on connections.">
              Add a connection to let people sign in through your identity provider.
            </EmptyState>
          )}
        </>
      )}
      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogTitle>
            {editor?.connection ? `Edit ${editor.connection.name}` : "Add SSO connection"}
          </DialogTitle>
          <DialogDescription>
            {editor?.connection?.protocol.toUpperCase() ?? "Identity provider settings"}
          </DialogDescription>
          {editor && (
            <ConnectionForm
              key={editor.connection?.id ?? "new"}
              connection={editor.connection}
              onCancel={() => setEditor(null)}
              onSaved={(result) => {
                setMessage(`${result.name} saved.`);
                setEditor(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

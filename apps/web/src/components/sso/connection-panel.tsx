import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Pencil, Trash2, RefreshCw } from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { CopyField } from "@/components/auth/copy-field";
import { Button } from "@/components/ui/button";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api-client";
import {
  canRemoveConnection,
  hasVerifiedDomain,
  removeConnection,
  verifyDomain,
  workspaceSsoPath,
  type SsoConnection,
} from "@/lib/sso-api";

export type PendingCheck = { id: string; domain: string; previous: string | null; until: number };
export function ConnectionPanel({
  connection,
  workspace,
  onEdit,
  onRemoved,
  onQueued,
  pending,
}: {
  connection: SsoConnection;
  workspace: string;
  onEdit: () => void;
  onRemoved: () => void;
  onQueued: (check: PendingCheck) => void;
  pending: PendingCheck[];
}) {
  const [remove, setRemove] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState("");
  const client = useQueryClient();
  const deletion = useMutation({
    mutationFn: removeConnection,
    onSuccess: () => {
      setRemove(false);
      void client.invalidateQueries({ queryKey: ["sso-connections"] });
      onRemoved();
    },
    onError: setError,
  });
  const verification = useMutation({
    mutationFn: verifyDomain,
    onSuccess: (result) => {
      setMessage(`DNS check queued for ${result.domain.domain}.`);
      onQueued({
        id: connection.id,
        domain: result.domain.domain,
        previous: result.domain.lastCheckedAt,
        until: Date.now() + 60000,
      });
      void client.invalidateQueries({ queryKey: ["sso-connections"] });
    },
    onError: setError,
  });
  return (
    <section
      className="space-y-6 rounded-xl border bg-card p-5 shadow-xs sm:p-6"
      aria-label={connection.name}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="break-words text-xl font-semibold">{connection.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <span>{connection.protocol.toUpperCase()}</span>
            <StatusIndicator tone={connection.enabled ? "success" : "danger"}>
              {connection.enabled ? "Enabled" : "Disabled"}
            </StatusIndicator>
            <StatusIndicator
              tone={
                connection.enforced && connection.enabled && hasVerifiedDomain(connection)
                  ? "success"
                  : connection.enforced
                    ? "warning"
                    : "neutral"
              }
            >
              {connection.enforced ? "SSO enforced" : "Password allowed"}
            </StatusIndicator>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <a
              href={workspaceSsoPath(workspace, "/settings/sso")}
              target="_blank"
              rel="noopener noreferrer"
            >
              <ExternalLink />
              Test sign-in
            </a>
          </Button>
          <Button size="sm" variant="outline" onClick={onEdit}>
            <Pencil />
            Edit
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setError(undefined);
              setConfirmation("");
              setRemove(true);
            }}
          >
            <Trash2 />
            Remove
          </Button>
        </div>
      </div>
      {connection.enforced && (!connection.enabled || !hasVerifiedDomain(connection)) && (
        <p className="text-sm text-warning-foreground">
          SSO enforcement is not active until this connection is enabled and an email domain is
          verified.
        </p>
      )}
      {error != null && !remove && (
        <ApiErrorPanel
          error={error}
          onRetry={() => setError(undefined)}
          retrying={verification.isPending}
        />
      )}
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
      <div className="grid gap-5 sm:grid-cols-2 2xl:grid-cols-4">
        {connection.oidc && (
          <>
            <CopyField label="Redirect URI" value={connection.oidc.redirectUri} />
            <div>
              <p className="text-sm font-medium">Issuer</p>
              <p className="mt-2 break-all text-sm text-muted-foreground">
                {connection.oidc.issuer}
              </p>
            </div>
          </>
        )}
        {connection.saml && (
          <>
            <CopyField label="SP entity ID" value={connection.saml.spEntityId} />
            <CopyField label="ACS URL" value={connection.saml.acsUrl} />
            <CopyField label="Metadata URL" value={connection.saml.metadataUrl} />
            <div>
              <p className="text-sm font-medium">Certificate expires</p>
              <p className="mt-2 text-sm text-muted-foreground">
                {connection.saml.idpCertExpiresAt
                  ? new Date(connection.saml.idpCertExpiresAt).toLocaleString()
                  : "Unknown"}
              </p>
            </div>
          </>
        )}
      </div>
      <div className="space-y-5">
        <h3 className="font-semibold">Email domains</h3>
        {connection.domains.length === 0 && (
          <p className="text-sm text-muted-foreground">No email domains.</p>
        )}
        {connection.domains.map((domain) => {
          const checking = pending.some(
            (check) => check.id === connection.id && check.domain === domain.domain,
          );
          return (
            <div key={domain.domain} className="space-y-4 border-t pt-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="break-all font-medium">{domain.domain}</p>
                  <StatusIndicator
                    className="text-sm capitalize text-muted-foreground"
                    tone={
                      checking ? "warning" : domain.status === "verified" ? "success" : "warning"
                    }
                  >
                    {domain.status}
                    {checking && " · Checking…"}
                  </StatusIndicator>
                  {domain.lastCheckedAt && (
                    <p className="text-xs text-muted-foreground">
                      Last checked {new Date(domain.lastCheckedAt).toLocaleString()}
                    </p>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={verification.isPending || checking}
                  onClick={() => {
                    setError(undefined);
                    verification.mutate({ id: connection.id, domain: domain.domain });
                  }}
                >
                  <RefreshCw />
                  {checking ? "Checking…" : "Verify"}
                </Button>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <CopyField
                  label={`TXT record name for ${domain.domain}`}
                  value={domain.txtRecord.name}
                />
                <CopyField
                  label={`TXT record value for ${domain.domain}`}
                  value={domain.txtRecord.value}
                />
              </div>
              {domain.warning && (
                <ApiErrorPanel
                  error={new ApiError(domain.warning.cause, domain.warning.fix)}
                  onRetry={() => {
                    setError(undefined);
                    verification.mutate({ id: connection.id, domain: domain.domain });
                  }}
                  retrying={verification.isPending || checking}
                />
              )}
            </div>
          );
        })}
      </div>
      <Dialog
        open={remove}
        onOpenChange={(open) => {
          if (!deletion.isPending) setRemove(open);
        }}
      >
        <DialogContent>
          <DialogTitle>Remove {connection.name}</DialogTitle>
          <DialogDescription>
            Users who rely on this connection may lose their only way to sign in. Confirm they have
            another sign-in method before removing it. Existing sessions stay valid.
          </DialogDescription>
          <div className="space-y-2">
            <Label htmlFor={`remove-${connection.id}`}>Type the connection name to confirm</Label>
            <Input
              id={`remove-${connection.id}`}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </div>
          {error != null && (
            <ApiErrorPanel
              error={error}
              onRetry={() => setError(undefined)}
              retrying={deletion.isPending}
            />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={deletion.isPending}
              onClick={() => setRemove(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!canRemoveConnection(connection.name, confirmation) || deletion.isPending}
              onClick={() => {
                setError(undefined);
                deletion.mutate(connection.id);
              }}
            >
              {deletion.isPending ? "Removing…" : "Remove connection"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

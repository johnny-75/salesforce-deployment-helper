import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { omitBlankCredentials, saveConnection, type SsoConnection } from "@/lib/sso-api";

export function ConnectionForm({
  connection,
  onSaved,
  onCancel,
}: {
  connection?: SsoConnection | undefined;
  onSaved: (connection: SsoConnection) => void;
  onCancel: () => void;
}) {
  const [protocol, setProtocol] = useState<"oidc" | "saml">(connection?.protocol ?? "oidc");
  const [name, setName] = useState(connection?.name ?? "");
  const [domains, setDomains] = useState(
    connection?.domains.map((domain) => domain.domain).join("\n") ?? "",
  );
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  const [enforced, setEnforced] = useState(connection?.enforced ?? false);
  const [issuer, setIssuer] = useState(connection?.oidc?.issuer ?? "");
  const [clientId, setClientId] = useState(connection?.oidc?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [entryPoint, setEntryPoint] = useState(connection?.saml?.entryPoint ?? "");
  const [idpIssuer, setIdpIssuer] = useState(connection?.saml?.idpIssuer ?? "");
  const [idpCert, setIdpCert] = useState("");
  const [error, setError] = useState<unknown>();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: saveConnection,
    gcTime: 0,
    onSuccess: (result) => {
      setClientSecret("");
      setIdpCert("");
      mutation.reset();
      void client.invalidateQueries({ queryKey: ["sso-connections"] });
      onSaved(result);
    },
    onError: (error) => {
      setError(error);
      mutation.reset();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    const common = { name, domains: domains.split(/[\s,]+/).filter(Boolean), enabled, enforced };
    const fields =
      protocol === "oidc"
        ? { issuer, clientId, clientSecret }
        : {
            entryPoint,
            ...(idpIssuer || connection ? { idpIssuer: idpIssuer || null } : {}),
            idpCert,
          };
    const input = connection
      ? omitBlankCredentials({ ...common, ...fields })
      : { ...common, ...fields, protocol };
    mutation.mutate({ id: connection?.id, input });
  };
  return (
    <form onSubmit={submit} className="space-y-5">
      {!connection && (
        <div className="space-y-2">
          <Label>Protocol</Label>
          <Select
            value={protocol}
            onValueChange={(value) => {
              if (value === "oidc" || value === "saml") {
                setProtocol(value);
                setClientSecret("");
                setIdpCert("");
              }
            }}
          >
            <SelectTrigger aria-label="Protocol">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="oidc">OIDC</SelectItem>
              <SelectItem value="saml">SAML</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="sso-name">Connection name</Label>
        <Input
          id="sso-name"
          required
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      {protocol === "oidc" ? (
        <>
          <div className="space-y-2">
            <Label htmlFor="issuer">Issuer URL</Label>
            <Input
              id="issuer"
              type="url"
              required
              value={issuer}
              onChange={(event) => setIssuer(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="client-id">Client ID</Label>
            <Input
              id="client-id"
              required
              maxLength={500}
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="client-secret">Client secret</Label>
            <Input
              id="client-secret"
              type="password"
              autoComplete="new-password"
              required={!connection}
              maxLength={4000}
              value={clientSecret}
              onChange={(event) => setClientSecret(event.target.value)}
            />
            {connection && (
              <p className="text-sm text-muted-foreground">
                Leave blank to keep the stored secret.
              </p>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="space-y-2">
            <Label htmlFor="entry-point">Sign-in URL</Label>
            <Input
              id="entry-point"
              type="url"
              required
              value={entryPoint}
              onChange={(event) => setEntryPoint(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="idp-issuer">IdP entity ID</Label>
            <Input
              id="idp-issuer"
              maxLength={1000}
              value={idpIssuer}
              onChange={(event) => setIdpIssuer(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="idp-cert">Signing certificate (PEM)</Label>
            <Textarea
              id="idp-cert"
              required={!connection}
              maxLength={20000}
              rows={5}
              value={idpCert}
              onChange={(event) => setIdpCert(event.target.value)}
            />
            {connection && (
              <p className="text-sm text-muted-foreground">
                Leave blank to keep the stored certificate.
              </p>
            )}
          </div>
        </>
      )}
      <div className="space-y-2">
        <Label htmlFor="domains">Email domains</Label>
        <Textarea
          id="domains"
          rows={3}
          value={domains}
          onChange={(event) => setDomains(event.target.value)}
        />
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id="sso-enabled"
          checked={enabled}
          onCheckedChange={(value) => setEnabled(value === true)}
        />
        <Label htmlFor="sso-enabled">Enabled</Label>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox
          id="sso-enforced"
          checked={enforced}
          onCheckedChange={(value) => setEnforced(value === true)}
        />
        <Label htmlFor="sso-enforced">Enforce SSO</Label>
      </div>
      {enforced && (
        <p className="text-sm text-muted-foreground">
          Enforcement takes effect only when the connection is enabled and at least one email domain
          is verified. Admins can still use a password.
        </p>
      )}
      {error != null && (
        <ApiErrorPanel
          error={error}
          onRetry={() => setError(undefined)}
          retrying={mutation.isPending}
        />
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={mutation.isPending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={mutation.isPending}>
          <Save />
          {mutation.isPending ? "Saving…" : "Save connection"}
        </Button>
      </div>
    </form>
  );
}

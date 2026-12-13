import { useId, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Cloud } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { startOrgConnect, type OrgType } from "@/lib/connections-api";

const TYPES: { value: OrgType; title: string; detail: string }[] = [
  { value: "production", title: "Production", detail: "Signs in at login.salesforce.com" },
  { value: "sandbox", title: "Sandbox", detail: "Signs in at test.salesforce.com" },
];

/**
 * Starts the Salesforce approval and leaves the app for Salesforce's own sign-in page.
 * The app never sees a password. `fixedType` is set by the wizard step that needs one kind of org.
 */
export function ConnectOrgForm({
  fixedType,
  projectDraftId,
}: {
  fixedType?: OrgType;
  projectDraftId?: string;
}) {
  const id = useId();
  const [orgType, setOrgType] = useState<OrgType>(fixedType ?? "production");
  const [myDomain, setMyDomain] = useState("");
  const start = useMutation({
    mutationFn: async () => {
      return startOrgConnect({ orgType, myDomain, projectDraftId });
    },
    gcTime: 0,
    onSuccess: ({ authorizeUrl }) => window.location.assign(authorizeUrl),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    start.mutate();
  };
  const leaving = start.isPending || start.isSuccess;
  return (
    <form onSubmit={submit} className="space-y-4">
      {!fixedType && (
        <fieldset>
          <legend className="text-sm font-medium">Org type</legend>
          <div className="mt-2 grid gap-2">
            {TYPES.map((type) => (
              <label
                key={type.value}
                className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-checked:bg-accent/50"
              >
                <input
                  type="radio"
                  name={`${id}-type`}
                  className="mt-1 accent-primary"
                  checked={orgType === type.value}
                  onChange={() => setOrgType(type.value)}
                />
                <span className="min-w-0">
                  <span className="font-medium">{type.title}</span>
                  <span className="block break-words text-muted-foreground">{type.detail}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-domain`}>My Domain login address (optional)</Label>
        <Input
          id={`${id}-domain`}
          value={myDomain}
          onChange={(event) => setMyDomain(event.target.value)}
          placeholder={
            orgType === "sandbox" ? "acme--uat.sandbox.my.salesforce.com" : "acme.my.salesforce.com"
          }
          autoComplete="off"
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          Only needed when the org blocks sign-in through {""}
          {orgType === "sandbox" ? "test.salesforce.com" : "login.salesforce.com"}.
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        You approve the connection on Salesforce's own page, so this app never sees a password. Sign
        in there as a{" "}
        <strong className="font-medium text-foreground">dedicated integration user</strong> with
        "Modify Metadata Through Metadata API Functions" and "View Setup and Configuration", so the
        connection does not depend on one person's account.
      </p>
      {start.isError && (
        <ApiErrorPanel error={start.error} onRetry={() => start.mutate()} retrying={leaving} />
      )}
      <Button type="submit" disabled={leaving}>
        <Cloud />
        {leaving
          ? "Opening Salesforce…"
          : fixedType
            ? `Connect a ${fixedType === "sandbox" ? "sandbox" : "production org"}`
            : "Connect org"}
      </Button>
    </form>
  );
}

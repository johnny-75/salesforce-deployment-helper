import { useId, useState, type FormEvent } from "react";
import { Cloud } from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { ChoiceCard, ChoiceGroup } from "@/components/forms/choice-card";
import { Field } from "@/components/forms/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRedirectMutation } from "@/hooks/use-redirect-mutation";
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
  const start = useRedirectMutation(async () => {
    // orgConnectInput throws an explained error for a bad address before anything is sent.
    const { authorizeUrl } = await startOrgConnect({ orgType, myDomain, projectDraftId });
    return authorizeUrl;
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    start.mutate();
  };
  const leaving = start.leaving;
  return (
    <form onSubmit={submit} className="space-y-4">
      {!fixedType && (
        <ChoiceGroup legend="Org type">
          {TYPES.map((type) => (
            <ChoiceCard
              key={type.value}
              name={`${id}-type`}
              checked={orgType === type.value}
              onChange={() => setOrgType(type.value)}
              title={type.title}
              detail={type.detail}
            />
          ))}
        </ChoiceGroup>
      )}
      <Field
        label="My Domain login address (optional)"
        hint={`Only needed when the org blocks sign-in through ${
          orgType === "sandbox" ? "test.salesforce.com" : "login.salesforce.com"
        }.`}
      >
        {(props) => (
          <Input
            {...props}
            value={myDomain}
            onChange={(event) => setMyDomain(event.target.value)}
            placeholder={
              orgType === "sandbox"
                ? "acme--uat.sandbox.my.salesforce.com"
                : "acme.my.salesforce.com"
            }
            autoComplete="off"
            spellCheck={false}
          />
        )}
      </Field>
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

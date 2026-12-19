import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createWorkspace, invitationLink, suggestSlug, type OneTimeLink } from "@/lib/operator-api";
import { SuccessNotice } from "@/components/feedback/success-notice";
import { Field } from "@/components/forms/field";

const EMPTY = { name: "", slug: "", adminEmail: "" };

export function CreateWorkspaceForm({
  onLink,
}: {
  onLink: (link: OneTimeLink | undefined) => void;
}) {
  const client = useQueryClient();
  const [form, setForm] = useState(EMPTY);
  // Until the operator types a slug themselves, it follows the company name.
  const [slugEdited, setSlugEdited] = useState(false);
  const [error, setError] = useState<unknown>();
  const [created, setCreated] = useState("");
  const create = useMutation({
    mutationFn: createWorkspace,
    gcTime: 0,
    onSuccess: (result) => {
      onLink(invitationLink(result.workspace.slug, result.invitation));
      setCreated(`${result.workspace.name} was created.`);
      setForm(EMPTY);
      setSlugEdited(false);
      create.reset();
      void client.invalidateQueries({ queryKey: ["operator", "workspaces"] });
    },
    onError: (value) => {
      setError(value);
      create.reset();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(undefined);
    setCreated("");
    onLink(undefined);
    create.mutate(form);
  };
  return (
    <form onSubmit={submit} className="space-y-4" aria-label="Create workspace">
      <div className="grid items-start gap-4 md:max-[1699px]:grid-cols-3">
        <Field label="Company name" id="workspace-name">
          {(props) => (
            <Input
              {...props}
              required
              maxLength={100}
              placeholder="Northwind Traders"
              value={form.name}
              onChange={(e) =>
                setForm({
                  ...form,
                  name: e.target.value,
                  slug: slugEdited ? form.slug : suggestSlug(e.target.value),
                })
              }
            />
          )}
        </Field>
        <Field
          label="Workspace slug"
          id="workspace-slug"
          hint="Used at sign-in. 3–40 lowercase letters, digits and dashes."
        >
          {(props) => (
            <Input
              {...props}
              required
              autoCapitalize="none"
              spellCheck={false}
              placeholder="northwind"
              className="font-mono"
              value={form.slug}
              onChange={(e) => {
                setSlugEdited(true);
                setForm({ ...form, slug: e.target.value });
              }}
            />
          )}
        </Field>
        <Field
          label="First admin's email"
          id="workspace-admin"
          hint="They are invited as admin and invite everyone else themselves."
        >
          {(props) => (
            <Input
              {...props}
              type="email"
              required
              placeholder="olivia@northwind.test"
              value={form.adminEmail}
              onChange={(e) => setForm({ ...form, adminEmail: e.target.value })}
            />
          )}
        </Field>
      </div>
      {error != null && (
        <ApiErrorPanel error={error} onRetry={() => setError(undefined)} retrying={false} />
      )}
      {created && <SuccessNotice>{created}</SuccessNotice>}
      <Button type="submit" disabled={create.isPending} className="w-full sm:w-auto">
        <Plus aria-hidden="true" />
        {create.isPending ? "Creating…" : "Create workspace"}
      </Button>
    </form>
  );
}

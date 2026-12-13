import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createWorkspace, invitationLink, suggestSlug, type OneTimeLink } from "@/lib/operator-api";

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
        <div className="space-y-1.5">
          <Label htmlFor="workspace-name">Company name</Label>
          <Input
            id="workspace-name"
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
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="workspace-slug">Workspace slug</Label>
          <Input
            id="workspace-slug"
            required
            autoCapitalize="none"
            spellCheck={false}
            placeholder="northwind"
            aria-describedby="workspace-slug-help"
            className="font-mono"
            value={form.slug}
            onChange={(e) => {
              setSlugEdited(true);
              setForm({ ...form, slug: e.target.value });
            }}
          />
          <p id="workspace-slug-help" className="text-xs text-muted-foreground">
            Used at sign-in. 3–40 lowercase letters, digits and dashes.
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="workspace-admin">First admin's email</Label>
          <Input
            id="workspace-admin"
            type="email"
            required
            placeholder="olivia@northwind.test"
            value={form.adminEmail}
            onChange={(e) => setForm({ ...form, adminEmail: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            They are invited as admin and invite everyone else themselves.
          </p>
        </div>
      </div>
      {error != null && (
        <ApiErrorPanel error={error} onRetry={() => setError(undefined)} retrying={false} />
      )}
      {created && (
        <p role="status" className="text-sm text-success">
          {created}
        </p>
      )}
      <Button type="submit" disabled={create.isPending} className="w-full sm:w-auto">
        <Plus aria-hidden="true" />
        {create.isPending ? "Creating…" : "Create workspace"}
      </Button>
    </form>
  );
}

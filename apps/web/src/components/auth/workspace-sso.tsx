import { useState, type FormEvent } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { workspaceSsoPath } from "@/lib/sso-api";

export function WorkspaceSso({ returnTo }: { returnTo: string }) {
  const [open, setOpen] = useState(false);
  const [workspace, setWorkspace] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (workspace.trim()) window.location.assign(workspaceSsoPath(workspace, returnTo));
  };
  if (!open)
    return (
      <Button variant="outline" className="mt-6" onClick={() => setOpen(true)}>
        <ArrowRight />
        Sign in with SSO
      </Button>
    );
  return (
    <form onSubmit={submit} className="mt-6 space-y-4 border-t pt-6">
      <div className="space-y-2">
        <Label htmlFor="sso-workspace">Workspace</Label>
        <Input
          id="sso-workspace"
          required
          pattern="[a-z0-9-]+"
          value={workspace}
          onChange={(event) => setWorkspace(event.target.value)}
          autoComplete="organization"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit">
          <ArrowRight />
          Continue with SSO
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiError } from "@/lib/api-client";
import { orgConnectionsQuery, orgLabel, selectableRepositoriesQuery } from "@/lib/connections-api";
import {
  changedSettings,
  checkSettings,
  makeDefaultValidationOrg,
  saveProject,
  settingsOf,
  toggleValidationOrg,
  type Project,
  type ProjectSettings,
} from "@/lib/projects-api";
import { SettingsFields } from "./settings-fields";
import { Field } from "@/components/forms/field";

/** Changes a project's settings; only what differs is sent, and the API checks each change. */
export function ProjectEditDialog({
  project,
  open,
  onClose,
  onSaved,
}: {
  project: Project;
  open: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const client = useQueryClient();
  const repositories = useQuery({ ...selectableRepositoriesQuery, enabled: open });
  const orgs = useQuery({ ...orgConnectionsQuery, enabled: open });
  const [value, setValue] = useState<ProjectSettings>(() => settingsOf(project));
  const [error, setError] = useState<unknown>();
  const list = orgs.data?.connections ?? [];
  const production = list.filter(
    (org) => org.orgType === "production" || org.id === project.prodOrg.id,
  );
  const sandboxes = list.filter(
    (org) => org.orgType === "sandbox" && org.id !== value.prodOrgConnectionId,
  );
  const repos = repositories.data?.repositories ?? [];
  const maxApiVersion =
    list.find((org) => org.id === value.prodOrgConnectionId)?.maxApiVersion ??
    (value.prodOrgConnectionId === project.prodOrg.id ? project.prodOrg.maxApiVersion : null);
  const save = useMutation({
    mutationFn: async () => {
      const next = {
        ...value,
        name: value.name.trim(),
        releaseBranchPattern: value.releaseBranchPattern.trim(),
      };
      if (!next.name)
        throw new ApiError("The project has no name.", "Enter a name of 1 to 100 characters.");
      if (next.validationOrgConnectionIds.length === 0)
        throw new ApiError(
          "No validation sandbox is chosen.",
          "Pick at least one sandbox to validate releases in.",
        );
      checkSettings(next, maxApiVersion);
      const changes = changedSettings(settingsOf(project), next);
      if (Object.keys(changes).length === 0) return null;
      return saveProject({ id: project.id, changes });
    },
    onMutate: () => setError(undefined),
    onSuccess: (saved) => {
      if (saved) {
        client.setQueryData(["projects", saved.id], saved);
        void client.invalidateQueries({ queryKey: ["projects"], exact: true });
        void client.invalidateQueries({ queryKey: ["audit-events"] });
      }
      onSaved(saved ? "Settings saved." : "Nothing was changed.");
    },
    onError: setError,
  });
  const toggle = (ids: () => string[]) => {
    try {
      setError(undefined);
      setValue({ ...value, validationOrgConnectionIds: ids() });
    } catch (problem) {
      setError(problem);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogTitle>Edit {project.name}</DialogTitle>
        <DialogDescription>
          Each change is checked like in the New project wizard and recorded in the audit log.
        </DialogDescription>
        <form
          className="space-y-5"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
            <Field label="Project name" id="edit-name" className="md:col-span-2">
              {(props) => (
                <Input
                  {...props}
                  value={value.name}
                  maxLength={100}
                  onChange={(event) => setValue({ ...value, name: event.target.value })}
                />
              )}
            </Field>
            <Field label="Repository" id="edit-repository">
              {(props) => (
                <Select
                  value={value.repoConnectionId ?? ""}
                  onValueChange={(repoConnectionId) => setValue({ ...value, repoConnectionId })}
                >
                  <SelectTrigger {...props}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {!repos.some((repository) => repository.id === project.repository.id) && (
                      <SelectItem value={project.repository.id}>
                        {project.repository.fullName}
                      </SelectItem>
                    )}
                    {repos.map((repository) => (
                      <SelectItem key={repository.id} value={repository.id}>
                        {repository.fullName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            <Field label="Production org" id="edit-production">
              {(props) => (
                <Select
                  value={value.prodOrgConnectionId ?? ""}
                  onValueChange={(prodOrgConnectionId) =>
                    setValue({
                      ...value,
                      prodOrgConnectionId,
                      validationOrgConnectionIds: value.validationOrgConnectionIds.filter(
                        (id) => id !== prodOrgConnectionId,
                      ),
                    })
                  }
                >
                  <SelectTrigger {...props}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {!production.some((org) => org.id === project.prodOrg.id) && (
                      <SelectItem value={project.prodOrg.id}>
                        {project.prodOrg.orgName ?? project.prodOrg.orgId}
                      </SelectItem>
                    )}
                    {production.map((org) => (
                      <SelectItem key={org.id} value={org.id}>
                        {orgLabel(org)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
            <fieldset className="md:col-span-2">
              <legend className="text-sm font-medium">Validation sandboxes</legend>
              <p className="text-xs text-muted-foreground">
                One to ten; the first one ticked is the default.
              </p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {sandboxes.map((org) => {
                  const position = value.validationOrgConnectionIds.indexOf(org.id);
                  return (
                    <div
                      key={org.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border p-3 text-sm"
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                        <input
                          type="checkbox"
                          className="accent-primary"
                          checked={position >= 0}
                          onChange={() =>
                            toggle(() =>
                              toggleValidationOrg(value.validationOrgConnectionIds, org.id),
                            )
                          }
                        />
                        <span className="min-w-0 break-words font-medium">{orgLabel(org)}</span>
                      </label>
                      {position === 0 && (
                        <span className="text-xs text-muted-foreground">Default</span>
                      )}
                      {position > 0 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            toggle(() =>
                              makeDefaultValidationOrg(value.validationOrgConnectionIds, org.id),
                            )
                          }
                        >
                          Make default
                        </Button>
                      )}
                    </div>
                  );
                })}
                {orgs.isSuccess && sandboxes.length === 0 && (
                  <p className="text-sm text-muted-foreground">No sandbox is connected.</p>
                )}
              </div>
            </fieldset>
          </div>
          <SettingsFields
            value={value}
            onChange={(settings) => setValue({ ...value, ...settings })}
            maxApiVersion={maxApiVersion}
          />
          {(error ?? orgs.error ?? repositories.error) !== undefined &&
            (error ?? orgs.error ?? repositories.error) !== null && (
              <ApiErrorPanel
                error={error ?? orgs.error ?? repositories.error}
                onRetry={() => setError(undefined)}
                retrying={false}
              />
            )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save settings"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

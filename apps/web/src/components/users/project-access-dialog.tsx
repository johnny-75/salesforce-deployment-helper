import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { QueryState } from "@/components/feedback/query-state";
import { ChoiceCard, ChoiceGroup } from "@/components/forms/choice-card";
import { NativeSelect } from "@/components/forms/native-select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  PROJECT_ROLES,
  PROJECT_ROLE_LABELS,
  projectsQuery,
  type ProjectRole,
} from "@/lib/projects-api";
import { setUserProjectAccess, type WorkspaceUser } from "@/lib/users-api";

/**
 * Lets an admin choose "All projects" (the user's workspace role everywhere) or "Selected
 * projects" with a role in each. Saving replaces the user's list.
 */
export function ProjectAccessDialog({
  user,
  onClose,
  onSaved,
}: {
  user: WorkspaceUser;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const client = useQueryClient();
  const projects = useQuery(projectsQuery);
  const [access, setAccess] = useState(user.projectAccess);
  const [roles, setRoles] = useState<Map<string, ProjectRole>>(
    () => new Map(user.projects.map((project) => [project.id, project.role])),
  );
  const save = useMutation({
    mutationFn: () =>
      setUserProjectAccess(
        user.id,
        access === "all"
          ? { access: "all" }
          : {
              access: "selected",
              projects: [...roles].map(([projectId, role]) => ({ projectId, role })),
            },
      ),
    onSuccess: (saved) => {
      void client.invalidateQueries({ queryKey: ["users"] });
      void client.invalidateQueries({ queryKey: ["projects"] });
      onSaved(
        saved.projectAccess === "all"
          ? `${user.email} now has their workspace role in every project.`
          : `${user.email} now has access to ${saved.projects.length} selected ${saved.projects.length === 1 ? "project" : "projects"} only.`,
      );
    },
  });
  const isAdmin = user.role === "admin";
  const toggle = (projectId: string, on: boolean) =>
    setRoles((current) => {
      const next = new Map(current);
      if (on) next.set(projectId, current.get(projectId) ?? "developer");
      else next.delete(projectId);
      return next;
    });
  const setRole = (projectId: string, role: ProjectRole) =>
    setRoles((current) => new Map(current).set(projectId, role));
  const noneChosen = access === "selected" && roles.size === 0;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>Projects and roles</DialogTitle>
        <DialogDescription className="break-words">
          Choose which projects {user.email} works in. Connections, users and the audit log stay
          workspace-wide.
        </DialogDescription>
        {isAdmin ? (
          <p className="rounded-lg border p-3 text-sm text-muted-foreground">
            Admins always have access to every project. To limit this user to some projects, change
            their workspace role first.
          </p>
        ) : (
          <>
            <ChoiceGroup legend="Access" className="sm:grid-cols-2">
              <ChoiceCard
                name={`access-${user.id}`}
                checked={access === "all"}
                onChange={() => setAccess("all")}
                disabled={save.isPending}
                title="All projects"
                detail={`Their workspace role (${user.role.replaceAll("_", " ")}) in every project, including new ones.`}
              />
              <ChoiceCard
                name={`access-${user.id}`}
                checked={access === "selected"}
                onChange={() => setAccess("selected")}
                disabled={save.isPending}
                title="Selected projects"
                detail="Only the projects below, with a role in each. Other projects stay hidden."
              />
            </ChoiceGroup>
            {access === "selected" && (
              <QueryState
                query={projects}
                loading="Loading projects"
                rows={3}
                isEmpty={(data) => data.projects.length === 0}
                empty={
                  <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                    There are no projects yet. Create one first, or choose All projects.
                  </p>
                }
              >
                {(data) => (
                  <fieldset className="min-w-0">
                    <legend className="text-sm font-medium">Projects</legend>
                    <ul className="mt-2 space-y-2">
                      {data.projects.map((project) => {
                        const role = roles.get(project.id);
                        return (
                          <li
                            key={project.id}
                            className="flex flex-wrap items-center gap-2 rounded-lg border p-3 has-checked:border-primary has-checked:bg-accent/50"
                          >
                            <label className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-3 text-sm">
                              <input
                                type="checkbox"
                                className="accent-primary"
                                checked={role !== undefined}
                                disabled={save.isPending}
                                onChange={(event) => toggle(project.id, event.target.checked)}
                              />
                              <span className="min-w-0 break-words font-medium">
                                {project.name}
                              </span>
                            </label>
                            {role && (
                              <NativeSelect
                                aria-label={`Role in ${project.name}`}
                                className="h-10 w-full sm:w-44"
                                value={role}
                                disabled={save.isPending}
                                onChange={(event) => {
                                  const next = PROJECT_ROLES.find((r) => r === event.target.value);
                                  if (next) setRole(project.id, next);
                                }}
                              >
                                {PROJECT_ROLES.map((r) => (
                                  <option key={r} value={r}>
                                    {PROJECT_ROLE_LABELS[r]}
                                  </option>
                                ))}
                              </NativeSelect>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </fieldset>
                )}
              </QueryState>
            )}
            {noneChosen && (
              <p className="text-sm text-muted-foreground">
                With no projects chosen, {user.email} sees no projects at all.
              </p>
            )}
          </>
        )}
        {save.error != null && (
          <ApiErrorPanel
            error={save.error}
            onRetry={() => save.mutate()}
            retrying={save.isPending}
          />
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          {!isAdmin && (
            <Button disabled={save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

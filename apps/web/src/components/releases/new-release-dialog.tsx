import { type FormEvent, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { Field } from "@/components/forms/field";
import { NativeSelect } from "@/components/forms/native-select";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api-client";
import { shortSha } from "@/lib/format";
import { projectsQuery } from "@/lib/projects-api";
import {
  baseCommitProblem,
  branchMatchesPattern,
  canCreateReleases,
  createRelease,
} from "@/lib/releases-api";

/**
 * Creates a release from a branch. The base commit is required for a project's first release
 * (nothing has been deployed through the app yet) and optional otherwise.
 */
export function NewReleaseDialog({
  open,
  onClose,
  projectId: fixedProjectId,
}: {
  open: boolean;
  onClose: () => void;
  /** Set on a project's page: the project is not asked for. */
  projectId?: string;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const projects = useQuery({ ...projectsQuery, enabled: open });
  // Only projects the user may create releases in (their role there, for users limited to some).
  const list = (projects.data?.projects ?? []).filter((p) => canCreateReleases(p.permissions));
  const [picked, setPicked] = useState("");
  const [branch, setBranch] = useState("");
  const [baseSha, setBaseSha] = useState("");
  const projectId = fixedProjectId ?? (picked || list[0]?.id || "");
  const project = list.find((p) => p.id === projectId);
  const firstRelease = project ? project.lastDeployedCommitSha === null : false;

  const create = useMutation({
    mutationFn: () => {
      if (!project) {
        return Promise.reject(
          new ApiError("No project is chosen.", "Pick the project the release belongs to."),
        );
      }
      const problem = baseCommitProblem(baseSha, !firstRelease);
      if (problem) return Promise.reject(new ApiError("The base commit is not usable.", problem));
      return createRelease({ projectId: project.id, branch, baseSha });
    },
    onSuccess: (release) => {
      client.setQueryData(["releases", release.id], release);
      void client.invalidateQueries({ queryKey: ["releases", "list"] });
      onClose();
      void navigate({ to: "/releases/$releaseId", params: { releaseId: release.id } });
    },
  });

  const trimmed = branch.trim();
  const offPattern =
    project && trimmed !== "" && !branchMatchesPattern(project.releaseBranchPattern, trimmed);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>New release</DialogTitle>
        <DialogDescription>
          The app compares the branch with the commit production runs and lists every component it
          changes, so you don&apos;t maintain package.xml by hand.
        </DialogDescription>
        <form
          className="space-y-5"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            create.mutate();
          }}
        >
          {!fixedProjectId && (
            <Field label="Project">
              {(props) => (
                <NativeSelect
                  {...props}
                  className="h-10"
                  value={projectId}
                  disabled={projects.isPending}
                  onChange={(event) => setPicked(event.target.value)}
                >
                  {projects.isPending && <option value="">Loading projects…</option>}
                  {list.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
          <Field
            label="Release branch"
            hint={
              offPattern ? (
                <span className="text-destructive">
                  Release branches of {project.name} match{" "}
                  <code className="font-mono">{project.releaseBranchPattern}</code>.
                </span>
              ) : project ? (
                <>
                  Must match <code className="font-mono">{project.releaseBranchPattern}</code>.
                </>
              ) : undefined
            }
          >
            {(props) => (
              <Input
                {...props}
                className="h-10 font-mono"
                value={branch}
                maxLength={255}
                autoComplete="off"
                spellCheck={false}
                placeholder="release/1.4"
                onChange={(event) => setBranch(event.target.value)}
              />
            )}
          </Field>
          <Field
            label={firstRelease ? "Base commit" : "Base commit (optional)"}
            hint={
              firstRelease
                ? "This is the project's first release, so the app has no deployed commit to compare with. Enter the commit production matches now; only changes after it go into the release."
                : project?.lastDeployedCommitSha
                  ? `Leave empty to compare with the last deployed commit, ${shortSha(project.lastDeployedCommitSha)}.`
                  : undefined
            }
          >
            {(props) => (
              <Input
                {...props}
                className="h-10 font-mono"
                value={baseSha}
                maxLength={40}
                autoComplete="off"
                spellCheck={false}
                placeholder="a1b2c3d"
                required={firstRelease}
                onChange={(event) => setBaseSha(event.target.value)}
              />
            )}
          </Field>
          {(create.error ?? projects.error) && (
            <ApiErrorPanel
              error={create.error ?? projects.error}
              onRetry={() => (create.error ? create.reset() : void projects.refetch())}
              retrying={projects.isFetching}
            />
          )}
          <DialogFooter className="flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={create.isPending || !project}>
              {create.isPending ? "Creating…" : "Create release"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

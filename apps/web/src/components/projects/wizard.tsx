import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Check, Github, Loader, Lock, TriangleAlert, X } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { ConnectOrgForm } from "@/components/connections/connect-org-form";
import { ExplainedNotice } from "@/components/connections/explained-notice";
import { EmptyState, Panel } from "@/components/layout/page";
import { formatDateTime } from "@/components/releases/labels";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ApiError } from "@/lib/api-client";
import {
  orgConnectionsQuery,
  orgLabel,
  selectableRepositoriesQuery,
  startGithubInstall,
  type OrgType,
} from "@/lib/connections-api";
import {
  STEP_LABELS,
  WIZARD_STEPS,
  cancelDraft,
  checkSettings,
  draftIsWaiting,
  finishDraft,
  makeDefaultValidationOrg,
  problemsToShow,
  saveDraft,
  startDraft,
  stepOfProblem,
  toggleValidationOrg,
  type DraftChanges,
  type ProjectDraft,
  type WizardStep,
} from "@/lib/projects-api";
import { OrgChoices } from "./org-choices";
import { SettingsFields, type SettingsValue } from "./settings-fields";

/**
 * The New project wizard. Its progress lives in a draft on the server, so leaving for Salesforce
 * or GitHub and coming back (or returning within 24 hours) resumes where the user was.
 * Without a draft it shows the first step; the draft is started when the name is saved.
 */
export function ProjectWizard({
  draft,
  onChanged,
}: {
  draft?: ProjectDraft;
  /** Called after every save, so the page can drop what the last approval added to its address. */
  onChanged?: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>();
  const [cancelling, setCancelling] = useState(false);
  const step: WizardStep = draft?.step ?? "name";
  const index = WIZARD_STEPS.indexOf(step);

  const save = useMutation({
    mutationFn: (changes: DraftChanges) => {
      if (!draft)
        throw new ApiError("This wizard has not been started.", "Enter a name and continue.");
      return saveDraft({ id: draft.id, changes });
    },
    onMutate: () => setError(undefined),
    onSuccess: (saved) => {
      client.setQueryData(["project-drafts", saved.id], saved);
      void client.invalidateQueries({ queryKey: ["project-drafts"], exact: true });
      onChanged?.();
    },
    onError: setError,
  });
  const goTo = (target: WizardStep, changes: DraftChanges = {}) =>
    save.mutate({ ...changes, step: target });
  const cancel = useMutation({
    mutationFn: () => cancelDraft(draft?.id ?? ""),
    onSuccess: () => {
      client.removeQueries({ queryKey: ["project-drafts"] });
      void navigate({ to: "/projects" });
    },
    onError: (failure) => {
      setCancelling(false);
      setError(failure);
    },
  });
  const problems = draft ? problemsToShow(draft) : [];
  const busy = save.isPending;

  return (
    <div className="space-y-6">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5" aria-label="Steps">
        {WIZARD_STEPS.map((name, position) => {
          const state = position < index ? "done" : position === index ? "current" : "ahead";
          const flagged = problems.some((problem) => stepOfProblem(problem.field) === name);
          return (
            <li key={name}>
              <button
                type="button"
                disabled={state !== "done" || busy}
                aria-current={state === "current" ? "step" : undefined}
                onClick={() => goTo(name)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-xl border bg-card p-3 text-left text-sm shadow-xs",
                  state === "current" && "border-primary ring-1 ring-primary",
                  state === "done" && "hover:bg-accent/50",
                  state === "ahead" && "text-muted-foreground",
                )}
              >
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                    flagged
                      ? "bg-warning/20 text-warning-foreground"
                      : state === "ahead"
                        ? "bg-muted"
                        : "bg-primary text-primary-foreground",
                  )}
                >
                  {flagged ? (
                    <TriangleAlert size={14} aria-label="Needs attention" />
                  ) : state === "done" ? (
                    <Check size={14} aria-label="Done" />
                  ) : (
                    position + 1
                  )}
                </span>
                <span className="min-w-0 truncate font-medium">{STEP_LABELS[name]}</span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          {draft?.lastError && (
            <ExplainedNotice
              tone="danger"
              title="The last connection from this wizard did not finish"
              cause={draft.lastError.cause}
              fix={draft.lastError.fix}
            />
          )}
          {error !== undefined && (
            <ApiErrorPanel error={error} onRetry={() => setError(undefined)} retrying={false} />
          )}
          {step === "name" && <NameStep draft={draft} onError={setError} />}
          {draft && step === "repository" && (
            <RepositoryStep draft={draft} busy={busy} save={save.mutateAsync} goTo={goTo} />
          )}
          {draft && step === "production_org" && (
            <OrgStep
              draft={draft}
              busy={busy}
              wanted="production"
              save={save.mutateAsync}
              goTo={goTo}
            />
          )}
          {draft && step === "validation_orgs" && (
            <OrgStep
              draft={draft}
              busy={busy}
              wanted="sandbox"
              save={save.mutateAsync}
              goTo={goTo}
            />
          )}
          {draft && step === "settings" && (
            <SettingsStep draft={draft} busy={busy} goTo={goTo} onError={setError} />
          )}
        </div>

        <Panel title="So far" description="Nothing is a project until you finish.">
          {draft ? (
            <Summary draft={draft} />
          ) : (
            <p className="text-sm text-muted-foreground">
              Your choices appear here as you go. You can leave and come back within 24 hours.
            </p>
          )}
          {draft && (
            <div className="mt-5 space-y-3 border-t pt-4">
              <p className="text-xs text-muted-foreground">
                Kept until {formatDateTime(draft.expiresAt)}; every save keeps it another 24 hours.
              </p>
              <Button variant="outline" size="sm" onClick={() => setCancelling(true)}>
                <X />
                Cancel this wizard
              </Button>
            </div>
          )}
        </Panel>
      </div>

      <Dialog open={cancelling} onOpenChange={setCancelling}>
        <DialogContent>
          <DialogTitle>Cancel this wizard?</DialogTitle>
          <DialogDescription>
            What you entered is deleted and no project is created. Orgs and repositories you
            connected stay connected.
          </DialogDescription>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelling(false)}>
              Keep working
            </Button>
            <Button
              variant="destructive"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              {cancel.isPending ? "Cancelling…" : "Cancel wizard"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type Save = (changes: DraftChanges) => Promise<ProjectDraft>;
type GoTo = (step: WizardStep, changes?: DraftChanges) => void;

function StepCard({
  title,
  description,
  children,
  back,
  next,
}: {
  title: string;
  description: string;
  children: ReactNode;
  back?: ReactNode;
  next: ReactNode;
}) {
  return (
    <Panel title={title} description={description}>
      <div className="space-y-5">{children}</div>
      <div className="mt-6 flex flex-wrap justify-between gap-2 border-t pt-4">
        <div>{back}</div>
        <div>{next}</div>
      </div>
    </Panel>
  );
}

function BackButton({ to, goTo, busy }: { to: WizardStep; goTo: GoTo; busy: boolean }) {
  return (
    <Button type="button" variant="outline" disabled={busy} onClick={() => goTo(to)}>
      <ArrowLeft />
      Back
    </Button>
  );
}

function NameStep({
  draft,
  onError,
}: {
  draft?: ProjectDraft | undefined;
  onError: (error: unknown) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(draft?.values.name ?? "");
  /** A draft started by a first attempt whose name was refused: reuse it instead of starting another. */
  const started = useRef<string | undefined>(draft?.id);
  const submit = useMutation({
    mutationFn: async () => {
      const value = name.trim();
      if (!value || value.length > 100)
        throw new ApiError(
          value ? "The name is too long." : "The project has no name yet.",
          "Enter a name of 1 to 100 characters.",
        );
      started.current ??= (await startDraft()).id;
      return saveDraft({ id: started.current, changes: { name: value, step: "repository" } });
    },
    onMutate: () => onError(undefined),
    onSuccess: (saved) => {
      client.setQueryData(["project-drafts", saved.id], saved);
      void client.invalidateQueries({ queryKey: ["project-drafts"], exact: true });
      if (!draft)
        void navigate({
          to: "/projects/new/$draftId",
          params: { draftId: saved.id },
          replace: true,
        });
    },
    onError,
  });
  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        submit.mutate();
      }}
    >
      <StepCard
        title="Name the project"
        description="A project ties one repository to one production org. Names are unique in your workspace."
        next={
          <Button type="submit" disabled={submit.isPending}>
            {submit.isPending ? "Saving…" : "Continue"}
            <ArrowRight />
          </Button>
        }
      >
        <div className="max-w-xl space-y-1.5">
          <Label htmlFor="project-name">Project name</Label>
          <Input
            id="project-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={100}
            placeholder="Sales Cloud"
            autoFocus
          />
        </div>
      </StepCard>
    </form>
  );
}

/** Shown instead of the connect buttons to people who may create projects but not manage connections. */
function AskAdmin({ draft, what }: { draft: ProjectDraft; what: string }) {
  const admins = draft.connections.admins;
  return (
    <div className="rounded-lg border bg-muted/40 p-4 text-sm">
      <p className="font-medium">Ask an admin to {what}</p>
      <p className="mt-1 text-muted-foreground">
        Only workspace admins can do this. This wizard is kept, so you can carry on here once it is
        done.
      </p>
      {admins.length > 0 ? (
        <ul className="mt-3 space-y-1">
          {admins.map((admin) => (
            <li key={admin.id} className="break-words">
              <span className="font-medium">{admin.name ?? admin.email}</span>
              {admin.name && <span className="text-muted-foreground"> · {admin.email}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-muted-foreground">
          Your workspace's admins are listed under Users.
        </p>
      )}
    </div>
  );
}

function RepositoryStep({
  draft,
  busy,
  save,
  goTo,
}: {
  draft: ProjectDraft;
  busy: boolean;
  save: Save;
  goTo: GoTo;
}) {
  const waiting = draftIsWaiting(draft);
  const repositories = useQuery({
    ...selectableRepositoriesQuery,
    refetchInterval: waiting ? 2000 : false,
  });
  const synced = draft.awaitingInstallation?.synced;
  const refetch = repositories.refetch;
  useEffect(() => {
    if (synced) void refetch();
  }, [synced, refetch]);
  const install = useMutation({
    mutationFn: () => startGithubInstall({ projectDraftId: draft.id }),
    gcTime: 0,
    onSuccess: ({ installUrl }) => window.location.assign(installUrl),
  });
  const leaving = install.isPending || install.isSuccess;
  const newest = draft.awaitingInstallation?.id;
  const list = [...(repositories.data?.repositories ?? [])].sort(
    (a, b) => Number(b.gitInstallationId === newest) - Number(a.gitInstallationId === newest),
  );
  /** Shown at once while the choice is being saved. */
  const [picking, setPicking] = useState<string | null>(null);
  const chosen = picking ?? draft.values.repoConnectionId;
  const pick = (id: string) => {
    setPicking(id);
    void save({ repoConnectionId: id })
      .catch(() => {})
      .finally(() => setPicking(null));
  };
  return (
    <StepCard
      title="Choose the repository"
      description="Only repositories the GitHub App was installed on can be chosen, so the app cannot read the rest of your code."
      back={<BackButton to="name" goTo={goTo} busy={busy} />}
      next={
        <Button disabled={!chosen || busy} onClick={() => goTo("production_org")}>
          Continue
          <ArrowRight />
        </Button>
      }
    >
      {draft.awaitingInstallation && (
        <p role="status" className="flex items-center gap-2 text-sm">
          {waiting && <Loader size={16} aria-hidden="true" className="animate-spin" />}
          {waiting
            ? `Listing the repositories of ${draft.awaitingInstallation.accountLogin} on GitHub…`
            : `The GitHub App is installed on ${draft.awaitingInstallation.accountLogin}. ${
                chosen ? "Its repository is selected." : "Pick one of its repositories below."
              }`}
        </p>
      )}
      {repositories.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : repositories.isError ? (
        <ApiErrorPanel
          error={repositories.error}
          onRetry={() => void repositories.refetch()}
          retrying={repositories.isFetching}
        />
      ) : list.length === 0 ? (
        <EmptyState title="No repository can be chosen yet.">
          The GitHub App has to be installed on the repository this project releases from.
        </EmptyState>
      ) : (
        <ul className="grid gap-2 lg:grid-cols-2">
          {list.map((repository) => (
            <li key={repository.id}>
              <label className="flex h-full cursor-pointer items-start gap-3 rounded-lg border p-4 text-sm has-checked:border-primary has-checked:bg-accent/40">
                <input
                  type="radio"
                  name="repository"
                  className="mt-1 accent-primary"
                  aria-label={repository.fullName}
                  checked={chosen === repository.id}
                  disabled={busy}
                  onChange={() => pick(repository.id)}
                />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 font-medium">
                    {repository.private && (
                      <Lock size={14} aria-label="Private" className="text-muted-foreground" />
                    )}
                    <span className="break-all">{repository.fullName}</span>
                  </span>
                  <span className="block text-muted-foreground">
                    Default branch {repository.defaultBranch ?? "not read yet"}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {install.isError && (
        <ApiErrorPanel error={install.error} onRetry={() => install.mutate()} retrying={leaving} />
      )}
      {draft.connections.canManage ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-4 text-sm">
          <p className="min-w-0 flex-1 basis-64 text-muted-foreground">
            {list.length ? "Repository not listed? " : ""}Install the GitHub App and choose "Only
            select repositories". You come back to this step with everything kept.
          </p>
          <Button variant="outline" disabled={leaving} onClick={() => install.mutate()}>
            <Github />
            {leaving ? "Opening GitHub…" : "Install GitHub App"}
          </Button>
        </div>
      ) : (
        <AskAdmin
          draft={draft}
          what={
            list.length
              ? "add another repository, if yours is not listed"
              : "install the GitHub App on a repository"
          }
        />
      )}
    </StepCard>
  );
}

function OrgStep({
  draft,
  busy,
  wanted,
  save,
  goTo,
}: {
  draft: ProjectDraft;
  busy: boolean;
  wanted: OrgType;
  save: Save;
  goTo: GoTo;
}) {
  const production = wanted === "production";
  const orgs = useQuery({
    ...orgConnectionsQuery,
    refetchInterval: (query) =>
      query.state.data?.connections.some((org) => org.status === "checking") ? 2000 : false,
  });
  const list = orgs.data?.connections ?? [];
  const saved = production
    ? draft.values.prodOrgConnectionId
      ? [draft.values.prodOrgConnectionId]
      : []
    : draft.values.validationOrgConnectionIds;
  /** Shown at once while the choice is being saved. */
  const [picking, setPicking] = useState<string[] | null>(null);
  const selected = picking ?? saved;
  const [connecting, setConnecting] = useState(false);
  const [refused, setRefused] = useState<unknown>();
  const change = (ids: () => string[]) => {
    setRefused(undefined);
    try {
      const next = ids();
      setPicking(next);
      void save(
        production
          ? { prodOrgConnectionId: next[0] ?? null }
          : { validationOrgConnectionIds: next },
      )
        .catch(() => {})
        .finally(() => setPicking(null));
    } catch (problem) {
      setRefused(problem);
    }
  };
  const suitable = list.some((org) => org.orgType === wanted);
  const shared = draft.sharedOrgs.filter((org) => selected.includes(org.orgConnectionId));
  return (
    <StepCard
      title={production ? "Choose the production org" : "Choose validation sandboxes"}
      description={
        production
          ? "Where this project's releases are deployed. It must be a production org."
          : "Releases are validated here before production. Pick one to ten sandboxes; the first is the default."
      }
      back={
        <BackButton to={production ? "repository" : "production_org"} goTo={goTo} busy={busy} />
      }
      next={
        <Button
          disabled={selected.length === 0 || busy}
          onClick={() => goTo(production ? "validation_orgs" : "settings")}
        >
          Continue
          <ArrowRight />
        </Button>
      }
    >
      {refused !== undefined && (
        <ApiErrorPanel error={refused} onRetry={() => setRefused(undefined)} retrying={false} />
      )}
      {orgs.isPending ? (
        <Skeleton className="h-20 w-full" />
      ) : orgs.isError ? (
        <ApiErrorPanel
          error={orgs.error}
          onRetry={() => void orgs.refetch()}
          retrying={orgs.isFetching}
        />
      ) : (
        <>
          {!suitable && (
            <EmptyState
              title={
                production ? "No production org is connected yet." : "No sandbox is connected yet."
              }
            >
              {production
                ? "Connect the org this project deploys to."
                : "Connect at least one sandbox to validate releases in."}
            </EmptyState>
          )}
          {list.length > 0 && (
            <OrgChoices
              orgs={list}
              wanted={wanted}
              selected={selected}
              excluded={production ? null : draft.values.prodOrgConnectionId}
              disabled={busy}
              onToggle={(id) =>
                change(() => (production ? [id] : toggleValidationOrg(selected, id)))
              }
              onMakeDefault={(id) => change(() => makeDefaultValidationOrg(selected, id))}
            />
          )}
        </>
      )}
      {shared.map((org) => (
        <ExplainedNotice
          key={org.orgConnectionId}
          tone="warning"
          title="This org is shared"
          cause={org.message}
        />
      ))}
      {draft.connections.canManage ? (
        connecting ? (
          <div className="rounded-lg border bg-muted/40 p-4">
            <ConnectOrgForm fixedType={wanted} projectDraftId={draft.id} />
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-4 text-sm">
            <p className="min-w-0 flex-1 basis-64 text-muted-foreground">
              {suitable ? "Org not listed? " : ""}Connect{" "}
              {production ? "a production org" : "a sandbox"} with Salesforce's own sign-in. You
              come back to this step with everything kept, and the new org already selected.
            </p>
            <Button variant="outline" onClick={() => setConnecting(true)}>
              Connect org
            </Button>
          </div>
        )
      ) : (
        <AskAdmin
          draft={draft}
          what={
            suitable
              ? `connect another ${production ? "production org" : "sandbox"}, if yours is not listed`
              : `connect ${production ? "an org" : "a sandbox"}`
          }
        />
      )}
    </StepCard>
  );
}

function SettingsStep({
  draft,
  busy,
  goTo,
  onError,
}: {
  draft: ProjectDraft;
  busy: boolean;
  goTo: GoTo;
  onError: (error: unknown) => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [value, setValue] = useState<SettingsValue>({
    releaseBranchPattern: draft.values.releaseBranchPattern,
    apiVersion: draft.values.apiVersion,
    mode: draft.values.mode,
    policy: draft.values.policy,
  });
  const finish = useMutation({
    mutationFn: async () => {
      const settings = { ...value, releaseBranchPattern: value.releaseBranchPattern.trim() };
      checkSettings(settings, draft.defaultApiVersion);
      const saved = await saveDraft({ id: draft.id, changes: { ...settings, step: "settings" } });
      client.setQueryData(["project-drafts", saved.id], saved);
      return finishDraft(draft.id);
    },
    onMutate: () => onError(undefined),
    onSuccess: (project) => {
      client.removeQueries({ queryKey: ["project-drafts"] });
      client.setQueryData(["projects", project.id], project);
      void client.invalidateQueries({ queryKey: ["projects"], exact: true });
      void navigate({
        to: "/projects/$projectId",
        params: { projectId: project.id },
        search: { created: true },
      });
    },
    onError: (failure) => {
      onError(failure);
      // The draft lists every problem, not only the first one the API refused with.
      void client.invalidateQueries({ queryKey: ["project-drafts", draft.id] });
    },
  });
  return (
    <StepCard
      title="Settings"
      description="How releases of this project are cut, tested and shipped. You can change these later."
      back={<BackButton to="validation_orgs" goTo={goTo} busy={busy || finish.isPending} />}
      next={
        <Button disabled={busy || finish.isPending} onClick={() => finish.mutate()}>
          <Check />
          {finish.isPending ? "Creating…" : "Create project"}
        </Button>
      }
    >
      <SettingsFields value={value} onChange={setValue} maxApiVersion={draft.defaultApiVersion} />
    </StepCard>
  );
}

function Summary({ draft }: { draft: ProjectDraft }) {
  const repositories = useQuery(selectableRepositoriesQuery);
  const orgs = useQuery(orgConnectionsQuery);
  const orgName = (id: string) => {
    const org = orgs.data?.connections.find((connection) => connection.id === id);
    return org ? orgLabel(org) : "Chosen";
  };
  const repository = repositories.data?.repositories.find(
    (candidate) => candidate.id === draft.values.repoConnectionId,
  );
  const problems = problemsToShow(draft);
  return (
    <div className="space-y-4">
      <dl className="space-y-3 text-sm">
        <Row label="Name">{draft.values.name}</Row>
        <Row label="Repository">
          {draft.values.repoConnectionId ? (repository?.fullName ?? "Chosen") : null}
        </Row>
        <Row label="Production org">
          {draft.values.prodOrgConnectionId ? orgName(draft.values.prodOrgConnectionId) : null}
        </Row>
        <Row label="Validation sandboxes">
          {draft.values.validationOrgConnectionIds.length
            ? draft.values.validationOrgConnectionIds.map(orgName).join(", ")
            : null}
        </Row>
      </dl>
      {draft.sharedOrgs.map((org) => (
        <ExplainedNotice key={org.orgConnectionId} tone="warning" cause={org.message} />
      ))}
      {problems.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">To fix before the project can be created</p>
          {problems.map((problem) => (
            <ExplainedNotice
              key={`${problem.field}-${problem.code}`}
              tone="warning"
              title={STEP_LABELS[stepOfProblem(problem.field)]}
              cause={problem.cause}
              fix={problem.fix}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd
        className={cn("break-words font-medium", !children && "font-normal text-muted-foreground")}
      >
        {children || "Not chosen yet"}
      </dd>
    </div>
  );
}

/** For pages that open a wizard that is gone: the link back to where a new one starts. */
export function BackToProjects() {
  return (
    <Button variant="outline" asChild>
      <Link to="/projects">
        <ArrowLeft />
        Back to projects
      </Link>
    </Button>
  );
}

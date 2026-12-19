import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { ExplainedNotice } from "@/components/feedback/explained-notice";
import { BackToProjects, ProjectWizard } from "@/components/projects/wizard";
import { WizardPage } from "@/components/projects/wizard-page";
import { Skeleton } from "@/components/ui/skeleton";
import { callbackError, callbackSearchSchema } from "@/lib/connections-api";
import { meQuery } from "@/lib/password-reset-api";
import { canManageProjects, draftIsWaiting, draftQuery } from "@/lib/projects-api";
import { pageHead } from "@/lib/page-head";
import { SuccessNotice } from "@/components/feedback/success-notice";

export const Route = createFileRoute("/projects/new/$draftId")({
  validateSearch: (search) => callbackSearchSchema.parse(search),
  head: pageHead("New project"),
  component: DraftPage,
});

function DraftPage() {
  const { draftId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const client = useQueryClient();
  const me = useQuery(meQuery);
  const allowed = canManageProjects(me.data?.permissions ?? []);
  const draft = useQuery({
    ...draftQuery(draftId),
    enabled: allowed,
    refetchInterval: (query) =>
      query.state.data && draftIsWaiting(query.state.data) ? 2000 : false,
  });
  // Coming back from Salesforce or GitHub: the org or installation is new to the lists on screen.
  const returned = search.orgConnectionId ?? search.gitInstallationId;
  useEffect(() => {
    if (!returned) return;
    void client.invalidateQueries({ queryKey: ["org-connections"] });
    void client.invalidateQueries({ queryKey: ["repo-connections"] });
  }, [client, returned]);
  // The draft keeps the same failure in lastError; the address is used only if it has none.
  const failure = draft.data?.lastError
    ? null
    : callbackError(search, search.gitInstallationId ? "GitHub" : "Salesforce");
  return (
    <WizardPage>
      {me.data && !allowed ? (
        <div className="space-y-4">
          <ExplainedNotice
            tone="danger"
            title="You can't create projects"
            cause="Only admins and release managers can create projects, so this wizard can't be opened with your role."
            fix="Ask a workspace admin to create the project, or to give you the release manager role."
          />
          <BackToProjects />
        </div>
      ) : draft.isError ? (
        <div className="space-y-4">
          <ApiErrorPanel
            error={draft.error}
            onRetry={() => void draft.refetch()}
            retrying={draft.isFetching}
          />
          <BackToProjects />
        </div>
      ) : !draft.data ? (
        <div className="space-y-3" role="status" aria-label="Loading the wizard">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          {failure && (
            <ExplainedNotice
              tone="danger"
              title="The connection did not finish"
              cause={failure.reason}
              fix={failure.nextStep}
            />
          )}
          {search.orgConnectionId && !search.error && (
            <SuccessNotice>
              The org is connected and selected. We are checking it; this takes a few seconds.
            </SuccessNotice>
          )}
          <ProjectWizard
            key={`${draft.data.id}-${draft.data.step}`}
            draft={draft.data}
            onChanged={() => {
              if (Object.values(search).some(Boolean))
                void navigate({
                  to: "/projects/new/$draftId",
                  params: { draftId },
                  search: {},
                  replace: true,
                });
            }}
          />
        </>
      )}
    </WizardPage>
  );
}

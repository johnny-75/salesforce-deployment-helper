import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { BackLink, LoadingRows, Page } from "@/components/layout/page";
import { ApiError } from "@/lib/api-client";
import { meQuery } from "@/lib/password-reset-api";
import { canManageProjects } from "@/lib/projects-api";

/** The frame of both wizard addresses; people who can't create projects get an explanation instead. */
export function WizardPage({ children }: { children: ReactNode }) {
  const me = useQuery(meQuery);
  const manage = canManageProjects(me.data?.permissions ?? []);
  return (
    <Page
      title="New project"
      description="Name → repository → production org → sandboxes (optional) → settings. Your progress is saved at every step."
      back={<BackLink to="/projects">Projects</BackLink>}
    >
      {me.isPending ? (
        <LoadingRows label="Loading the wizard" />
      ) : me.isError || !manage ? (
        <ApiErrorPanel
          error={
            me.error ??
            new ApiError(
              "Your role cannot create projects.",
              "Ask an admin or release manager in your workspace to create it, or to change your role.",
            )
          }
          onRetry={() => void me.refetch()}
          retrying={me.isFetching}
        />
      ) : (
        children
      )}
    </Page>
  );
}

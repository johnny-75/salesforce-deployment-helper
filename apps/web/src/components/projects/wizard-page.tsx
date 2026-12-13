import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { ApiErrorPanel } from "@/components/api-error-panel";
import { Page } from "@/components/layout/page";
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
      description="Name → repository → production org → validation sandboxes → settings. Your progress is saved at every step."
      back={
        <Link
          to="/projects"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Projects
        </Link>
      }
    >
      {me.isPending ? (
        <p role="status">Loading…</p>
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

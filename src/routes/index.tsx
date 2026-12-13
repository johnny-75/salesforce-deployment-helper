import { createFileRoute, Link } from "@tanstack/react-router";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { ArrowRight, RefreshCw, ShieldCheck } from "lucide-react";
import { z } from "zod";
import { SessionMenu } from "@/components/auth/session-menu";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api-client";

const healthOptions = queryOptions({
  queryKey: ["health"],
  queryFn: ({ signal }) => apiGet("/api/health", z.object({ status: z.string() }), signal),
  staleTime: 30_000,
  retry: false,
});

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Salesforce Prod Deployment Helper" },
      { name: "description", content: "Salesforce Prod Deployment Helper application status." },
      { property: "og:title", content: "Salesforce Prod Deployment Helper" },
      {
        property: "og:description",
        content: "Salesforce Prod Deployment Helper application status.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

function Index() {
  const health = useQuery(healthOptions);
  return (
    <main className="deployment-shell">
      <header className="deployment-header">
        <div className="deployment-mark">
          <ShieldCheck size={28} aria-hidden="true" />
        </div>
        <span className="deployment-wordmark">Salesforce</span>
        <span className="deployment-environment">FOUNDATIONS</span>
        <SessionMenu />
      </header>
      <section className="deployment-content">
        <h1>
          Salesforce Prod
          <br />
          Deployment Helper
        </h1>
        <Button asChild className="mt-8">
          <Link to="/releases">
            View releases <ArrowRight aria-hidden="true" />
          </Link>
        </Button>
        <div className="deployment-health" role="status" aria-live="polite">
          <span className="health-indicator" aria-hidden="true" />
          <p>
            API status:{" "}
            <strong>
              {health.isFetching
                ? "checking…"
                : health.isError
                  ? "unreachable"
                  : health.data?.status}
            </strong>
          </p>
          <Button
            variant="ghost"
            size="icon"
            title="Check API status"
            aria-label="Check API status"
            disabled={health.isFetching}
            onClick={() => void health.refetch()}
          >
            <RefreshCw className={health.isFetching ? "animate-spin" : ""} />
          </Button>
        </div>
      </section>
    </main>
  );
}

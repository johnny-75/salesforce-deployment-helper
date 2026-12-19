import type { ReactNode } from "react";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { LoadingRows } from "@/components/layout/page";
import type { QueryLike } from "@/lib/queries";

/**
 * Every query on a page goes through the same four states: loading skeleton, explained error
 * with "Try again", empty state, then the content.
 *
 * ```tsx
 * <QueryState query={projects} loading="Loading projects" isEmpty={(d) => !d.projects.length}
 *   empty={<EmptyState title="No projects yet.">…</EmptyState>}>
 *   {(data) => <ProjectsTable projects={data.projects} />}
 * </QueryState>
 * ```
 */
export function QueryState<T>({
  query,
  loading,
  rows = 2,
  rowHeight = "h-12",
  isEmpty,
  empty,
  children,
}: {
  query: QueryLike<T>;
  /** What the skeleton announces, such as "Loading projects". */
  loading: string;
  rows?: number;
  /** Tailwind height class for each skeleton row, close to the real content's height. */
  rowHeight?: string;
  isEmpty?: (data: T) => boolean;
  empty?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <LoadingRows label={loading} rows={rows} rowHeight={rowHeight} />;
  if (query.isError || query.data === undefined) {
    return (
      <ApiErrorPanel
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (empty !== undefined && isEmpty?.(query.data)) return <>{empty}</>;
  return <>{children(query.data)}</>;
}

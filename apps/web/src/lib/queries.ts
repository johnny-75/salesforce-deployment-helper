/** The parts of a TanStack Query result that a loading/error/empty view needs. */
export type QueryLike<T> = {
  data: T | undefined;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
};

/**
 * Several queries as one: loading until all have data, failed if any failed (retrying only the
 * failed ones). For pages that need two lists before they can show anything.
 */
export function combineQueries<T extends readonly unknown[]>(
  ...queries: { [K in keyof T]: QueryLike<T[K]> }
): QueryLike<T> {
  const failed = queries.filter((query) => query.isError);
  const ready = queries.every((query) => query.data !== undefined);
  return {
    data: ready ? (queries.map((query) => query.data) as unknown as T) : undefined,
    isPending: queries.some((query) => query.isPending),
    isError: failed.length > 0,
    error: failed[0]?.error ?? null,
    isFetching: queries.some((query) => query.isFetching),
    refetch: () => failed.forEach((query) => void query.refetch()),
  };
}

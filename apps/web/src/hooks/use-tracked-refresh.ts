import { useCallback, useEffect, useState } from "react";
import { useQuery, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";

/** How often a page polls while the worker is busy on something it asked for. */
export const POLL_INTERVAL_MS = 2_000;
/** How long the page waits for a queued job before it stops polling. */
export const MAX_WAIT_MS = 60_000;

/**
 * A check or sync asked for from the page: wait until its timestamp changes, at most a minute.
 * `previous` is the timestamp when it was asked for.
 */
export type PendingRefresh = { id: string; previous: string | null; until: number };

export function stillWaiting(
  pending: PendingRefresh,
  current: string | null | undefined,
  now: number,
): boolean {
  return current !== undefined && current === pending.previous && now < pending.until;
}

/**
 * A list query for things the worker refreshes in the background (org checks, repository syncs).
 * Call `track(item)` after the API accepts a "check again": the query polls until that item's
 * `stamp` changes or a minute passes. `pollWhile` keeps polling for other reasons (an item that
 * is still `checking`).
 */
export function useTrackedRefresh<
  TData,
  TItem extends { id: string },
  TKey extends QueryKey = QueryKey,
>({
  query,
  items,
  stamp,
  pollWhile,
}: {
  query: UseQueryOptions<TData, Error, TData, TKey>;
  items: (data: TData) => readonly TItem[];
  stamp: (item: TItem) => string | null;
  pollWhile?: (data: TData) => boolean;
}) {
  const [pending, setPending] = useState<PendingRefresh[]>([]);
  const result = useQuery({
    ...query,
    refetchInterval: (current) => {
      const data = current.state.data;
      return pending.length || (data !== undefined && pollWhile?.(data)) ? POLL_INTERVAL_MS : false;
    },
  });

  const { data, dataUpdatedAt } = result;
  useEffect(() => {
    if (!pending.length || data === undefined) return;
    const list = items(data);
    const remaining = pending.filter((check) => {
      const item = list.find((candidate) => candidate.id === check.id);
      return stillWaiting(check, item && stamp(item), Date.now());
    });
    if (remaining.length !== pending.length) setPending(remaining);
    // `items` and `stamp` are read fresh each time; re-run only when new data arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, dataUpdatedAt, pending]);

  const track = useCallback(
    (item: TItem) =>
      setPending((current) => [
        ...current.filter((existing) => existing.id !== item.id),
        { id: item.id, previous: stamp(item), until: Date.now() + MAX_WAIT_MS },
      ]),
    [stamp],
  );
  const isWaiting = (id: string) => pending.some((check) => check.id === id);
  // Not spread: TanStack Query only re-renders for the result fields a component reads.
  return { query: result, track, isWaiting };
}

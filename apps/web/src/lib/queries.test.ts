import { describe, expect, it, vi } from "vitest";
import { combineQueries, type QueryLike } from "./queries";

function query<T>(state: Partial<QueryLike<T>>): QueryLike<T> {
  return {
    data: undefined,
    isPending: false,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
    ...state,
  };
}

describe("combineQueries", () => {
  it("has data only once every query has data", () => {
    expect(combineQueries(query({ data: 1 }), query({ isPending: true })).data).toBeUndefined();
    const both = combineQueries(query({ data: 1 }), query({ data: "a" }));
    expect(both.data).toEqual([1, "a"]);
    expect(both.isPending).toBe(false);
  });
  it("reports the first failure and retries only the failed queries", () => {
    const ok = query({ data: 1 });
    const failed = query<number>({ isError: true, error: new Error("down") });
    const combined = combineQueries(ok, failed);
    expect(combined.isError).toBe(true);
    expect(combined.error).toEqual(new Error("down"));
    combined.refetch();
    expect(failed.refetch).toHaveBeenCalledOnce();
    expect(ok.refetch).not.toHaveBeenCalled();
  });
});

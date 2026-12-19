import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryState } from "@/components/feedback/query-state";
import { ChoiceCard } from "@/components/forms/choice-card";
import { Field } from "@/components/forms/field";
import { Fact, Facts } from "@/components/layout/page";
import { ApiError } from "@/lib/api-client";
import type { QueryLike } from "@/lib/queries";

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

const view = (state: Partial<QueryLike<string[]>>) =>
  render(
    <QueryState
      query={query(state)}
      loading="Loading things"
      isEmpty={(data) => data.length === 0}
      empty={<p>Nothing here</p>}
    >
      {(data) => <p>{data.join(", ")}</p>}
    </QueryState>,
  );

describe("QueryState", () => {
  it("shows a labelled skeleton while loading", () => {
    view({ isPending: true });
    expect(screen.getByRole("status", { name: "Loading things" })).toBeTruthy();
  });
  it("shows the cause and next step of an error, with a retry", () => {
    const refetch = vi.fn();
    view({ isError: true, error: new ApiError("The API is down.", "Try later."), refetch });
    expect(screen.getByRole("alert").textContent).toContain("The API is down.");
    expect(screen.getByRole("alert").textContent).toContain("Try later.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledOnce();
  });
  it("shows the empty state, then the content", () => {
    const { unmount } = view({ data: [] });
    expect(screen.getByText("Nothing here")).toBeTruthy();
    unmount();
    view({ data: ["a", "b"] });
    expect(screen.getByText("a, b")).toBeTruthy();
  });
});

describe("Field", () => {
  it("labels its control and describes it with the hint", () => {
    render(
      <Field label="Name" hint="Shown to everyone.">
        {(props) => <input {...props} />}
      </Field>,
    );
    const hint = screen.getByLabelText("Name").getAttribute("aria-describedby");
    expect(hint && document.getElementById(hint)?.textContent).toBe("Shown to everyone.");
  });
});

describe("ChoiceCard", () => {
  it("reports the new checked state", () => {
    const onChange = vi.fn();
    render(<ChoiceCard type="checkbox" checked={false} onChange={onChange} title="Admins" />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Admins" }));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe("Fact", () => {
  it("shows the fallback when there is no value", () => {
    render(
      <Facts>
        <Fact label="Repository" fallback="Not chosen yet">
          {null}
        </Fact>
      </Facts>,
    );
    expect(screen.getByText("Not chosen yet")).toBeTruthy();
  });
});

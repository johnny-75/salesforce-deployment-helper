import { describe, expect, it } from "vitest";
import { pageHead } from "./page-head";

describe("pageHead", () => {
  it("names the page after the product", () => {
    expect(pageHead("Projects")()).toEqual({
      meta: [{ title: "Projects · Salesforce Prod Deployment Helper" }],
    });
  });
  it("keeps token pages' URLs out of Referer and operator pages out of search engines", () => {
    expect(pageHead("Sign in", { noReferrer: true, operator: true })().meta).toEqual([
      { title: "Sign in · Operator console" },
      { name: "referrer", content: "no-referrer" },
      { name: "robots", content: "noindex" },
    ]);
  });
  it("adds a description when given", () => {
    expect(pageHead("Audit log", { description: "Who did what." })().meta).toContainEqual({
      name: "description",
      content: "Who did what.",
    });
  });
});

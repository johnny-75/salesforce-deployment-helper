import { describe, expect, it } from "vitest";
import { formatDateTime, plural, shortSha } from "./format";

describe("format", () => {
  it("formats a timestamp and returns null for none or an invalid one", () => {
    expect(formatDateTime("2026-12-19T09:30:00Z")).toMatch(/2026/);
    expect(formatDateTime(null)).toBeNull();
    expect(formatDateTime("not a date")).toBeNull();
  });
  it("shortens a SHA and pluralises a count", () => {
    expect(shortSha("0123456789abcdef")).toBe("0123456");
    expect(plural(1, "repository", "repositories")).toBe("1 repository");
    expect(plural(3, "project")).toBe("3 projects");
  });
});

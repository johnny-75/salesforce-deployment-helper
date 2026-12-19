/** Display formatting shared by every page. Keep page-specific labels next to their feature. */

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A timestamp as "Dec 19, 2026, 9:30 AM" in the reader's locale; null when absent or invalid. */
export function formatDateTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : dateTime.format(date);
}

/** A Git commit SHA shortened the way GitHub shows it. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/** "1 repository", "3 repositories": a count with its noun, singular or plural. */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

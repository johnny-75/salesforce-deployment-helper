import { useId, type ReactNode } from "react";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ArrowLeft, type LucideIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** The body of every signed-in page: heading row, then content that fills the width. */
export function Page({
  title,
  description,
  actions,
  back,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto w-full max-w-screen-2xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      {back && <div className="mb-3">{back}</div>}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
          {description && (
            <p className="mt-1.5 max-w-3xl break-words text-sm text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className="mt-6 flex flex-col gap-6">{children}</div>
    </main>
  );
}

/** A card. `flush` drops the padding so a table or list can reach the edges. */
export function Panel({
  title,
  description,
  action,
  flush,
  className,
  children,
  ...rest
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  flush?: boolean;
  className?: string;
  children: ReactNode;
  "aria-label"?: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={title && !rest["aria-label"] ? id : undefined}
      className={cn("min-w-0 rounded-xl border bg-card text-card-foreground shadow-xs", className)}
      {...rest}
    >
      {title && (
        <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
          <div className="min-w-0">
            <h2 id={id} className="break-words font-semibold">
              {title}
            </h2>
            {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
          </div>
          {action}
        </div>
      )}
      <div
        className={
          flush
            ? "overflow-hidden rounded-b-xl [&_td:first-child]:pl-5 [&_td:last-child]:pr-5 [&_th:first-child]:pl-5 [&_th:last-child]:pr-5 [&_thead]:bg-muted/50"
            : "p-5"
        }
      >
        {children}
      </div>
    </section>
  );
}

const TONES = {
  default: "bg-accent text-accent-foreground",
  success: "bg-success/10 text-success",
  warning: "bg-warning/20 text-warning-foreground",
  danger: "bg-destructive/10 text-destructive",
} as const;

/** One number with its label; a row of these opens most pages. */
export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon: LucideIcon;
  tone?: keyof typeof TONES;
}) {
  return (
    <div className="flex h-full items-start gap-3 rounded-xl border bg-card p-4 shadow-xs sm:gap-4 sm:p-5">
      <span
        className={cn(
          "hidden size-10 shrink-0 items-center justify-center rounded-lg min-[420px]:flex",
          TONES[tone],
        )}
      >
        <Icon size={20} aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-0.5 truncate text-2xl font-semibold tracking-tight">{value}</p>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">{children}</div>;
}

export function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed bg-card/60 p-10 text-center">
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

/** Skeleton rows while something loads; `label` is what screen readers hear. */
export function LoadingRows({
  label,
  rows = 2,
  rowHeight = "h-12",
}: {
  label: string;
  rows?: number;
  rowHeight?: string;
}) {
  return (
    <div className="space-y-3" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className={cn("w-full", rowHeight)} />
      ))}
    </div>
  );
}

/** The small link above a page title that leads back to its parent list (`Page`'s `back`). */
export function BackLink({
  children,
  ...link
}: Pick<LinkProps, "to" | "params" | "search"> & { children: ReactNode }) {
  return (
    <Link
      {...link}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft size={14} aria-hidden="true" />
      {children}
    </Link>
  );
}

const FACT_LAYOUTS = {
  /** One fact under another, values emphasised: a side panel or a summary. */
  stack: "space-y-3 [&_dd]:font-medium",
  /** Two or three columns of small labels: details inside a card. */
  grid: "grid gap-x-6 gap-y-2 sm:grid-cols-2 2xl:grid-cols-3 [&_dd]:break-all [&_dt]:text-xs",
} as const;

/** Label/value pairs. Wrap `Fact`s in it; the same look wherever details are listed. */
export function Facts({
  layout = "stack",
  className,
  children,
}: {
  layout?: keyof typeof FACT_LAYOUTS;
  className?: string;
  children: ReactNode;
}) {
  return <dl className={cn("text-sm", FACT_LAYOUTS[layout], className)}>{children}</dl>;
}

/** One label and its value. An empty value shows `fallback` in muted text. */
export function Fact({
  label,
  fallback,
  children,
}: {
  label: string;
  fallback?: string;
  children: ReactNode;
}) {
  const empty = children === null || children === undefined || children === "";
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">
        {empty && fallback ? (
          <span className="font-normal text-muted-foreground">{fallback}</span>
        ) : (
          children
        )}
      </dd>
    </div>
  );
}

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type StatusTone = "success" | "danger" | "warning" | "neutral";

const DOT_STYLES: Record<StatusTone, string> = {
  success: "bg-success",
  danger: "bg-destructive",
  warning: "bg-warning",
  neutral: "bg-muted-foreground",
};

export function StatusIndicator({
  tone = "neutral",
  children,
  className,
}: {
  tone?: StatusTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex max-w-full items-center gap-2 align-middle", className)}>
      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", DOT_STYLES[tone])} />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}

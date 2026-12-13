import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { StatusIndicator } from "@/components/ui/status-indicator";
import type { ReleaseState, Severity } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SEVERITY_LABELS, STATE_LABELS } from "./labels";

const SEVERITY_STYLE: Record<Severity, string> = {
  pass: "border-success/30 bg-success/10 text-success",
  warning: "border-warning/50 bg-warning/15 text-warning-foreground",
  blocker: "border-destructive/30 bg-destructive/10 text-destructive",
};

const SEVERITY_ICON = { pass: CircleCheck, warning: TriangleAlert, blocker: CircleAlert } as const;

export function SeverityBadge({
  severity,
  count,
  muted,
}: {
  severity: Severity;
  count?: number;
  muted?: boolean;
}) {
  const Icon = SEVERITY_ICON[severity];
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1 whitespace-nowrap shadow-none",
        muted ? "text-muted-foreground" : SEVERITY_STYLE[severity],
      )}
    >
      <Icon size={12} aria-hidden="true" />
      {count === undefined
        ? SEVERITY_LABELS[severity]
        : `${count} ${SEVERITY_LABELS[severity].toLowerCase()}${count === 1 ? "" : "s"}`}
    </Badge>
  );
}

const STATE_STYLE: Record<ReleaseState, string> = {
  draft: "text-muted-foreground",
  checking: "border-warning/50 bg-warning/15 text-warning-foreground",
  ready: "border-success/30 bg-success/10 text-success",
  approved: "border-success/30 bg-success/10 text-success",
  backing_up: "border-warning/50 bg-warning/15 text-warning-foreground",
  deploying: "border-warning/50 bg-warning/15 text-warning-foreground",
  deployed: "border-success/30 bg-success/10 text-success",
  failed: "border-destructive/30 bg-destructive/10 text-destructive",
};

export function StateBadge({ state }: { state: ReleaseState }) {
  return (
    <Badge variant="outline" className={cn("whitespace-nowrap shadow-none", STATE_STYLE[state])}>
      <StatusIndicator
        tone={
          state === "failed"
            ? "danger"
            : state === "draft"
              ? "neutral"
              : ["ready", "approved", "deployed"].includes(state)
                ? "success"
                : "warning"
        }
      >
        {STATE_LABELS[state]}
      </StatusIndicator>
    </Badge>
  );
}

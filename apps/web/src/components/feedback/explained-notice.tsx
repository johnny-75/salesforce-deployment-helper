import type { ReactNode } from "react";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/** A problem the API explained: what is wrong and what to do next. Red stops work, amber only warns. */
export function ExplainedNotice({
  tone,
  title,
  cause,
  fix,
  children,
  className,
}: {
  tone: "danger" | "warning";
  title?: ReactNode;
  cause: ReactNode;
  fix?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const Icon = tone === "danger" ? CircleAlert : TriangleAlert;
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-3 rounded-lg border p-4 text-sm",
        tone === "danger"
          ? "border-destructive/30 bg-destructive/5"
          : "border-warning/50 bg-warning/10",
        className,
      )}
    >
      <Icon
        size={18}
        aria-hidden="true"
        className={cn(
          "mt-0.5 shrink-0",
          tone === "danger" ? "text-destructive" : "text-warning-foreground",
        )}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        {title && <p className="font-semibold">{title}</p>}
        <p className="break-words">{cause}</p>
        {fix && (
          <p className="break-words">
            <span className="font-semibold">Next step: </span>
            {fix}
          </p>
        )}
        {children}
      </div>
    </div>
  );
}

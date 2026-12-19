import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A one-line confirmation that something worked, announced to screen readers. */
export function SuccessNotice({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <p role="status" className={cn("text-sm text-success", className)}>
      {children}
    </p>
  );
}

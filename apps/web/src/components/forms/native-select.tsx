import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A plain `<select>` styled like `Input`. Use it for filters and long option lists; use the
 * Radix `Select` from `ui/select` where the options need icons or rich content.
 */
export function NativeSelect({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

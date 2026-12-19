import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toApiError } from "@/lib/api-client";

export function ApiErrorPanel({
  error,
  onRetry,
  retrying,
}: {
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
}) {
  const apiError = toApiError(error);
  return (
    <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-5">
      <div className="flex items-start gap-3">
        <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1 space-y-2 text-sm">
          <p className="break-words">
            <span className="font-semibold">Cause: </span>
            {apiError.reason}
          </p>
          <p className="break-words">
            <span className="font-semibold">Next step: </span>
            {apiError.nextStep}
          </p>
          <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
            {retrying ? "Trying again…" : "Try again"}
          </Button>
        </div>
      </div>
    </div>
  );
}

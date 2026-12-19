import { useId, useState } from "react";
import { Copy, Check } from "lucide-react";
import { ApiError } from "@/lib/api-client";
import { ApiErrorPanel } from "@/components/feedback/api-error-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function CopyField({ label, value }: { label: string; value: string }) {
  const id = useId();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<unknown>();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setError(undefined);
    } catch {
      setError(
        new ApiError("The value could not be copied.", "Select the value and copy it manually."),
      );
    }
  };
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          readOnly
          onFocus={(event) => event.target.select()}
          className="min-w-0"
        />
        <Button
          variant="outline"
          size="icon"
          aria-label={`Copy ${label}`}
          title={copied ? "Copied" : `Copy ${label}`}
          onClick={() => void copy()}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
      {copied && (
        <p role="status" className="text-sm text-muted-foreground">
          Copied.
        </p>
      )}
      {error != null && (
        <ApiErrorPanel error={error} onRetry={() => void copy()} retrying={false} />
      )}
    </div>
  );
}

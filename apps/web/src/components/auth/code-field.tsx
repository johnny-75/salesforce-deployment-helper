import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** One field for the authenticator code, optionally switchable to a recovery code. */
export function CodeField({
  value,
  onChange,
  recovery,
  onToggleRecovery,
}: {
  value: string;
  onChange: (value: string) => void;
  recovery: boolean;
  /** Leave out where a recovery code is not accepted. */
  onToggleRecovery?: (() => void) | undefined;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor="verification-code">{recovery ? "Recovery code" : "Authenticator code"}</Label>
      <Input
        id="verification-code"
        autoComplete="one-time-code"
        inputMode={recovery ? "text" : "numeric"}
        pattern={recovery ? "[a-zA-Z0-9]{5}-?[a-zA-Z0-9]{5}" : "[0-9]{3} ?[0-9]{3}"}
        placeholder={recovery ? "xxxxx-xxxxx" : "6 digits"}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {onToggleRecovery && (
        <Button type="button" variant="link" className="px-0" onClick={onToggleRecovery}>
          {recovery ? "Use an authenticator code" : "Use a recovery code"}
        </Button>
      )}
    </div>
  );
}

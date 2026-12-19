import { useId, type ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/** What `Field` hands its control so the label and hint are wired up for screen readers. */
export type FieldControlProps = { id: string; "aria-describedby"?: string };

/**
 * A label, one control and an optional hint underneath. Spread the props onto the control:
 *
 * ```tsx
 * <Field label="Company name" hint="Shown to everyone in the workspace.">
 *   {(props) => <Input {...props} value={name} onChange={…} />}
 * </Field>
 * ```
 */
export function Field({
  label,
  hint,
  id: fixedId,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  /** Only when something else (a test, a dialog's initial focus) needs a known id. */
  id?: string;
  className?: string;
  children: (props: FieldControlProps) => ReactNode;
}) {
  const generated = useId();
  const id = fixedId ?? generated;
  const hintId = `${id}-hint`;
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children(hint ? { id, "aria-describedby": hintId } : { id })}
      {hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

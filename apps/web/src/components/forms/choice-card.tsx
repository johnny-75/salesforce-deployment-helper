import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A radio button or checkbox drawn as a bordered card that highlights when chosen. Use it for
 * every "pick one of these" or "pick any of these" list, so they all look and behave alike.
 * `title`/`detail` cover the usual case; `children` takes richer content (an org summary).
 */
export function ChoiceCard({
  type = "radio",
  name,
  checked,
  onChange,
  disabled,
  title,
  detail,
  label,
  children,
  className,
}: {
  type?: "radio" | "checkbox";
  name?: string | undefined;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Disables the input only; add `className="opacity-60"` for a choice that can never be made. */
  disabled?: boolean | undefined;
  title?: ReactNode;
  detail?: ReactNode;
  /** The accessible name, when `title` is not plain text or there is no title. */
  label?: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <label
      className={cn(
        "flex h-full items-start gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-checked:bg-accent/50",
        disabled ? "cursor-default" : "cursor-pointer",
        className,
      )}
    >
      <input
        type={type}
        name={name}
        className="mt-1 accent-primary"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="min-w-0 flex-1">
        {title && <span className="block font-medium">{title}</span>}
        {detail && <span className="block break-words text-muted-foreground">{detail}</span>}
        {children}
      </span>
    </label>
  );
}

/** A labelled group of `ChoiceCard`s. `className` sets the grid, such as `lg:grid-cols-3`. */
export function ChoiceGroup({
  legend,
  className,
  children,
}: {
  legend: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium">{legend}</legend>
      <div className={cn("mt-2 grid gap-2", className)}>{children}</div>
    </fieldset>
  );
}

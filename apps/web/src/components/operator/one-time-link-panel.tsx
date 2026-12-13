import { X } from "lucide-react";
import { CopyField } from "@/components/auth/copy-field";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/components/releases/labels";
import type { OneTimeLink } from "@/lib/operator-api";

/** A link the API returned once. It lives in page state only: leaving or dismissing loses it. */
export function OneTimeLinkPanel({
  link,
  onDismiss,
}: {
  link: OneTimeLink;
  onDismiss: () => void;
}) {
  return (
    <section
      aria-label={link.label}
      className="space-y-4 rounded-xl border border-primary/30 bg-accent/60 p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 className="min-w-0 break-words font-semibold">{link.title}</h2>
        <Button variant="ghost" size="icon" aria-label="Dismiss link" onClick={onDismiss}>
          <X />
        </Button>
      </div>
      <div role="status" className="space-y-1 text-sm">
        {link.notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
      </div>
      <CopyField key={link.url} label={link.label} value={link.url} />
      <p className="text-sm text-muted-foreground">
        This link cannot be shown again after you leave or dismiss it. Expires{" "}
        {formatDateTime(link.expiresAt)}.
      </p>
    </section>
  );
}

import { ArrowUp } from "lucide-react";
import { OrgSummary } from "@/components/connections/org-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { orgLabel, type OrgConnection, type OrgType } from "@/lib/connections-api";
import { orgUnsuitable } from "@/lib/projects-api";

/**
 * Orgs to pick for one place in a project. Orgs of the wrong kind are listed too, but can't be
 * picked and say why, so nobody wonders where their org went.
 */
export function OrgChoices({
  orgs,
  wanted,
  selected,
  excluded,
  disabled,
  onToggle,
  onMakeDefault,
}: {
  orgs: OrgConnection[];
  wanted: OrgType;
  /** One ID for the production org; several, in order, for validation sandboxes. */
  selected: string[];
  /** An org already used in the other place of this project. */
  excluded?: string | null;
  disabled: boolean;
  onToggle: (id: string) => void;
  onMakeDefault?: (id: string) => void;
}) {
  const many = wanted === "sandbox";
  const usable = orgs.filter((org) => !orgUnsuitable(org, wanted));
  const others = orgs.filter((org) => orgUnsuitable(org, wanted));
  return (
    <div className="space-y-4">
      <ul className="space-y-2">
        {usable.map((org) => {
          const position = selected.indexOf(org.id);
          const taken = org.id === excluded;
          return (
            <li key={org.id}>
              <label
                className={`flex items-start gap-3 rounded-lg border p-4 has-checked:border-primary has-checked:bg-accent/40 ${
                  taken ? "opacity-60" : "cursor-pointer"
                }`}
              >
                <input
                  type={many ? "checkbox" : "radio"}
                  name={many ? undefined : "production-org"}
                  className="mt-1.5 accent-primary"
                  aria-label={orgLabel(org)}
                  checked={position >= 0}
                  disabled={disabled || taken}
                  onChange={() => onToggle(org.id)}
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <OrgSummary org={org} compact />
                  {taken && (
                    <p className="text-sm text-muted-foreground">
                      Already chosen as this project's production org.
                    </p>
                  )}
                  {many && position === 0 && <Badge>Default sandbox</Badge>}
                  {many && position > 0 && onMakeDefault && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      onClick={(event) => {
                        event.preventDefault();
                        onMakeDefault(org.id);
                      }}
                    >
                      <ArrowUp />
                      Make default
                    </Button>
                  )}
                </div>
              </label>
            </li>
          );
        })}
      </ul>
      {others.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium text-muted-foreground">Can't be used here</p>
          <ul className="space-y-2">
            {others.map((org) => (
              <li key={org.id} className="rounded-lg border border-dashed p-4 text-sm">
                <span className="font-medium">{orgLabel(org)}</span>
                <span className="block text-muted-foreground">{orgUnsuitable(org, wanted)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

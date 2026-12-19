import { ArrowUp } from "lucide-react";
import { OrgSummary } from "@/components/connections/org-card";
import { ChoiceCard } from "@/components/forms/choice-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { orgLabel, type OrgConnection, type OrgType } from "@/lib/connections-api";
import { orgUnsuitable } from "@/lib/projects-api";
import { cn } from "@/lib/utils";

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
  /** One ID for the production org; several, in order, for the project's sandboxes. */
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
              <ChoiceCard
                type={many ? "checkbox" : "radio"}
                name={many ? undefined : "production-org"}
                label={orgLabel(org)}
                className={cn("p-4 text-base", taken && "opacity-60")}
                checked={position >= 0}
                disabled={disabled || taken}
                onChange={() => onToggle(org.id)}
              >
                <span className="block space-y-2">
                  <OrgSummary org={org} compact />
                  {taken && (
                    <span className="block text-sm text-muted-foreground">
                      Already chosen as this project's production org.
                    </span>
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
                </span>
              </ChoiceCard>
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

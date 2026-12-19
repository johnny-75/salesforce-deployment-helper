import { useId } from "react";
import { ChoiceCard, ChoiceGroup } from "@/components/forms/choice-card";
import { Field } from "@/components/forms/field";
import { Input } from "@/components/ui/input";
import {
  MODES,
  MODE_LABELS,
  OVERRIDE_ROLES,
  OVERRIDE_ROLE_LABELS,
  TEST_LEVELS,
  TEST_LEVEL_LABELS,
  type ProjectSettings,
} from "@/lib/projects-api";

export type SettingsValue = Pick<
  ProjectSettings,
  "releaseBranchPattern" | "apiVersion" | "mode" | "policy"
>;

/** Branch pattern, API version, mode and policy: the same fields in the wizard and on a project. */
export function SettingsFields({
  value,
  onChange,
  maxApiVersion,
}: {
  value: SettingsValue;
  onChange: (value: SettingsValue) => void;
  /** The newest version the production org supports: what an empty API version means. */
  maxApiVersion: string | null | undefined;
}) {
  const id = useId();
  const policy = (change: Partial<SettingsValue["policy"]>) =>
    onChange({ ...value, policy: { ...value.policy, ...change } });
  return (
    <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
      <Field
        label="Release branch pattern"
        hint={
          <>
            Branches releases are cut from. <code>*</code> matches anything except a slash.
          </>
        }
      >
        {(props) => (
          <Input
            {...props}
            value={value.releaseBranchPattern}
            onChange={(event) => onChange({ ...value, releaseBranchPattern: event.target.value })}
            className="font-mono"
            spellCheck={false}
            maxLength={200}
          />
        )}
      </Field>
      <Field
        label="API version"
        hint={`Leave empty to always use the newest version the production org supports${
          maxApiVersion ? `, currently ${maxApiVersion}` : ""
        }.`}
      >
        {(props) => (
          <Input
            {...props}
            value={value.apiVersion ?? ""}
            onChange={(event) =>
              onChange({ ...value, apiVersion: event.target.value.trim() || null })
            }
            placeholder={
              maxApiVersion ? `Newest (${maxApiVersion} now)` : "Newest the org supports"
            }
            inputMode="decimal"
            className="font-mono"
          />
        )}
      </Field>
      <div className="md:col-span-2">
        <ChoiceGroup legend="Mode" className="lg:grid-cols-3">
          {MODES.map((mode) => (
            <ChoiceCard
              key={mode}
              name={`${id}-mode`}
              checked={value.mode === mode}
              onChange={() => onChange({ ...value, mode })}
              title={MODE_LABELS[mode].title}
              detail={MODE_LABELS[mode].detail}
            />
          ))}
        </ChoiceGroup>
      </div>
      <ChoiceGroup legend="Default test level">
        {TEST_LEVELS.map((level) => (
          <ChoiceCard
            key={level}
            name={`${id}-tests`}
            checked={value.policy.defaultTestLevel === level}
            onChange={() => policy({ defaultTestLevel: level })}
            title={TEST_LEVEL_LABELS[level]}
          />
        ))}
      </ChoiceGroup>
      <ChoiceGroup legend="Who may override blockers">
        {OVERRIDE_ROLES.map((role) => (
          <ChoiceCard
            key={role}
            type="checkbox"
            checked={value.policy.overrideRoles.includes(role)}
            onChange={(checked) =>
              policy({
                // Keep the roles in their canonical order whichever is ticked first.
                overrideRoles: OVERRIDE_ROLES.filter((existing) =>
                  existing === role ? checked : value.policy.overrideRoles.includes(existing),
                ),
              })
            }
            title={OVERRIDE_ROLE_LABELS[role]}
          />
        ))}
      </ChoiceGroup>
    </div>
  );
}

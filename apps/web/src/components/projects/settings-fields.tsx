import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

const choice =
  "flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-checked:border-primary has-checked:bg-accent/50";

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
  return (
    <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-branch`}>Release branch pattern</Label>
        <Input
          id={`${id}-branch`}
          value={value.releaseBranchPattern}
          onChange={(event) => onChange({ ...value, releaseBranchPattern: event.target.value })}
          className="font-mono"
          spellCheck={false}
          maxLength={200}
        />
        <p className="text-xs text-muted-foreground">
          Branches releases are cut from. <code>*</code> matches anything except a slash.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-api`}>API version</Label>
        <Input
          id={`${id}-api`}
          value={value.apiVersion ?? ""}
          onChange={(event) =>
            onChange({ ...value, apiVersion: event.target.value.trim() || null })
          }
          placeholder={maxApiVersion ? `Newest (${maxApiVersion} now)` : "Newest the org supports"}
          inputMode="decimal"
          className="font-mono"
        />
        <p className="text-xs text-muted-foreground">
          Leave empty to always use the newest version the production org supports
          {maxApiVersion ? `, currently ${maxApiVersion}` : ""}.
        </p>
      </div>
      <fieldset className="md:col-span-2">
        <legend className="text-sm font-medium">Mode</legend>
        <div className="mt-2 grid gap-2 lg:grid-cols-3">
          {MODES.map((mode) => (
            <label key={mode} className={choice}>
              <input
                type="radio"
                name={`${id}-mode`}
                className="mt-1 accent-primary"
                checked={value.mode === mode}
                onChange={() => onChange({ ...value, mode })}
              />
              <span>
                <span className="font-medium">{MODE_LABELS[mode].title}</span>
                <span className="block text-muted-foreground">{MODE_LABELS[mode].detail}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Default test level</legend>
        <div className="mt-2 grid gap-2">
          {TEST_LEVELS.map((level) => (
            <label key={level} className={choice}>
              <input
                type="radio"
                name={`${id}-tests`}
                className="mt-1 accent-primary"
                checked={value.policy.defaultTestLevel === level}
                onChange={() =>
                  onChange({ ...value, policy: { ...value.policy, defaultTestLevel: level } })
                }
              />
              <span className="font-medium">{TEST_LEVEL_LABELS[level]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Who may override blockers</legend>
        <div className="mt-2 grid gap-2">
          {OVERRIDE_ROLES.map((role) => (
            <label key={role} className={choice}>
              <input
                type="checkbox"
                className="mt-1 accent-primary"
                checked={value.policy.overrideRoles.includes(role)}
                onChange={(event) =>
                  onChange({
                    ...value,
                    policy: {
                      ...value.policy,
                      overrideRoles: OVERRIDE_ROLES.filter((existing) =>
                        existing === role
                          ? event.target.checked
                          : value.policy.overrideRoles.includes(existing),
                      ),
                    },
                  })
                }
              />
              <span className="font-medium">{OVERRIDE_ROLE_LABELS[role]}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

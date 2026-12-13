import type { ReactNode } from "react";
import {
  DatabaseBackup,
  GitCompareArrows,
  ListChecks,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";

export type AuthBrand = {
  name: string;
  tagline: string;
  points: { icon: LucideIcon; text: string }[];
};

const POINTS = [
  { icon: GitCompareArrows, text: "Drift detection between your branch and production" },
  { icon: ListChecks, text: "Pre-flight org checks and validation before approval" },
  { icon: DatabaseBackup, text: "A backup taken before every deploy" },
];

const PRODUCT: AuthBrand = {
  name: "Deployment Helper",
  tagline: "Check every Salesforce release before it reaches production.",
  points: POINTS,
};

/** The frame shared by the sign-in, invitation, reset and code-step screens. */
export function AuthShell({
  heading,
  children,
  brand = PRODUCT,
}: {
  heading: string;
  children: ReactNode;
  /** The operator console signs in under its own name. */
  brand?: AuthBrand;
}) {
  return (
    <div className="grid min-h-svh lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="relative hidden overflow-hidden bg-sidebar p-12 text-sidebar-foreground lg:flex lg:flex-col lg:justify-between">
        <div
          aria-hidden="true"
          className="absolute -right-32 -top-32 size-[28rem] rounded-full bg-sidebar-primary/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="absolute -bottom-40 -left-24 size-[24rem] rounded-full bg-sidebar-primary/10 blur-3xl"
        />
        <div className="relative flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
            <ShieldCheck size={20} aria-hidden="true" />
          </span>
          <span className="font-semibold text-sidebar-accent-foreground">{brand.name}</span>
        </div>
        <div className="relative max-w-md">
          <p className="text-4xl font-semibold leading-tight tracking-tight text-sidebar-accent-foreground">
            {brand.tagline}
          </p>
          <ul className="mt-10 space-y-4 text-sm">
            {brand.points.map((point) => (
              <li key={point.text} className="flex items-center gap-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-accent text-sidebar-primary">
                  <point.icon size={16} aria-hidden="true" />
                </span>
                {point.text}
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-sidebar-foreground/60">
          Salesforce Prod Deployment Helper
        </p>
      </aside>
      <main className="flex items-center justify-center px-4 py-10 sm:px-8">
        <div className="w-full max-w-md">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <span className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <ShieldCheck size={20} aria-hidden="true" />
            </span>
            <span className="font-semibold">{brand.name}</span>
          </div>
          <div className="rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
            <h1 className="text-2xl font-semibold tracking-tight">{heading}</h1>
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}

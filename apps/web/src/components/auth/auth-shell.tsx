import type { ReactNode } from "react";
import { ShieldCheck } from "lucide-react";

/** The frame shared by the sign-in, invitation and code-step screens. */
export function AuthShell({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-lg px-4 py-10 sm:px-8">
      <ShieldCheck className="mb-6 size-8 text-primary" aria-hidden="true" />
      <h1 className="text-3xl font-semibold">{heading}</h1>
      {children}
    </main>
  );
}

import type { ReactNode } from "react";
import { Building2, LifeBuoy, ScrollText } from "lucide-react";
import { AuthShell, type AuthBrand } from "@/components/auth/auth-shell";

const BRAND: AuthBrand = {
  name: "Operator console",
  tagline: "For platform staff: set up workspaces for new customers.",
  points: [
    { icon: Building2, text: "Create a workspace and invite its first admin" },
    { icon: LifeBuoy, text: "Emergency recovery when every admin is locked out" },
    { icon: ScrollText, text: "Every operator action is written to the audit log" },
  ],
};

/** The sign-in frame under the console's own name, so nobody mistakes it for a workspace sign-in. */
export function OperatorAuthShell({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <AuthShell heading={heading} brand={BRAND}>
      {children}
    </AuthShell>
  );
}

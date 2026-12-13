import type { ReactNode } from "react";
import { ExplainedNotice } from "./explained-notice";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/components/releases/labels";
import { orgLabel, orgStatus, type OrgConnection } from "@/lib/connections-api";

/** What an org is and how its last check went; the same facts wherever an org is shown. */
export function OrgSummary({ org, compact }: { org: OrgConnection; compact?: boolean }) {
  const status = orgStatus(org);
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="break-words font-medium">{orgLabel(org)}</span>
        <Badge variant="secondary" className="capitalize">
          {org.orgType}
        </Badge>
        <StatusIndicator tone={status.tone} className="text-sm">
          {status.label}
        </StatusIndicator>
      </div>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 2xl:grid-cols-3">
        <Fact label="Org ID">
          <span className="font-mono text-xs">{org.orgId}</span>
        </Fact>
        <Fact label="Connected user">{org.username ?? "Known after the first check"}</Fact>
        {!compact && (
          <>
            <Fact label="Address">{org.instanceUrl.replace(/^https:\/\//, "")}</Fact>
            <Fact label="Newest API version">{org.maxApiVersion ?? "Not read yet"}</Fact>
            <Fact label="Last checked">{formatDateTime(org.lastCheckedAt) ?? "Not yet"}</Fact>
            <Fact label="Connected">{formatDateTime(org.connectedAt)}</Fact>
          </>
        )}
      </dl>
      {org.warning && (
        <ExplainedNotice
          tone="warning"
          title="Permissions missing"
          cause={org.warning.cause}
          fix={org.warning.fix}
        >
          {org.missingPermissions.length > 0 && (
            <ul className="list-disc pl-5">
              {org.missingPermissions.map((permission) => (
                <li key={permission.permission}>{permission.label}</li>
              ))}
            </ul>
          )}
        </ExplainedNotice>
      )}
      {org.lastError && (
        <ExplainedNotice tone="danger" cause={org.lastError.cause} fix={org.lastError.fix} />
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  );
}

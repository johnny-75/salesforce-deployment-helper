import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { apiDelete, apiGet, apiPatch, apiPost, ApiError } from "./api-client";
import { safeReturnTo } from "./session";

const warningSchema = z.object({ code: z.string(), cause: z.string(), fix: z.string() });
export const domainSchema = z.object({
  domain: z.string(),
  status: z.enum(["pending", "verified"]),
  txtRecord: z.object({ name: z.string(), value: z.string() }),
  lastCheckedAt: z.string().nullable(),
  warning: warningSchema.nullable(),
});
export const connectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  protocol: z.enum(["oidc", "saml"]),
  enabled: z.boolean(),
  enforced: z.boolean(),
  domains: z.array(domainSchema),
  oidc: z
    .object({
      issuer: z.string(),
      clientId: z.string(),
      hasClientSecret: z.boolean(),
      redirectUri: z.string(),
    })
    .nullable(),
  saml: z
    .object({
      entryPoint: z.string(),
      idpIssuer: z.string().nullable(),
      idpCertFingerprint: z.string().nullable(),
      idpCertExpiresAt: z.string().nullable(),
      spEntityId: z.string(),
      acsUrl: z.string(),
      metadataUrl: z.string(),
    })
    .nullable(),
});
export type SsoConnection = z.infer<typeof connectionSchema>;
const httpsUrl = z
  .string()
  .url()
  .refine((url) => url.startsWith("https://"), "Use an https:// URL.");
const domainName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i, "Use a domain like example.com.");
const common = {
  name: z.string().trim().min(1).max(100),
  domains: z
    .array(domainName)
    .max(50)
    .transform((domains) => [...new Set(domains)]),
  enabled: z.boolean(),
  enforced: z.boolean(),
};
export const createConnectionSchema = z.discriminatedUnion("protocol", [
  z.strictObject({
    ...common,
    protocol: z.literal("oidc"),
    issuer: httpsUrl,
    clientId: z.string().min(1).max(500),
    clientSecret: z.string().min(1).max(4000),
  }),
  z.strictObject({
    ...common,
    protocol: z.literal("saml"),
    entryPoint: httpsUrl,
    idpIssuer: z.string().min(1).max(1000).optional(),
    idpCert: z.string().min(1).max(20000),
  }),
]);
export const updateConnectionSchema = z
  .strictObject({
    ...common,
    issuer: httpsUrl.optional(),
    clientId: z.string().min(1).max(500).optional(),
    clientSecret: z.string().min(1).max(4000).optional(),
    entryPoint: httpsUrl.optional(),
    idpIssuer: z.string().min(1).max(1000).nullable().optional(),
    idpCert: z.string().min(1).max(20000).optional(),
  })
  .partial();
/** Never send a blank secret or certificate when editing: blank keeps the stored value. */
export function omitBlankCredentials(input: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(input).filter(
      ([key, value]) => !(["clientSecret", "idpCert"].includes(key) && value === ""),
    ),
  );
}
export function validateSsoInput(input: unknown, editing: boolean) {
  const parsed = (editing ? updateConnectionSchema : createConnectionSchema).safeParse(input);
  if (!parsed.success)
    throw new ApiError(
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
      "Correct these fields and save again.",
    );
  return parsed.data;
}
export const ssoQuery = queryOptions({
  queryKey: ["sso-connections"],
  queryFn: ({ signal }) =>
    apiGet("/api/v1/sso-connections", z.object({ connections: z.array(connectionSchema) }), signal),
  retry: false,
});
export const saveConnection = ({ id, input }: { id?: string | undefined; input: unknown }) => {
  const body = validateSsoInput(input, Boolean(id));
  return id
    ? apiPatch(`/api/v1/sso-connections/${encodeURIComponent(id)}`, connectionSchema, body)
    : apiPost("/api/v1/sso-connections", connectionSchema, body);
};
export const removeConnection = (id: string) =>
  apiDelete(`/api/v1/sso-connections/${encodeURIComponent(id)}`, z.void());
export const verifyDomain = ({ id, domain }: { id: string; domain: string }) =>
  apiPost(
    `/api/v1/sso-connections/${encodeURIComponent(id)}/domains/${encodeURIComponent(domain)}/verify`,
    z.object({ domain: domainSchema, check: z.literal("queued") }),
  );
export const canRemoveConnection = (name: string, confirmation: string) => name === confirmation;
export const hasVerifiedDomain = (connection: Pick<SsoConnection, "domains">) =>
  connection.domains.some((domain) => domain.status === "verified");
export function workspaceSsoPath(workspace: string, returnTo?: string) {
  const query = new URLSearchParams({ workspace: workspace.trim() });
  const safe = safeReturnTo(returnTo);
  if (safe !== "/") query.set("returnTo", safe);
  return `/api/v1/auth/sso/start?${query}`;
}

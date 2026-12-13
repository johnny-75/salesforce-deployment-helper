import { X509Certificate } from 'node:crypto';
import { z } from 'zod';

const name = z.string({ error: 'is required' }).trim().min(1, 'is required').max(100);

export const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?!-)[a-z0-9-]{1,63}(\.(?!-)[a-z0-9-]{1,63})+$/, 'must be a domain like example.com');

const domains = z
  .array(domainSchema)
  .max(50, 'at most 50 domains')
  .transform((list) => [...new Set(list)]);

// Plain http is accepted only by the test suite's local identity provider.
const idpUrl = z
  .url({ message: 'must be a URL' })
  .refine(
    (url) =>
      url.startsWith('https://') || (process.env.NODE_ENV === 'test' && url.startsWith('http://')),
    'must start with https://',
  );

/** Accepts a PEM certificate or its bare base64 body; stores the body, so formatting does not matter. */
const certificate = z.string({ error: 'is required' }).transform((value, ctx) => {
  const body = value.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
  try {
    new X509Certificate(`-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`);
    return body;
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be the IdP’s X.509 signing certificate (PEM)' });
    return z.NEVER;
  }
});

const common = {
  name,
  domains: domains.default([]),
  enabled: z.boolean().default(true),
  enforced: z.boolean().default(false),
};

export const createSsoConnectionSchema = z.discriminatedUnion(
  'protocol',
  [
    z.object({
      ...common,
      protocol: z.literal('oidc'),
      issuer: idpUrl,
      clientId: z.string({ error: 'is required' }).trim().min(1, 'is required').max(500),
      clientSecret: z.string({ error: 'is required' }).min(1, 'is required').max(4000),
    }),
    z.object({
      ...common,
      protocol: z.literal('saml'),
      entryPoint: idpUrl,
      idpIssuer: z.string().trim().min(1).max(1000).optional(),
      idpCert: certificate,
    }),
  ],
  { error: 'protocol must be oidc or saml' },
);
export type CreateSsoConnectionInput = z.infer<typeof createSsoConnectionSchema>;

export const updateSsoConnectionSchema = z
  .object({
    name,
    domains,
    enabled: z.boolean(),
    enforced: z.boolean(),
    issuer: idpUrl,
    clientId: z.string().trim().min(1).max(500),
    clientSecret: z.string().min(1).max(4000),
    entryPoint: idpUrl,
    idpIssuer: z.string().trim().min(1).max(1000).nullable(),
    idpCert: certificate,
  })
  .partial()
  .strict();
export type UpdateSsoConnectionInput = z.infer<typeof updateSsoConnectionSchema>;

export const OIDC_ONLY = ['issuer', 'clientId', 'clientSecret'] as const;
export const SAML_ONLY = ['entryPoint', 'idpIssuer', 'idpCert'] as const;

export const connectionIdSchema = z.uuid({ message: 'must be an SSO connection ID' });

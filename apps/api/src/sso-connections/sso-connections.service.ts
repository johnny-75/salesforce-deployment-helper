import { X509Certificate } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Database, Prisma, type SsoConnection, type TenantTx } from '@sfdh/db';
import { auditDiff } from '@sfdh/db';
import { AuditService, originOf } from '../audit/audit.service.js';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import { SecretBox } from '../auth/crypto.js';
import type { Principal } from '../auth/principal.js';
import { oidcSecretContext, SsoService, ssoUrls } from '../auth/sso.service.js';
import { AppError } from '../errors/app-error.js';
import {
  type CreateSsoConnectionInput,
  OIDC_ONLY,
  SAML_ONLY,
  type UpdateSsoConnectionInput,
} from './sso-connections.schemas.js';

/** An SSO connection as the API returns it. Secrets are never included. */
export interface SsoConnectionDto {
  id: string;
  name: string;
  protocol: 'oidc' | 'saml';
  enabled: boolean;
  enforced: boolean;
  domains: string[];
  oidc: {
    issuer: string;
    clientId: string;
    hasClientSecret: boolean;
    /** Register this as the redirect URI in the IdP. */
    redirectUri: string;
  } | null;
  saml: {
    entryPoint: string;
    idpIssuer: string | null;
    /** SHA-256 fingerprint of the IdP signing certificate, to compare with the IdP console. */
    idpCertFingerprint: string | null;
    idpCertExpiresAt: string | null;
    /** Give these three to the IdP admin (or just the metadata URL). */
    spEntityId: string;
    acsUrl: string;
    metadataUrl: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

/** What the audit log keeps about a connection: its settings, never its secret. */
function auditSnapshot(dto: SsoConnectionDto): Record<string, unknown> {
  return {
    name: dto.name,
    protocol: dto.protocol,
    enabled: dto.enabled,
    enforced: dto.enforced,
    domains: dto.domains,
    ...(dto.oidc && { issuer: dto.oidc.issuer, clientId: dto.oidc.clientId }),
    ...(dto.saml && {
      entryPoint: dto.saml.entryPoint,
      idpIssuer: dto.saml.idpIssuer,
      idpCertFingerprint: dto.saml.idpCertFingerprint,
    }),
  };
}

@Injectable()
export class SsoConnectionsService {
  readonly #box: SecretBox;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SsoService) private readonly sso: SsoService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {
    this.#box = new SecretBox(config.encryptionKey);
  }

  async list(principal: Principal): Promise<SsoConnectionDto[]> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const rows = await tx.ssoConnection.findMany({
        include: { domains: true },
        orderBy: { createdAt: 'asc' },
      });
      return rows.map((row) =>
        this.toDto(
          row,
          row.domains.map((d) => d.domain),
        ),
      );
    });
  }

  async create(principal: Principal, input: CreateSsoConnectionInput): Promise<SsoConnectionDto> {
    const id = crypto.randomUUID();
    return this.mapConflicts(() =>
      this.db.withTenant(principal.tenantId, async (tx) => {
        const row = await tx.ssoConnection.create({
          data: {
            id,
            tenantId: principal.tenantId,
            name: input.name,
            protocol: input.protocol,
            enabled: input.enabled,
            enforced: input.enforced,
            ...(input.protocol === 'oidc'
              ? {
                  oidcIssuer: input.issuer,
                  oidcClientId: input.clientId,
                  oidcClientSecret: this.#box.encrypt(input.clientSecret, oidcSecretContext(id)),
                }
              : {
                  samlEntryPoint: input.entryPoint,
                  samlIdpIssuer: input.idpIssuer ?? null,
                  samlIdpCert: input.idpCert,
                }),
          },
        });
        await this.setDomains(tx, principal.tenantId, id, input.domains);
        const dto = this.toDto(row, input.domains);
        await this.audit.record(tx, {
          ...originOf(principal),
          action: 'sso_connection.created',
          target: { type: 'sso_connection', id, label: dto.name },
          after: auditSnapshot(dto),
        });
        return dto;
      }),
    );
  }

  async update(
    principal: Principal,
    id: string,
    input: UpdateSsoConnectionInput,
  ): Promise<SsoConnectionDto> {
    const result = await this.mapConflicts(() =>
      this.db.withTenant(principal.tenantId, async (tx) => {
        const existing = await tx.ssoConnection.findUnique({
          where: { id },
          include: { domains: true },
        });
        if (!existing) throw AppError.notFound('The SSO connection');
        const was = auditSnapshot(
          this.toDto(
            existing,
            existing.domains.map((d) => d.domain),
          ),
        );
        const wrong = (existing.protocol === 'oidc' ? SAML_ONLY : OIDC_ONLY).filter(
          (field) => input[field] !== undefined,
        );
        if (wrong.length > 0) {
          throw AppError.badRequest(
            `${wrong.join(', ')} cannot be set on an ${existing.protocol.toUpperCase()} connection.`,
            'Remove those fields, or create a new connection for the other protocol.',
          );
        }
        const row = await tx.ssoConnection.update({
          where: { id },
          data: {
            ...(input.name !== undefined && { name: input.name }),
            ...(input.enabled !== undefined && { enabled: input.enabled }),
            ...(input.enforced !== undefined && { enforced: input.enforced }),
            ...(input.issuer !== undefined && { oidcIssuer: input.issuer }),
            ...(input.clientId !== undefined && { oidcClientId: input.clientId }),
            ...(input.clientSecret !== undefined && {
              oidcClientSecret: this.#box.encrypt(input.clientSecret, oidcSecretContext(id)),
            }),
            ...(input.entryPoint !== undefined && { samlEntryPoint: input.entryPoint }),
            ...(input.idpIssuer !== undefined && { samlIdpIssuer: input.idpIssuer }),
            ...(input.idpCert !== undefined && { samlIdpCert: input.idpCert }),
          },
        });
        if (input.domains !== undefined) {
          await this.setDomains(tx, principal.tenantId, id, input.domains);
        }
        const domains = await tx.ssoDomain.findMany({ where: { connectionId: id } });
        const dto = this.toDto(
          row,
          domains.map((d) => d.domain),
        );
        const diff = auditDiff(was, auditSnapshot(dto));
        const secretChanged = input.clientSecret !== undefined;
        if (diff || secretChanged) {
          await this.audit.record(tx, {
            ...originOf(principal),
            action: 'sso_connection.updated',
            target: { type: 'sso_connection', id, label: dto.name },
            ...(diff && { before: diff.before, after: diff.after }),
            // The secret itself is never logged, only that it was replaced.
            ...(secretChanged && { metadata: { clientSecretReplaced: true } }),
          });
        }
        return dto;
      }),
    );
    this.sso.forget(id);
    return result;
  }

  async remove(principal: Principal, id: string): Promise<void> {
    await this.db.withTenant(principal.tenantId, async (tx) => {
      const existing = await tx.ssoConnection.findUnique({
        where: { id },
        include: { domains: true },
      });
      const deleted = await tx.ssoConnection.deleteMany({ where: { id } });
      if (!existing || deleted.count === 0) throw AppError.notFound('The SSO connection');
      await this.audit.record(tx, {
        ...originOf(principal),
        action: 'sso_connection.deleted',
        target: { type: 'sso_connection', id, label: existing.name },
        before: auditSnapshot(
          this.toDto(
            existing,
            existing.domains.map((d) => d.domain),
          ),
        ),
      });
    });
    this.sso.forget(id);
  }

  private async setDomains(
    tx: TenantTx,
    tenantId: string,
    connectionId: string,
    domains: string[],
  ): Promise<void> {
    await tx.ssoDomain.deleteMany({ where: { connectionId } });
    if (domains.length > 0) {
      await tx.ssoDomain.createMany({
        data: domains.map((domain) => ({ domain, tenantId, connectionId })),
      });
    }
  }

  /** A domain can route to one connection only, across all workspaces. */
  private async mapConflicts<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw AppError.conflict(
          'One of these email domains is already used for single sign-on by another connection or workspace.',
          'Remove the domain from the other connection first. If it belongs to another workspace, contact support.',
        );
      }
      throw err;
    }
  }

  private toDto(row: SsoConnection, domains: string[]): SsoConnectionDto {
    const urls = ssoUrls(this.config.apiPublicUrl, row.id);
    let cert: X509Certificate | null = null;
    if (row.samlIdpCert) {
      try {
        cert = new X509Certificate(
          `-----BEGIN CERTIFICATE-----\n${row.samlIdpCert}\n-----END CERTIFICATE-----`,
        );
      } catch {
        cert = null;
      }
    }
    return {
      id: row.id,
      name: row.name,
      protocol: row.protocol,
      enabled: row.enabled,
      enforced: row.enforced,
      domains: [...domains].sort(),
      oidc:
        row.protocol === 'oidc'
          ? {
              issuer: row.oidcIssuer ?? '',
              clientId: row.oidcClientId ?? '',
              hasClientSecret: !!row.oidcClientSecret,
              redirectUri: urls.oidcRedirectUri,
            }
          : null,
      saml:
        row.protocol === 'saml'
          ? {
              entryPoint: row.samlEntryPoint ?? '',
              idpIssuer: row.samlIdpIssuer,
              idpCertFingerprint: cert?.fingerprint256 ?? null,
              idpCertExpiresAt: cert ? new Date(cert.validTo).toISOString() : null,
              spEntityId: urls.samlEntityId,
              acsUrl: urls.samlAcsUrl,
              metadataUrl: urls.samlMetadataUrl,
            }
          : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

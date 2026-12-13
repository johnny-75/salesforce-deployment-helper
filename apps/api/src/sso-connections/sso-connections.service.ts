import { createHmac, X509Certificate } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  auditDiff,
  Database,
  Prisma,
  type SsoConnection,
  type SsoDomain,
  type TenantTx,
} from '@sfdh/db';
import { SSO_DOMAIN_GRACE_MS, ssoDomainTxtRecord } from '@sfdh/types';
import { AuditService, originOf } from '../audit/audit.service.js';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import { SecretBox } from '../auth/crypto.js';
import type { Principal } from '../auth/principal.js';
import { oidcSecretContext, SsoService, ssoUrls } from '../auth/sso.service.js';
import { AppError } from '../errors/app-error.js';
import { DOMAIN_CHECK_QUEUE, type DomainCheckQueue } from './domain-checks.js';
import {
  type CreateSsoConnectionInput,
  OIDC_ONLY,
  SAML_ONLY,
  type UpdateSsoConnectionInput,
} from './sso-connections.schemas.js';

/** Something about a domain the admin should act on. */
export interface SsoDomainWarning {
  code: 'record_not_found' | 'record_missing' | 'verification_lost' | 'lookup_failed';
  cause: string;
  fix: string;
}

/** An email domain claimed for a connection, with the DNS record that proves ownership. */
export interface SsoDomainDto {
  domain: string;
  /** Only verified domains route sign-in to the connection and count for SSO enforcement. */
  status: 'pending' | 'verified';
  /** Publish this TXT record in the domain's DNS. Keep it published after verification. */
  txtRecord: { name: string; value: string };
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  lastCheckResult: 'found' | 'missing' | 'lookup_failed' | null;
  /** Verified domains: when checks started finding no record. */
  recordMissingSince: string | null;
  /** When the domain last went back to pending because its record was gone. */
  verificationLostAt: string | null;
  warning: SsoDomainWarning | null;
}

/** An SSO connection as the API returns it. Secrets are never included. */
export interface SsoConnectionDto {
  id: string;
  name: string;
  protocol: 'oidc' | 'saml';
  enabled: boolean;
  enforced: boolean;
  domains: SsoDomainDto[];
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
    domains: dto.domains.map((d) => d.domain),
    ...(dto.oidc && { issuer: dto.oidc.issuer, clientId: dto.oidc.clientId }),
    ...(dto.saml && {
      entryPoint: dto.saml.entryPoint,
      idpIssuer: dto.saml.idpIssuer,
      idpCertFingerprint: dto.saml.idpCertFingerprint,
    }),
  };
}

const day = (date: Date) => date.toISOString().slice(0, 10);

/** What, if anything, the admin should do about a domain. */
function domainWarning(row: SsoDomain, recordName: string): SsoDomainWarning | null {
  if (row.lastCheckResult === 'lookup_failed') {
    return {
      code: 'lookup_failed',
      cause: `The last DNS lookup of ${recordName} got no answer (timeout or DNS server error).`,
      fix: 'Nothing changed. Check that the domain’s DNS servers are reachable; the next hourly check tries again, or verify now.',
    };
  }
  if (row.status === 'verified' && row.recordMissingSince) {
    const pendingOn = new Date(row.recordMissingSince.getTime() + SSO_DOMAIN_GRACE_MS);
    return {
      code: 'record_missing',
      cause: `The verification TXT record at ${recordName} has been missing since ${day(row.recordMissingSince)}.`,
      fix: `Publish the record again. If it is still missing on ${day(pendingOn)}, the domain goes back to pending and its users can no longer find SSO by email.`,
    };
  }
  if (row.status === 'pending' && row.verificationLostAt) {
    return {
      code: 'verification_lost',
      cause: `The domain went back to pending on ${day(row.verificationLostAt)} because its TXT record at ${recordName} was gone for 7 days.`,
      fix: 'Publish the record again, then verify the domain.',
    };
  }
  if (row.status === 'pending' && row.lastCheckResult === 'missing') {
    return {
      code: 'record_not_found',
      cause: `No TXT record with this workspace’s value was found at ${recordName}.`,
      fix: 'Publish the record exactly as shown, then verify again. New DNS records can take up to an hour to appear; the domain is also re-checked every hour.',
    };
  }
  return null;
}

@Injectable()
export class SsoConnectionsService {
  readonly #box: SecretBox;
  readonly #tokenKey: Buffer;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SsoService) private readonly sso: SsoService,
    @Inject(AUTH_CONFIG) private readonly config: AuthConfig,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(DOMAIN_CHECK_QUEUE) private readonly checks: DomainCheckQueue,
  ) {
    this.#box = new SecretBox(config.encryptionKey);
    this.#tokenKey = createHmac('sha256', config.encryptionKey)
      .update('sso-domain-verification')
      .digest();
  }

  async list(principal: Principal): Promise<SsoConnectionDto[]> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const rows = await tx.ssoConnection.findMany({
        include: { domains: true },
        orderBy: { createdAt: 'asc' },
      });
      return rows.map((row) => this.toDto(row, row.domains));
    });
  }

  /**
   * Queues a DNS check of one domain now, instead of waiting for the hourly re-check. The worker
   * does the lookup; read the connection again to see the result.
   */
  async verifyDomain(
    principal: Principal,
    connectionId: string,
    domain: string,
  ): Promise<{ domain: SsoDomainDto; check: 'queued' }> {
    const row = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.ssoDomain.findFirst({ where: { connectionId, domain } }),
    );
    if (!row) throw AppError.notFound(`The domain ${domain} on this SSO connection`);
    await this.checks.enqueue({
      tenantId: principal.tenantId,
      domainId: row.id,
      requestedBy: { id: principal.userId, email: principal.email },
      requestId: principal.request.requestId,
    });
    return { domain: this.toDomainDto(row), check: 'queued' };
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
        const domains = await this.setDomains(tx, principal, id, input.domains);
        const dto = this.toDto(row, domains);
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
        const was = auditSnapshot(this.toDto(existing, existing.domains));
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
        const domains =
          input.domains !== undefined
            ? await this.setDomains(tx, principal, id, input.domains)
            : existing.domains;
        const dto = this.toDto(row, domains);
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
        before: auditSnapshot(this.toDto(existing, existing.domains)),
      });
      for (const domain of existing.domains) {
        await this.recordDomainRemoved(tx, principal, domain, 'connection_deleted');
      }
    });
    this.sso.forget(id);
  }

  /**
   * Makes the connection's domains match `domains`. Kept domains keep their status; new ones
   * start pending; removed ones are deleted with an audit event each. Returns the claims now held.
   */
  private async setDomains(
    tx: TenantTx,
    principal: Principal,
    connectionId: string,
    domains: string[],
  ): Promise<SsoDomain[]> {
    const { tenantId } = principal;
    const existing = await tx.ssoDomain.findMany({ where: { connectionId } });
    const wanted = new Set(domains);
    const held = new Set(existing.map((d) => d.domain));
    const removed = existing.filter((d) => !wanted.has(d.domain));
    const added = domains.filter((d) => !held.has(d));

    for (const domain of added) {
      // Pending claims may overlap across workspaces; a verified one may not.
      const [taken] = await tx.$queryRaw<{ verified: boolean }[]>`
        SELECT sso_domain_verified_elsewhere(${domain}, ${tenantId}::uuid) AS verified`;
      if (taken?.verified) {
        throw AppError.conflict(
          `The email domain ${domain} is already verified for single sign-on by another workspace.`,
          'Remove it from this connection. If your organisation owns the domain, contact support.',
        );
      }
    }
    if (removed.length > 0) {
      await tx.ssoDomain.deleteMany({ where: { id: { in: removed.map((d) => d.id) } } });
      for (const domain of removed) {
        await this.recordDomainRemoved(tx, principal, domain, 'removed_by_admin');
      }
    }
    if (added.length > 0) {
      await tx.ssoDomain.createMany({
        data: added.map((domain) => ({
          domain,
          tenantId,
          connectionId,
          verificationToken: this.verificationToken(tenantId, domain),
        })),
      });
    }
    return tx.ssoDomain.findMany({ where: { connectionId } });
  }

  private recordDomainRemoved(
    tx: TenantTx,
    principal: Principal,
    domain: SsoDomain,
    reason: 'removed_by_admin' | 'connection_deleted',
  ): Promise<string> {
    return this.audit.record(tx, {
      ...originOf(principal),
      action: 'sso_domain.removed',
      target: { type: 'sso_domain', id: domain.id, label: domain.domain },
      before: { domain: domain.domain, status: domain.status, connectionId: domain.connectionId },
      metadata: { reason },
    });
  }

  /**
   * The TXT record value for a workspace and domain. Derived, not random, so removing a domain
   * and adding it back (or moving it to another connection) keeps the record the admin published;
   * keyed with a server secret, so another workspace cannot work it out.
   */
  private verificationToken(tenantId: string, domain: string): string {
    return createHmac('sha256', this.#tokenKey).update(`${tenantId}:${domain}`).digest('base64url');
  }

  /** A workspace can claim a domain for one of its connections only. */
  private async mapConflicts<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw AppError.conflict(
          'One of these email domains is already used by another SSO connection in this workspace.',
          'Remove the domain from the other connection first, then add it here.',
        );
      }
      throw err;
    }
  }

  private toDomainDto(row: SsoDomain): SsoDomainDto {
    const txtRecord = ssoDomainTxtRecord(row.domain, row.verificationToken);
    return {
      domain: row.domain,
      status: row.status,
      txtRecord,
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
      lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
      lastCheckResult: row.lastCheckResult,
      recordMissingSince: row.recordMissingSince?.toISOString() ?? null,
      verificationLostAt: row.verificationLostAt?.toISOString() ?? null,
      warning: domainWarning(row, txtRecord.name),
    };
  }

  private toDto(row: SsoConnection, domains: SsoDomain[]): SsoConnectionDto {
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
      domains: domains
        .map((d) => this.toDomainDto(d))
        .sort((a, b) => a.domain.localeCompare(b.domain)),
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

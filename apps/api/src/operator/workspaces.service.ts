import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type AuditActor,
  Database,
  isReservedSlug,
  issuePasswordReset,
  passwordResetPath,
  recordAuditEvent,
  recordOperatorAuditEvent,
  SLUG_PATTERN,
  type TenantTx,
  type User,
} from '@sfdh/db';
import { EMAIL_QUEUE_TOKEN, type EmailQueue } from '../email/email-queue.js';
import { AppError } from '../errors/app-error.js';
import type { OperatorPrincipal } from './operator.decorators.js';
import type {
  CreateWorkspaceInput,
  RecoveryInviteAdminInput,
  RecoveryPasswordResetInput,
} from './operator.schemas.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** A workspace as the console shows it: details only, never anything from inside it. */
export interface WorkspaceSummaryDto {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  userCount: number;
  firstAdmin: {
    email: string;
    /** `invited` until they accept; the console offers "send again" only then. */
    status: 'invited' | 'active' | 'disabled';
    accepted: boolean;
    inviteExpiresAt: string | null;
  } | null;
}

/** An invitation link, shown once to the operator as a fallback to the email. */
export interface OperatorInvitationDto {
  email: string;
  inviteUrl: string;
  expiresAt: string;
  /** `queued`: the worker emails it. `not_queued`: the queue was down; pass the link on yourself. */
  emailDelivery: 'queued' | 'not_queued';
}

export interface CreatedWorkspaceDto {
  workspace: WorkspaceSummaryDto;
  invitation: OperatorInvitationDto;
}

/** Admins of a workspace, for choosing whom emergency recovery is for. Nobody else is listed. */
export interface RecoveryAdminDto {
  id: string;
  email: string;
  name: string | null;
  status: 'invited' | 'active' | 'disabled';
  mfaEnabled: boolean;
  lastLoginAt: string | null;
}

export interface RecoveryResultDto {
  /** `notified`: active admins who will get the recovery notice email. */
  adminsNotified: number;
  /** Whether the notice email was queued for the worker. */
  noticeDelivery: 'queued' | 'not_queued';
}

export interface RecoveryPasswordResetDto extends RecoveryResultDto {
  admin: { id: string; email: string };
  /** Shown once; give it to the admin over the confirmed channel only. */
  resetUrl: string;
  expiresAt: string;
}

export interface RecoveryInvitationDto extends RecoveryResultDto {
  invitation: OperatorInvitationDto;
}

function appUrl(): string {
  return (process.env.APP_URL ?? '').replace(/\/+$/, '');
}

function newInvitation() {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    inviteTokenHash: createHash('sha256').update(token).digest('hex'),
    inviteExpiresAt: new Date(Date.now() + INVITE_TTL_MS),
  };
}

function operatorActor(principal: OperatorPrincipal): AuditActor {
  return { type: 'operator', id: principal.operatorId, email: principal.email };
}

const operatorOf = (principal: OperatorPrincipal) => ({
  id: principal.operatorId,
  email: principal.email,
});

/**
 * What an operator can do to a workspace: create it with its first admin, send that admin's
 * invitation again, and emergency admin recovery. Nothing else about a workspace's users. Every
 * action is written to both the workspace's audit log (actor type `operator`) and the operator
 * audit log, in the same transaction as the change.
 */
@Injectable()
export class WorkspacesService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(EMAIL_QUEUE_TOKEN) private readonly emails: EmailQueue,
  ) {}

  async list(): Promise<WorkspaceSummaryDto[]> {
    return (await this.db.listTenantsForOperators()).map((t) => ({
      id: t.id,
      name: t.name,
      slug: t.slug,
      createdAt: t.createdAt.toISOString(),
      userCount: t.userCount,
      firstAdmin: t.firstAdmin && {
        email: t.firstAdmin.email,
        status: t.firstAdmin.status,
        accepted: t.firstAdmin.status !== 'invited',
        inviteExpiresAt: t.firstAdmin.inviteExpiresAt?.toISOString() ?? null,
      },
    }));
  }

  async create(
    principal: OperatorPrincipal,
    input: CreateWorkspaceInput,
  ): Promise<CreatedWorkspaceDto> {
    const slug = input.slug;
    this.assertSlugAllowed(slug);
    if (await this.db.findTenantIdBySlug(slug)) throw this.slugTaken(slug);

    const invitation = newInvitation();
    let created: { tenantId: string; admin: User; createdAt: Date };
    try {
      created = await this.db.createTenant({ name: input.name, slug }, async (tx, tenantId) => {
        const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId } });
        const admin = await tx.user.create({
          data: {
            tenantId,
            email: input.adminEmail,
            role: 'admin',
            status: 'invited',
            inviteTokenHash: invitation.inviteTokenHash,
            inviteExpiresAt: invitation.inviteExpiresAt,
          },
        });
        const actor = operatorActor(principal);
        const request = principal.request;
        await recordAuditEvent(tx, {
          tenantId,
          action: 'workspace.created',
          actor,
          target: { type: 'tenant', id: tenantId, label: tenant.slug },
          after: { name: tenant.name, slug: tenant.slug },
          metadata: { via: 'operator_console', firstAdmin: admin.email },
          request,
        });
        await recordAuditEvent(tx, {
          tenantId,
          action: 'user.invited',
          actor,
          target: { type: 'user', id: admin.id, label: admin.email },
          after: { email: admin.email, role: admin.role, status: admin.status },
          metadata: {
            via: 'operator_console',
            firstAdmin: true,
            reinvite: false,
            inviteExpiresAt: invitation.inviteExpiresAt,
          },
          request,
        });
        await recordOperatorAuditEvent(tx, {
          action: 'workspace.created',
          operator: operatorOf(principal),
          target: { type: 'tenant', id: tenantId, label: tenant.slug },
          metadata: { name: tenant.name, firstAdmin: admin.email },
          request,
        });
        return { tenantId, admin, createdAt: tenant.createdAt };
      });
    } catch (err) {
      // Another operator took the slug between the check above and the insert.
      if (isUniqueViolation(err)) throw this.slugTaken(slug);
      throw err;
    }

    const emailDelivery = await this.queueInvitation(
      principal,
      created.tenantId,
      created.admin.id,
      invitation.token,
    );
    return {
      workspace: {
        id: created.tenantId,
        name: input.name,
        slug,
        createdAt: created.createdAt.toISOString(),
        userCount: 1,
        firstAdmin: {
          email: created.admin.email,
          status: 'invited',
          accepted: false,
          inviteExpiresAt: invitation.inviteExpiresAt.toISOString(),
        },
      },
      invitation: this.invitationDto(created.admin.email, invitation, emailDelivery),
    };
  }

  /**
   * A new link for the first admin, until they accept. The old link stops working (its hash is
   * replaced), and a queued email for it is skipped by the worker.
   */
  async resendInvitation(
    principal: OperatorPrincipal,
    tenantId: string,
  ): Promise<OperatorInvitationDto> {
    const summary = await this.findWorkspace(tenantId);
    const firstAdmin = summary.firstAdmin;
    if (!firstAdmin) {
      throw AppError.conflict(
        `${summary.slug} has no admin to invite.`,
        'Use emergency admin recovery to invite a replacement admin.',
      );
    }
    if (firstAdmin.status !== 'invited') {
      throw AppError.conflict(
        `${firstAdmin.email} has already accepted their invitation to ${summary.slug}.`,
        'Nothing to send. The workspace’s admins invite everyone else from their Users page.',
      );
    }
    const invitation = newInvitation();
    const admin = await this.db.withTenant(tenantId, async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: firstAdmin.id, status: 'invited', role: 'admin' },
        data: {
          inviteTokenHash: invitation.inviteTokenHash,
          inviteExpiresAt: invitation.inviteExpiresAt,
        },
      });
      if (count !== 1) {
        throw AppError.conflict(
          `${firstAdmin.email} accepted or was changed at the same time.`,
          'Reload the workspace list and try again.',
        );
      }
      await recordAuditEvent(tx, {
        tenantId,
        action: 'user.invited',
        actor: operatorActor(principal),
        target: { type: 'user', id: firstAdmin.id, label: firstAdmin.email },
        metadata: {
          via: 'operator_console',
          firstAdmin: true,
          reinvite: true,
          inviteExpiresAt: invitation.inviteExpiresAt,
        },
        request: principal.request,
      });
      await recordOperatorAuditEvent(tx, {
        action: 'workspace.invitation.resent',
        operator: operatorOf(principal),
        target: { type: 'tenant', id: tenantId, label: summary.slug },
        metadata: { firstAdmin: firstAdmin.email, inviteExpiresAt: invitation.inviteExpiresAt },
        request: principal.request,
      });
      return firstAdmin;
    });
    const emailDelivery = await this.queueInvitation(
      principal,
      tenantId,
      admin.id,
      invitation.token,
    );
    return this.invitationDto(admin.email, invitation, emailDelivery);
  }

  /** The workspace's admins only, so the operator can pick whom to recover. */
  async recoveryAdmins(tenantId: string): Promise<RecoveryAdminDto[]> {
    await this.findWorkspace(tenantId);
    const admins = await this.db.withTenant(tenantId, (tx) =>
      tx.user.findMany({
        where: { role: 'admin' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    return admins.map((a) => ({
      id: a.id,
      email: a.email,
      name: a.name,
      status: a.status,
      mfaEnabled: a.mfaEnabledAt !== null,
      lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    }));
  }

  /**
   * Emergency recovery, option 1: a one-hour password reset link for an existing active admin,
   * with their authenticator app and recovery codes cleared.
   */
  async recoveryPasswordReset(
    principal: OperatorPrincipal,
    tenantId: string,
    input: RecoveryPasswordResetInput,
  ): Promise<RecoveryPasswordResetDto> {
    const summary = await this.findWorkspace(tenantId);
    const recovery = { emergencyRecovery: true, confirmation: input.confirmation };
    const outcome = await this.db.withTenant(tenantId, async (tx) => {
      const target = await tx.user.findUnique({ where: { id: input.userId } });
      if (!target || target.role !== 'admin') {
        throw new AppError(
          404,
          'not_found',
          'That user is not an admin of this workspace.',
          'Emergency recovery only reaches admins. Pick one from the workspace’s admin list, or invite a replacement admin.',
        );
      }
      if (target.status !== 'active') {
        throw AppError.conflict(
          `${target.email} is ${target.status}, so their password cannot be reset.`,
          target.status === 'invited'
            ? 'Send the invitation again instead (first admin), or invite a replacement admin.'
            : 'Invite a replacement admin instead; operators cannot reactivate users.',
        );
      }
      const issued = await issuePasswordReset(tx, {
        tenantId,
        where: { id: target.id },
        actor: operatorActor(principal),
        request: principal.request,
        via: 'operator_console',
        resetMfa: true,
        metadata: recovery,
      });
      if (!issued.ok) {
        // Admins are never refused for SSO, and the status was checked above.
        throw AppError.conflict(
          `${target.email} was changed at the same time.`,
          'Reload the admin list and try again.',
        );
      }
      const notice = await this.recordRecovery(tx, principal, tenantId, summary.slug, {
        kind: 'password_reset',
        user: target,
        confirmation: input.confirmation,
        extra: { expiresAt: issued.expiresAt, mfaCleared: true },
      });
      return { issued, ...notice };
    });
    const noticeDelivery = await this.queueNotice(principal, tenantId, outcome.auditEventId);
    return {
      admin: { id: outcome.issued.user.id, email: outcome.issued.user.email },
      resetUrl: `${appUrl()}${passwordResetPath(outcome.issued.token)}`,
      expiresAt: outcome.issued.expiresAt.toISOString(),
      adminsNotified: outcome.adminsNotified,
      noticeDelivery,
    };
  }

  /**
   * Emergency recovery, option 2: invite a replacement admin (a new email, or an admin whose
   * invitation is still open). Never promotes an existing member and never touches anyone else.
   */
  async recoveryInviteAdmin(
    principal: OperatorPrincipal,
    tenantId: string,
    input: RecoveryInviteAdminInput,
  ): Promise<RecoveryInvitationDto> {
    const summary = await this.findWorkspace(tenantId);
    const invitation = newInvitation();
    const outcome = await this.db.withTenant(tenantId, async (tx) => {
      const existing = await tx.user.findUnique({
        where: { tenantId_email: { tenantId, email: input.email } },
      });
      if (existing && (existing.status !== 'invited' || existing.role !== 'admin')) {
        throw AppError.conflict(
          existing.status === 'invited'
            ? `${input.email} already has an open invitation as ${existing.role.replace('_', ' ')}.`
            : `${input.email} is already a member of this workspace (${existing.status}, ${existing.role.replace('_', ' ')}).`,
          existing.role === 'admin' && existing.status === 'active'
            ? 'Reset their password and MFA instead.'
            : 'Operators cannot change an existing member’s role or status. Invite a different email as the replacement admin.',
        );
      }
      const data = {
        inviteTokenHash: invitation.inviteTokenHash,
        inviteExpiresAt: invitation.inviteExpiresAt,
        invitedById: null,
      };
      const invited = existing
        ? await tx.user.update({ where: { id: existing.id }, data })
        : await tx.user.create({
            data: { ...data, tenantId, email: input.email, role: 'admin', status: 'invited' },
          });
      await recordAuditEvent(tx, {
        tenantId,
        action: 'user.invited',
        actor: operatorActor(principal),
        target: { type: 'user', id: invited.id, label: invited.email },
        after: { email: invited.email, role: invited.role, status: invited.status },
        metadata: {
          via: 'operator_console',
          emergencyRecovery: true,
          confirmation: input.confirmation,
          reinvite: !!existing,
          inviteExpiresAt: invitation.inviteExpiresAt,
        },
        request: principal.request,
      });
      const notice = await this.recordRecovery(tx, principal, tenantId, summary.slug, {
        kind: 'admin_invited',
        user: invited,
        confirmation: input.confirmation,
        extra: { inviteExpiresAt: invitation.inviteExpiresAt },
      });
      return { invited, ...notice };
    });
    const emailDelivery = await this.queueInvitation(
      principal,
      tenantId,
      outcome.invited.id,
      invitation.token,
    );
    const noticeDelivery = await this.queueNotice(principal, tenantId, outcome.auditEventId);
    return {
      invitation: this.invitationDto(outcome.invited.email, invitation, emailDelivery),
      adminsNotified: outcome.adminsNotified,
      noticeDelivery,
    };
  }

  /** The `workspace.admin_recovery` event both logs get, and how many admins will be told. */
  private async recordRecovery(
    tx: TenantTx,
    principal: OperatorPrincipal,
    tenantId: string,
    slug: string,
    input: {
      kind: 'password_reset' | 'admin_invited';
      user: User;
      confirmation: string;
      extra: Record<string, unknown>;
    },
  ): Promise<{ auditEventId: string; adminsNotified: number }> {
    const auditEventId = await recordAuditEvent(tx, {
      tenantId,
      action: 'workspace.admin_recovery',
      actor: operatorActor(principal),
      target: { type: 'user', id: input.user.id, label: input.user.email },
      metadata: {
        via: 'operator_console',
        recovery: input.kind,
        confirmation: input.confirmation,
        ...input.extra,
      },
      request: principal.request,
    });
    await recordOperatorAuditEvent(tx, {
      action:
        input.kind === 'password_reset'
          ? 'workspace.admin_recovery.password_reset'
          : 'workspace.admin_recovery.admin_invited',
      operator: operatorOf(principal),
      target: { type: 'tenant', id: tenantId, label: slug },
      metadata: {
        admin: input.user.email,
        confirmation: input.confirmation,
        workspaceAuditEventId: auditEventId,
        ...input.extra,
      },
      request: principal.request,
    });
    const adminsNotified = await tx.user.count({ where: { role: 'admin', status: 'active' } });
    return { auditEventId, adminsNotified };
  }

  private async findWorkspace(tenantId: string) {
    const summary = (await this.db.listTenantsForOperators()).find((t) => t.id === tenantId);
    if (!summary) throw AppError.notFound('The workspace');
    return summary;
  }

  private assertSlugAllowed(slug: string): void {
    if (!SLUG_PATTERN.test(slug)) {
      throw new AppError(
        400,
        'slug_invalid',
        `"${slug}" is not a valid workspace slug: it must be 3–40 characters of lowercase letters, digits and dashes, starting and ending with a letter or digit.`,
        'Use the company’s name in lowercase, with dashes instead of spaces, e.g. "acme-corp".',
      );
    }
    if (isReservedSlug(slug)) {
      throw new AppError(
        400,
        'slug_reserved',
        `"${slug}" is reserved for the product itself and cannot be a workspace slug.`,
        'Choose a slug based on the company’s name, e.g. "acme-corp".',
      );
    }
  }

  private slugTaken(slug: string): AppError {
    return new AppError(
      409,
      'slug_taken',
      `Another workspace already uses the slug "${slug}".`,
      'Choose a different slug, e.g. add the company’s country or division ("acme-uk"). Check the workspace list in case this company already has a workspace.',
    );
  }

  private invitationDto(
    email: string,
    invitation: { token: string; inviteExpiresAt: Date },
    emailDelivery: 'queued' | 'not_queued',
  ): OperatorInvitationDto {
    return {
      email,
      inviteUrl: `${appUrl()}/invite/${invitation.token}`,
      expiresAt: invitation.inviteExpiresAt.toISOString(),
      emailDelivery,
    };
  }

  private async queueInvitation(
    principal: OperatorPrincipal,
    tenantId: string,
    userId: string,
    token: string,
  ): Promise<'queued' | 'not_queued'> {
    const queued = await this.emails.enqueue({
      template: 'invitation',
      tenantId,
      userId,
      token,
      requestId: principal.request.requestId,
    });
    return queued ? 'queued' : 'not_queued';
  }

  private async queueNotice(
    principal: OperatorPrincipal,
    tenantId: string,
    auditEventId: string,
  ): Promise<'queued' | 'not_queued'> {
    const queued = await this.emails.enqueue({
      template: 'admin_recovery_notice',
      tenantId,
      auditEventId,
      requestId: principal.request.requestId,
    });
    return queued ? 'queued' : 'not_queued';
  }
}

/** Postgres unique violation (23505), however Prisma wraps a raw query's error. */
function isUniqueViolation(err: unknown): boolean {
  const text = err instanceof Error ? `${err.message} ${JSON.stringify(err)}` : String(err);
  return /23505|unique constraint|tenants_slug_key/i.test(text);
}

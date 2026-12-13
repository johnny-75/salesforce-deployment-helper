import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  clearMfaEnrolment,
  Database,
  issuePasswordReset,
  passwordResetPath,
  type TenantTx,
  type User,
} from '@sfdh/db';
import { ROLE_PERMISSIONS, type Permission, type Role } from '@sfdh/types';
import type { Principal } from '../auth/principal.js';
import { countRecoveryCodes } from '../auth/recovery-codes.js';
import { SessionService } from '../auth/session.service.js';
import { AuditService, originOf } from '../audit/audit.service.js';
import { EMAIL_QUEUE_TOKEN, type EmailQueue } from '../email/email-queue.js';
import { AppError } from '../errors/app-error.js';
import type { InviteUserInput, UpdateUserInput } from './users.schemas.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** A user as the API returns it. Never includes the invitation token hash. */
export interface UserDto {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  status: 'invited' | 'active' | 'disabled';
  invitedAt: string | null;
  inviteExpiresAt: string | null;
  lastLoginAt: string | null;
  /** Can sign in with email and password (SSO-only users cannot). */
  hasPassword: boolean;
  /** Has finished authenticator-app enrolment. */
  mfaEnabled: boolean;
  createdAt: string;
}

export interface MeDto {
  user: UserDto;
  tenant: { id: string; name: string; slug: string };
  permissions: readonly Permission[];
  /** Unused MFA recovery codes; 0 for users without an authenticator app (SSO only). */
  recoveryCodesRemaining: number;
}

export interface InvitationDto {
  user: UserDto;
  /** Shown once to the inviting admin; only its hash is stored. */
  inviteUrl: string;
  expiresAt: string;
  /**
   * `queued`: the worker will email the link (with retries). `not_queued`: the job queue was not
   * reachable, so no email goes out; the admin should send `inviteUrl` themselves.
   */
  email: 'queued' | 'not_queued';
}

export interface PasswordResetDto {
  user: UserDto;
  /** Shown once to the admin, who passes it on; only its hash is stored. */
  resetUrl: string;
  expiresAt: string;
  /** The user must also enter a code from their authenticator app to use the link. */
  mfaRequired: boolean;
}

function appUrl(): string {
  return (process.env.APP_URL ?? '').replace(/\/+$/, '');
}

export function toUserDto(user: User): UserDto {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    status: user.status,
    invitedAt: user.status === 'invited' ? user.updatedAt.toISOString() : null,
    inviteExpiresAt: user.inviteExpiresAt?.toISOString() ?? null,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    hasPassword: user.passwordHash !== null,
    mfaEnabled: user.mfaEnabledAt !== null,
    createdAt: user.createdAt.toISOString(),
  };
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(EMAIL_QUEUE_TOKEN) private readonly emails: EmailQueue,
  ) {}

  async me(principal: Principal): Promise<MeDto> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: principal.userId } });
      const tenant = await tx.tenant.findUnique({ where: { id: principal.tenantId } });
      if (!user || !tenant) throw AppError.unauthenticated();
      return {
        user: toUserDto(user),
        tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug },
        permissions: ROLE_PERMISSIONS[user.role],
        recoveryCodesRemaining: await countRecoveryCodes(tx, user.id),
      };
    });
  }

  async list(principal: Principal): Promise<UserDto[]> {
    const users = await this.db.withTenant(principal.tenantId, (tx) =>
      tx.user.findMany({ orderBy: [{ createdAt: 'asc' }, { email: 'asc' }] }),
    );
    return users.map(toUserDto);
  }

  async invite(principal: Principal, input: InviteUserInput): Promise<InvitationDto> {
    const token = randomBytes(32).toString('base64url');
    const inviteTokenHash = createHash('sha256').update(token).digest('hex');
    const inviteExpiresAt = new Date(Date.now() + INVITE_TTL_MS);

    const user = await this.db.withTenant(principal.tenantId, async (tx) => {
      const existing = await tx.user.findUnique({
        where: { tenantId_email: { tenantId: principal.tenantId, email: input.email } },
      });
      if (existing && existing.status !== 'invited') {
        throw AppError.conflict(
          `${input.email} is already a member of this workspace.`,
          existing.status === 'disabled'
            ? 'Their account is disabled. Re-enable it instead of sending a new invitation.'
            : 'Change their role from the users list instead.',
        );
      }
      const data = {
        role: input.role,
        invitedById: principal.userId,
        inviteTokenHash,
        inviteExpiresAt,
      };
      // Re-inviting replaces the old link, so only the newest invitation works.
      const invited = existing
        ? await tx.user.update({ where: { id: existing.id }, data })
        : await tx.user.create({
            data: { ...data, tenantId: principal.tenantId, email: input.email, status: 'invited' },
          });
      await this.audit.record(tx, {
        ...originOf(principal),
        action: 'user.invited',
        target: { type: 'user', id: invited.id, label: invited.email },
        ...(existing && { before: { role: existing.role } }),
        after: { email: invited.email, role: invited.role, status: invited.status },
        metadata: { reinvite: !!existing, inviteExpiresAt },
      });
      return invited;
    });

    // Queued only after the invitation commits. If the queue is down the invitation still stands
    // and the admin passes the link on, as before email existed.
    const queued = await this.emails.enqueue({
      template: 'invitation',
      tenantId: principal.tenantId,
      userId: user.id,
      token,
      requestId: principal.request.requestId,
    });

    return {
      user: toUserDto(user),
      inviteUrl: `${appUrl()}/invite/${token}`,
      expiresAt: inviteExpiresAt.toISOString(),
      email: queued ? 'queued' : 'not_queued',
    };
  }

  async update(principal: Principal, userId: string, input: UpdateUserInput): Promise<UserDto> {
    const user = await this.db.withTenant(principal.tenantId, async (tx) => {
      const target = await tx.user.findUnique({ where: { id: userId } });
      if (!target) throw AppError.notFound('The user');
      if (target.role === input.role) return target;
      if (target.role === 'admin' && target.status === 'active') {
        await this.assertNotLastAdmin(tx, target.id);
      }
      const updated = await tx.user.update({
        where: { id: target.id },
        data: { role: input.role },
      });
      await this.audit.record(tx, {
        ...originOf(principal),
        action: 'user.role.changed',
        target: { type: 'user', id: target.id, label: target.email },
        before: { role: target.role },
        after: { role: updated.role },
      });
      return updated;
    });
    return toUserDto(user);
  }

  /** Forced sign-out: every session of the user ends, and their next request is rejected. */
  async signOut(principal: Principal, userId: string): Promise<{ revokedSessions: number }> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const target = await tx.user.findUnique({ where: { id: userId } });
      if (!target) throw AppError.notFound('The user');
      const revokedSessions = await this.sessions.revokeAllForUser(tx, target.id);
      await this.audit.record(tx, {
        ...originOf(principal),
        action: 'user.sessions.revoked',
        target: { type: 'user', id: target.id, label: target.email },
        metadata: { revokedSessions },
      });
      return { revokedSessions };
    });
  }

  /**
   * For a lost phone: clears the authenticator enrolment and recovery codes, and signs the user
   * out everywhere.
   * Their next email sign-in shows a new QR code.
   */
  async resetMfa(principal: Principal, userId: string): Promise<UserDto> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const target = await tx.user.findUnique({ where: { id: userId } });
      if (!target) throw AppError.notFound('The user');
      const { user, unusedRecoveryCodes } = await clearMfaEnrolment(tx, target.id, {
        failedLogins: 0,
        lockedUntil: null,
      });
      const revokedSessions = await this.sessions.revokeAllForUser(tx, target.id);
      await this.audit.record(tx, {
        ...originOf(principal),
        action: 'user.mfa.reset',
        target: { type: 'user', id: target.id, label: target.email },
        before: { mfaEnabled: target.mfaEnabledAt !== null },
        after: { mfaEnabled: false },
        metadata: { revokedSessions, unusedRecoveryCodes },
      });
      return toUserDto(user);
    });
  }

  /**
   * Issues a one-time link (valid for 1 hour) that lets the user choose a new password. The
   * admin passes it on, as with invitations. A newer link replaces any earlier one.
   */
  async requestPasswordReset(principal: Principal, userId: string): Promise<PasswordResetDto> {
    const issued = await this.db.withTenant(principal.tenantId, (tx) =>
      issuePasswordReset(tx, { ...originOf(principal), where: { id: userId }, via: 'api' }),
    );
    if (!issued.ok) {
      switch (issued.reason) {
        case 'not_found':
          throw AppError.notFound('The user');
        case 'not_active':
          throw AppError.conflict(
            `${issued.user?.email ?? 'This user'} is ${issued.user?.status ?? 'not active'}, so their password cannot be reset.`,
            issued.user?.status === 'invited'
              ? 'Send them a new invitation instead; they choose a password when they accept it.'
              : 'Re-enable their account first, then reset the password.',
          );
        case 'sso_required':
          throw new AppError(
            403,
            'sso_required',
            'Your workspace requires single sign-on, so this user signs in through your identity provider and has no password to reset.',
            'Ask them to choose "Sign in with SSO", and reset their password in your identity provider if needed.',
          );
      }
    }
    return {
      user: toUserDto(issued.user),
      resetUrl: `${appUrl()}${passwordResetPath(issued.token)}`,
      expiresAt: issued.expiresAt.toISOString(),
      mfaRequired: issued.user.mfaEnabledAt !== null,
    };
  }

  /** Locks the tenant's active admins so two concurrent demotions cannot remove the last one. */
  private async assertNotLastAdmin(tx: TenantTx, leavingUserId: string): Promise<void> {
    const admins = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM users WHERE role = 'admin' AND status = 'active' FOR UPDATE`;
    if (admins.every((a) => a.id === leavingUserId)) {
      throw AppError.conflict(
        'This is the only active admin in the workspace, so their role cannot change.',
        'Make another user an admin first, then change this role.',
      );
    }
  }
}

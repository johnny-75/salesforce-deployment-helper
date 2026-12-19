import { Inject, Injectable } from '@nestjs/common';
import {
  auditDiff,
  Database,
  type OrgConnection,
  Prisma,
  type Project,
  type ProjectDraft,
  type TenantTx,
} from '@sfdh/db';
import {
  apiVersionNumber,
  can,
  DEFAULT_PROJECT_POLICY,
  isProjectScoped,
  type Permission,
  DEFAULT_RELEASE_BRANCH_PATTERN,
  type DeployMode,
  type OrgConnectionStatus,
  type OrgType,
  PROJECT_POLICY_VERSION,
  type ProjectPolicy,
  type ProjectProblem,
  type ProjectRole,
  type Role,
  type ProjectWizardStep,
  type RepoConnectionStatus,
} from '@sfdh/types';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../auth/principal.js';
import { grantOf, visibleProjectsWhere } from '../auth/project-access.service.js';
import { AppError } from '../errors/app-error.js';
import {
  branchPatternProblem,
  type CreateProjectDraftInput,
  parseDraftData,
  parseStoredPolicy,
  type ProjectDraftData,
  type UpdateProjectDraftInput,
  type UpdateProjectInput,
} from './projects.schemas.js';
import { draftExpiry, draftNotFound, findOpenDraft } from './wizard-link.js';

/** Open wizards one user may have at a time; old ones expire after 24 hours anyway. */
export const MAX_OPEN_DRAFTS = 20;

/** A connected org as a project shows it. */
export interface ProjectOrgDto {
  id: string;
  orgId: string;
  orgName: string | null;
  orgType: OrgType;
  status: OrgConnectionStatus;
  /** Newest API version the org supports; null until the org has been checked. */
  maxApiVersion: string | null;
}

/** The project's repository. */
export interface ProjectRepoDto {
  id: string;
  fullName: string;
  defaultBranch: string | null;
  status: RepoConnectionStatus;
  /** False when the GitHub App can no longer read it. */
  selectable: boolean;
}

/** An org this project shares with other projects; their deploys queue behind each other. */
export interface SharedOrgDto {
  orgConnectionId: string;
  orgName: string;
  projects: { id: string; name: string }[];
  message: string;
}

export interface ProjectPolicyDto {
  version: number;
  defaultTestLevel: ProjectPolicy['defaultTestLevel'];
  overrideRoles: ProjectPolicy['overrideRoles'];
}

/** Someone who can work in a project, and through what. */
export interface ProjectAccessUserDto {
  id: string;
  email: string;
  name: string | null;
  status: 'invited' | 'active';
  /** The role that applies in this project. */
  role: Role;
  /** `workspace`: their workspace role, in every project. `project`: a role in this project only. */
  via: 'workspace' | 'project';
}

export interface ProjectDto {
  id: string;
  name: string;
  repository: ProjectRepoDto;
  releaseBranchPattern: string;
  prodOrg: ProjectOrgDto;
  validationOrgs: ProjectOrgDto[];
  /** Null: the newest version the production org supports (see `effectiveApiVersion`). */
  apiVersion: string | null;
  /** The version checks and deploys use; null while the production org's versions are unknown. */
  effectiveApiVersion: string | null;
  mode: DeployMode;
  policy: ProjectPolicyDto;
  sharedOrgs: SharedOrgDto[];
  /** What the signed-in user may do in this project (their project role, if they have one). */
  permissions: Permission[];
  /** The commit production was last deployed from; new releases are compared with it. */
  lastDeployedCommitSha: string | null;
  lastDeployedAt: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The wizard's values, with defaults filled in for what has not been chosen yet. */
export interface ProjectDraftValues {
  name: string | null;
  repoConnectionId: string | null;
  releaseBranchPattern: string;
  prodOrgConnectionId: string | null;
  validationOrgConnectionIds: string[];
  apiVersion: string | null;
  mode: DeployMode;
  policy: {
    defaultTestLevel: ProjectPolicy['defaultTestLevel'];
    overrideRoles: ProjectPolicy['overrideRoles'];
  };
}

export interface ProjectDraftDto {
  id: string;
  step: ProjectWizardStep;
  values: ProjectDraftValues;
  /** What stops the project from being created, for the values chosen so far. */
  problems: ProjectProblem[];
  sharedOrgs: SharedOrgDto[];
  /** Why the last org connect or GitHub App install from the wizard failed. */
  lastError: { code: string; cause: string; fix: string } | null;
  /** Installed from the wizard, waiting for its repositories to be listed. */
  awaitingInstallation: {
    id: string;
    accountLogin: string;
    /** True once the worker has listed the installation's repositories. */
    synced: boolean;
  } | null;
  /** The production org's newest API version: what "latest" means for this project. */
  defaultApiVersion: string | null;
  /** Whether the user can connect orgs and repositories, and whom to ask if not. */
  connections: {
    canManage: boolean;
    /** Active admins, when the user cannot connect (empty otherwise). */
    admins: { id: string; name: string | null; email: string }[];
  };
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

/** Settings with every field resolved (defaults filled). Missing references stay undefined. */
interface Settings {
  name?: string | undefined;
  repoConnectionId?: string | undefined;
  releaseBranchPattern: string;
  prodOrgConnectionId?: string | undefined;
  validationOrgConnectionIds: string[];
  apiVersion: string | null;
  mode: DeployMode;
  policy: ProjectPolicy;
}

type Field = keyof Omit<Settings, 'mode' | 'policy'>;

interface AssessOptions {
  /** Finishing the wizard or saving a project: everything must be there and usable. */
  complete: boolean;
  /** Only check these fields (and what depends on them). Default: all. */
  only?: ReadonlySet<string> | undefined;
  /** Saving an existing project: it doesn't clash with itself. */
  projectId?: string | undefined;
}

type ProjectWithRefs = Project & {
  repoConnection: Prisma.RepoConnectionGetPayload<{ include: { installation: true } }>;
  prodOrg: OrgConnection;
  validationOrgs: Prisma.ProjectValidationOrgGetPayload<{ include: { org: true } }>[];
  /** The signed-in user's membership, when they are limited to selected projects. */
  memberships?: { role: ProjectRole }[];
};

const PROJECT_INCLUDE = {
  repoConnection: { include: { installation: true } },
  prodOrg: true,
  validationOrgs: { include: { org: true }, orderBy: { position: 'asc' } },
} as const satisfies Prisma.ProjectInclude;

/** Loads a project with what its DTO needs, including the user's own role for limited users. */
function projectInclude(principal: Principal) {
  return isProjectScoped(principal)
    ? {
        ...PROJECT_INCLUDE,
        memberships: { where: { userId: principal.userId }, select: { role: true } },
      }
    : PROJECT_INCLUDE;
}

/** One project's request for the orgs it shares with other projects. */
interface SharedOrgsRequest {
  orgIds: string[];
  excludeProjectId?: string | undefined;
}

function orgLabel(org: Pick<OrgConnection, 'orgName' | 'sfOrgId'>): string {
  return org.orgName ?? org.sfOrgId;
}

function toOrgDto(org: OrgConnection): ProjectOrgDto {
  return {
    id: org.id,
    orgId: org.sfOrgId,
    orgName: org.orgName,
    orgType: org.orgType,
    status: org.status,
    maxApiVersion: org.maxApiVersion,
  };
}

function problemOf(value: unknown): { code: string; cause: string; fix: string } | null {
  if (!value || typeof value !== 'object') return null;
  const { code, cause, fix } = value as Record<string, unknown>;
  if (typeof code !== 'string' || typeof cause !== 'string' || typeof fix !== 'string') return null;
  return { code, cause, fix };
}

/** The policy in a fixed key order, so audit before/after compares like with like. */
function policyOf(
  policy: Pick<ProjectPolicy, 'defaultTestLevel' | 'overrideRoles'>,
): ProjectPolicy {
  return {
    version: PROJECT_POLICY_VERSION,
    defaultTestLevel: policy.defaultTestLevel,
    overrideRoles: [...policy.overrideRoles],
  };
}

function settingsOfDraft(data: ProjectDraftData): Settings {
  return {
    name: data.name,
    repoConnectionId: data.repoConnectionId,
    releaseBranchPattern: data.releaseBranchPattern ?? DEFAULT_RELEASE_BRANCH_PATTERN,
    prodOrgConnectionId: data.prodOrgConnectionId,
    validationOrgConnectionIds: data.validationOrgConnectionIds ?? [],
    apiVersion: data.apiVersion ?? null,
    mode: data.mode ?? 'both',
    policy: policyOf(data.policy ?? DEFAULT_PROJECT_POLICY),
  };
}

function settingsOfProject(project: ProjectWithRefs): Settings {
  return {
    name: project.name,
    repoConnectionId: project.repoConnectionId,
    releaseBranchPattern: project.releaseBranchPattern,
    prodOrgConnectionId: project.prodOrgConnectionId,
    validationOrgConnectionIds: project.validationOrgs.map((v) => v.orgConnectionId),
    apiVersion: project.apiVersion,
    mode: project.mode,
    policy: policyOf(parseStoredPolicy(project.policy)),
  };
}

/** What the audit log keeps of a project's settings. */
function auditSettings(s: Settings) {
  return {
    name: s.name,
    repoConnectionId: s.repoConnectionId,
    releaseBranchPattern: s.releaseBranchPattern,
    prodOrgConnectionId: s.prodOrgConnectionId,
    validationOrgConnectionIds: s.validationOrgConnectionIds,
    apiVersion: s.apiVersion,
    mode: s.mode,
    policy: s.policy,
  };
}

function problemError(problem: ProjectProblem): AppError {
  return new AppError(
    problem.code === 'name_taken' ? 409 : 400,
    problem.code,
    problem.cause,
    problem.fix,
  );
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

const nameTaken = (name: string): ProjectProblem => ({
  field: 'name',
  code: 'name_taken',
  cause: `A project named "${name}" already exists in this workspace.`,
  fix: 'Choose another name.',
});

const projectTarget = (row: { id: string; name: string }) => ({
  type: 'project',
  id: row.id,
  label: row.name,
});

/**
 * Projects and the New project wizard. The wizard's progress is a server-side draft, owned by the
 * user and kept for 24 hours after its last change; the project is created only when the wizard
 * is finished. Every save re-checks the chosen repository and orgs.
 */
@Injectable()
export class ProjectsService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------------------------------------
  // Projects
  // ---------------------------------------------------------------------------------------------

  async list(principal: Principal): Promise<ProjectDto[]> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const rows = await tx.project.findMany({
        where: visibleProjectsWhere(principal),
        include: projectInclude(principal),
        orderBy: { name: 'asc' },
      });
      return this.toProjectDtos(tx, principal, rows);
    });
  }

  async get(principal: Principal, id: string): Promise<ProjectDto> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const row = await tx.project.findFirst({
        where: { id, ...visibleProjectsWhere(principal) },
        include: projectInclude(principal),
      });
      if (!row) throw AppError.notFound('The project');
      return this.toProjectDto(tx, principal, row);
    });
  }

  /** Saves changed settings. Refused with a cause and fix when a changed setting is not usable. */
  async update(principal: Principal, id: string, input: UpdateProjectInput): Promise<ProjectDto> {
    try {
      return await this.db.withTenant(principal.tenantId, async (tx) => {
        const row = await tx.project.findFirst({
          where: { id, ...visibleProjectsWhere(principal) },
          include: projectInclude(principal),
        });
        if (!row) throw AppError.notFound('The project');
        const before = settingsOfProject(row);
        const { policy, ...changes } = input;
        const defined = Object.fromEntries(
          Object.entries(changes).filter(([, value]) => value !== undefined),
        ) as Partial<Settings>;
        const after: Settings = {
          ...before,
          ...defined,
          policy: policy ? policyOf(policy) : before.policy,
        };
        const problems = await this.assess(tx, after, {
          complete: true,
          only: new Set(Object.keys(input)),
          projectId: id,
        });
        if (problems[0]) throw problemError(problems[0]);
        const diff = auditDiff(auditSettings(before), auditSettings(after));
        if (!diff) return this.toProjectDto(tx, principal, row);

        await tx.project.update({
          where: { id },
          data: {
            name: after.name ?? row.name,
            repoConnectionId: after.repoConnectionId ?? row.repoConnectionId,
            releaseBranchPattern: after.releaseBranchPattern,
            prodOrgConnectionId: after.prodOrgConnectionId ?? row.prodOrgConnectionId,
            apiVersion: after.apiVersion,
            mode: after.mode,
            policy: after.policy as unknown as Prisma.InputJsonValue,
          },
        });
        if ('validationOrgConnectionIds' in diff.after) {
          await tx.projectValidationOrg.deleteMany({ where: { projectId: id } });
          await tx.projectValidationOrg.createMany({
            data: after.validationOrgConnectionIds.map((orgConnectionId, position) => ({
              tenantId: principal.tenantId,
              projectId: id,
              orgConnectionId,
              position,
            })),
          });
        }
        await this.audit.record(tx, {
          tenantId: principal.tenantId,
          action: 'project.updated',
          actor: { type: 'user', id: principal.userId, email: principal.email },
          target: projectTarget({ id, name: after.name ?? row.name }),
          before: diff.before,
          after: diff.after,
          request: principal.request,
        });
        const saved = await tx.project.findUniqueOrThrow({
          where: { id },
          include: projectInclude(principal),
        });
        return this.toProjectDto(tx, principal, saved);
      });
    } catch (err) {
      if (isUniqueViolation(err) && input.name) throw problemError(nameTaken(input.name));
      throw err;
    }
  }

  /**
   * Who can work in the project: admins and users with all projects (their workspace role), and
   * users limited to selected projects that include this one (their project role). One query.
   */
  async access(principal: Principal, id: string): Promise<{ users: ProjectAccessUserDto[] }> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const project = await tx.project.findFirst({
        where: { id, ...visibleProjectsWhere(principal) },
        select: { id: true },
      });
      if (!project) throw AppError.notFound('The project');
      const users = await tx.user.findMany({
        where: {
          status: { in: ['active', 'invited'] },
          OR: [
            { projectScoped: false },
            { role: 'admin' },
            { projectRoles: { some: { projectId: id } } },
          ],
        },
        select: {
          id: true,
          email: true,
          name: true,
          status: true,
          role: true,
          projectScoped: true,
          projectRoles: { where: { projectId: id }, select: { role: true } },
        },
        orderBy: [{ email: 'asc' }],
      });
      return {
        users: users.map((user) => {
          const projectRole = isProjectScoped(user) ? user.projectRoles[0]?.role : undefined;
          return {
            id: user.id,
            email: user.email,
            name: user.name,
            status: user.status === 'invited' ? 'invited' : 'active',
            role: projectRole ?? user.role,
            via: projectRole ? 'project' : 'workspace',
          };
        }),
      };
    });
  }

  // ---------------------------------------------------------------------------------------------
  // The New project wizard
  // ---------------------------------------------------------------------------------------------

  async createDraft(
    principal: Principal,
    input: CreateProjectDraftInput,
  ): Promise<ProjectDraftDto> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const now = new Date();
      // Housekeeping: wizards nobody finished.
      await tx.projectDraft.deleteMany({ where: { expiresAt: { lte: now } } });
      const open = await tx.projectDraft.count({ where: { userId: principal.userId } });
      if (open >= MAX_OPEN_DRAFTS) {
        throw AppError.conflict(
          `You already have ${open} unfinished New project wizards.`,
          'Finish or cancel one of them (Projects → Unfinished), or wait: they are removed 24 hours after their last change.',
        );
      }
      const draft = await tx.projectDraft.create({
        data: {
          tenantId: principal.tenantId,
          userId: principal.userId,
          step: 'name',
          data: input.name ? { name: input.name } : {},
          expiresAt: draftExpiry(now.getTime()),
        },
      });
      return this.toDraftDto(tx, principal, draft);
    });
  }

  /** The user's unfinished wizards, newest first, so they can carry on where they left off. */
  async listDrafts(principal: Principal): Promise<ProjectDraftDto[]> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const drafts = await tx.projectDraft.findMany({
        where: { userId: principal.userId, expiresAt: { gt: new Date() } },
        orderBy: { updatedAt: 'desc' },
      });
      return Promise.all(drafts.map((draft) => this.toDraftDto(tx, principal, draft)));
    });
  }

  async getDraft(principal: Principal, id: string): Promise<ProjectDraftDto> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const draft = await findOpenDraft(tx, principal.userId, id);
      if (!draft) throw draftNotFound();
      return this.toDraftDto(tx, principal, await this.pickInstalledRepository(tx, draft));
    });
  }

  /**
   * Saves what the wizard has so far. A changed value that can never work (a sandbox as the
   * production org, a name in use, an API version above the org's) is refused at its step.
   */
  async updateDraft(
    principal: Principal,
    id: string,
    input: UpdateProjectDraftInput,
  ): Promise<ProjectDraftDto> {
    return this.db.withTenant(principal.tenantId, async (tx) => {
      const draft = await findOpenDraft(tx, principal.userId, id);
      if (!draft) throw draftNotFound();
      const { step, ...changes } = input;
      const data: ProjectDraftData = { ...parseDraftData(draft.data), ...changes };
      const problems = await this.assess(tx, settingsOfDraft(data), {
        complete: false,
        only: new Set(Object.keys(changes)),
      });
      if (problems[0]) throw problemError(problems[0]);
      const saved = await tx.projectDraft.update({
        where: { id },
        data: {
          ...(step && { step }),
          data: data as Prisma.InputJsonValue,
          // A repository picked by hand ends the wait for the installation's.
          ...(changes.repoConnectionId && { awaitingInstallationId: null }),
          lastError: Prisma.DbNull,
          expiresAt: draftExpiry(),
        },
      });
      return this.toDraftDto(tx, principal, saved);
    });
  }

  async deleteDraft(principal: Principal, id: string): Promise<void> {
    await this.db.withTenant(principal.tenantId, async (tx) => {
      const { count } = await tx.projectDraft.deleteMany({
        where: { id, userId: principal.userId },
      });
      if (count === 0) throw draftNotFound();
    });
  }

  /**
   * Finishes the wizard: checks everything again (orgs may have been re-checked, repositories
   * removed, names taken since), creates the project, deletes the draft and writes the audit
   * event, all in one transaction.
   */
  async finishDraft(principal: Principal, id: string): Promise<ProjectDto> {
    let name: string | undefined;
    try {
      return await this.db.withTenant(principal.tenantId, async (tx) => {
        const draft = await findOpenDraft(tx, principal.userId, id);
        if (!draft) throw draftNotFound();
        const settings = settingsOfDraft(parseDraftData(draft.data));
        name = settings.name;
        const problems = await this.assess(tx, settings, { complete: true });
        if (problems[0]) throw problemError(problems[0]);
        const { name: projectName, repoConnectionId, prodOrgConnectionId } = settings;
        // assess() made sure these are set.
        if (!projectName || !repoConnectionId || !prodOrgConnectionId) {
          throw new Error('assess() let an incomplete project through');
        }
        const project = await tx.project.create({
          data: {
            tenantId: principal.tenantId,
            name: projectName,
            repoConnectionId,
            releaseBranchPattern: settings.releaseBranchPattern,
            prodOrgConnectionId,
            apiVersion: settings.apiVersion,
            mode: settings.mode,
            policy: settings.policy as unknown as Prisma.InputJsonValue,
            createdById: principal.userId,
          },
        });
        await tx.projectValidationOrg.createMany({
          data: settings.validationOrgConnectionIds.map((orgConnectionId, position) => ({
            tenantId: principal.tenantId,
            projectId: project.id,
            orgConnectionId,
            position,
          })),
        });
        await tx.projectDraft.delete({ where: { id } });
        await this.audit.record(tx, {
          tenantId: principal.tenantId,
          action: 'project.created',
          actor: { type: 'user', id: principal.userId, email: principal.email },
          target: projectTarget(project),
          after: auditSettings(settings),
          request: principal.request,
        });
        const saved = await tx.project.findUniqueOrThrow({
          where: { id: project.id },
          include: projectInclude(principal),
        });
        return this.toProjectDto(tx, principal, saved);
      });
    } catch (err) {
      if (isUniqueViolation(err) && name) throw problemError(nameTaken(name));
      throw err;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Checks shared by the wizard and the settings page
  // ---------------------------------------------------------------------------------------------

  /**
   * What stops these settings from being saved. With `complete`, missing values and orgs that
   * are not usable right now (still being checked, broken) are problems too.
   */
  private async assess(
    tx: TenantTx,
    s: Settings,
    { complete, only, projectId }: AssessOptions,
  ): Promise<ProjectProblem[]> {
    const problems: ProjectProblem[] = [];
    const prodChanged = !only || only.has('prodOrgConnectionId');
    const want = (field: Field) =>
      !only ||
      only.has(field) ||
      // The production org decides the API version limit and can't also be a validation sandbox.
      (prodChanged && (field === 'apiVersion' || field === 'validationOrgConnectionIds'));
    const required = (field: Field, code: string, cause: string, fix: string) => {
      if (complete) problems.push({ field, code, cause, fix });
    };

    if (want('name')) {
      if (!s.name) {
        required('name', 'name_required', 'The project has no name.', 'Enter a project name.');
      } else {
        const clash = await tx.project.findFirst({
          where: {
            name: { equals: s.name, mode: 'insensitive' },
            ...(projectId && { id: { not: projectId } }),
          },
        });
        if (clash) problems.push(nameTaken(clash.name));
      }
    }

    if (want('repoConnectionId')) {
      if (!s.repoConnectionId) {
        required(
          'repoConnectionId',
          'repository_required',
          'No repository is chosen.',
          'Pick the repository your Salesforce project lives in.',
        );
      } else {
        const repo = await tx.repoConnection.findUnique({
          where: { id: s.repoConnectionId },
          include: { installation: true },
        });
        if (!repo) {
          problems.push({
            field: 'repoConnectionId',
            code: 'repository_not_found',
            cause: 'The chosen repository is not connected to this workspace.',
            fix: 'Pick a repository from the list.',
          });
        } else if (repo.status !== 'active' || repo.installation.status !== 'active') {
          problems.push({
            field: 'repoConnectionId',
            code: 'repository_unavailable',
            cause: `The GitHub App can no longer read ${repo.fullName}.`,
            fix: 'Add the repository to the GitHub App installation (Settings → Repositories → Manage on GitHub), or pick another repository.',
          });
        }
      }
    }

    if (want('releaseBranchPattern')) {
      const why = branchPatternProblem(s.releaseBranchPattern);
      if (why) {
        problems.push({
          field: 'releaseBranchPattern',
          code: 'branch_pattern_invalid',
          cause: `The release branch pattern "${s.releaseBranchPattern}" ${why}.`,
          fix: 'Use a branch name, with * for any part of it, e.g. release/* or main.',
        });
      }
    }

    const ids = [s.prodOrgConnectionId, ...s.validationOrgConnectionIds].filter(
      (id): id is string => !!id,
    );
    const orgs = new Map(
      (await tx.orgConnection.findMany({ where: { id: { in: ids } } })).map((o) => [o.id, o]),
    );
    const prod = s.prodOrgConnectionId ? orgs.get(s.prodOrgConnectionId) : undefined;

    if (want('prodOrgConnectionId')) {
      if (!s.prodOrgConnectionId) {
        required(
          'prodOrgConnectionId',
          'production_org_required',
          'No production org is chosen.',
          'Pick the production org this project deploys to.',
        );
      } else if (!prod) {
        problems.push(orgNotFound('prodOrgConnectionId'));
      } else {
        problems.push(...orgProblems(prod, 'production', 'prodOrgConnectionId', complete));
      }
    }

    if (want('validationOrgConnectionIds')) {
      if (s.validationOrgConnectionIds.length === 0) {
        required(
          'validationOrgConnectionIds',
          'validation_org_required',
          'No validation sandbox is chosen.',
          'Pick at least one sandbox to validate releases in.',
        );
      }
      for (const id of s.validationOrgConnectionIds) {
        const org = orgs.get(id);
        if (!org) {
          problems.push(orgNotFound('validationOrgConnectionIds'));
        } else if (id === s.prodOrgConnectionId) {
          problems.push({
            field: 'validationOrgConnectionIds',
            code: 'org_used_twice',
            cause: `${orgLabel(org)} is the project's production org, so it can't also be a validation sandbox.`,
            fix: 'Remove it from the validation sandboxes.',
          });
        } else {
          problems.push(...orgProblems(org, 'sandbox', 'validationOrgConnectionIds', complete));
        }
      }
    }

    if (want('apiVersion') && s.apiVersion && prod) {
      if (prod.maxApiVersion) {
        if (apiVersionNumber(s.apiVersion) > apiVersionNumber(prod.maxApiVersion)) {
          problems.push({
            field: 'apiVersion',
            code: 'api_version_unsupported',
            cause: `API version ${s.apiVersion} is above what ${orgLabel(prod)} supports (${prod.maxApiVersion}).`,
            fix: `Choose ${prod.maxApiVersion} or lower, or leave it empty to always use the newest version the org supports.`,
          });
        }
      } else if (complete) {
        problems.push({
          field: 'apiVersion',
          code: 'api_version_unknown',
          cause: `We don't know yet which API versions ${orgLabel(prod)} supports, so ${s.apiVersion} can't be checked.`,
          fix: 'Click Check again on the org in Settings → Salesforce orgs, then save again. Or leave the API version empty to use the newest the org supports.',
        });
      }
    }
    return problems;
  }

  /** Other projects using these orgs. One deploy or validation per org at a time. */
  /**
   * For each request, the orgs it shares with other projects, in two queries however many
   * requests there are. A user limited to selected projects only sees the names of their own
   * projects; the others are counted, so the queueing warning stays true.
   */
  private async sharedOrgs(
    tx: TenantTx,
    principal: Principal,
    requests: SharedOrgsRequest[],
  ): Promise<SharedOrgDto[][]> {
    const allOrgIds = [...new Set(requests.flatMap((r) => r.orgIds))];
    if (allOrgIds.length === 0) return requests.map(() => []);
    const scoped = isProjectScoped(principal);
    const projects = await tx.project.findMany({
      where: {
        OR: [
          { prodOrgConnectionId: { in: allOrgIds } },
          { validationOrgs: { some: { orgConnectionId: { in: allOrgIds } } } },
        ],
      },
      select: {
        id: true,
        name: true,
        prodOrgConnectionId: true,
        validationOrgs: { select: { orgConnectionId: true } },
        ...(scoped && {
          memberships: { where: { userId: principal.userId }, select: { role: true } },
        }),
      },
      orderBy: { name: 'asc' },
    });
    const usedBy = (orgId: string, excludeProjectId?: string) =>
      projects.filter(
        (p) =>
          p.id !== excludeProjectId &&
          (p.prodOrgConnectionId === orgId ||
            p.validationOrgs.some((v) => v.orgConnectionId === orgId)),
      );
    const sharedIds = allOrgIds.filter((id) =>
      requests.some((r) => r.orgIds.includes(id) && usedBy(id, r.excludeProjectId).length > 0),
    );
    if (sharedIds.length === 0) return requests.map(() => []);
    const orgs = await tx.orgConnection.findMany({
      where: { id: { in: sharedIds } },
      select: { id: true, orgName: true, sfOrgId: true },
    });
    const visible = (p: (typeof projects)[number]) =>
      !scoped || ('memberships' in p && Array.isArray(p.memberships) && p.memberships.length > 0);

    return requests.map(({ orgIds, excludeProjectId }) => {
      const shared: SharedOrgDto[] = [];
      for (const orgId of orgIds) {
        const org = orgs.find((o) => o.id === orgId);
        const users = usedBy(orgId, excludeProjectId);
        if (!org || users.length === 0) continue;
        const named = users.filter(visible).map((p) => ({ id: p.id, name: p.name }));
        const hidden = users.length - named.length;
        const parts = [
          ...named.map((p) => `"${p.name}"`),
          ...(hidden > 0 ? [`${hidden} other ${hidden === 1 ? 'project' : 'projects'}`] : []),
        ];
        const names =
          parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
        shared.push({
          orgConnectionId: org.id,
          orgName: orgLabel(org),
          projects: named,
          message: `${orgLabel(org)} is also used by ${names}. Only one deploy or validation runs in an org at a time, so their deploys and validations queue behind each other.`,
        });
      }
      return shared;
    });
  }

  /**
   * Installed from the wizard: once the worker has listed the installation's repositories, the
   * only one becomes the project's repository. With several, the user picks (the wizard lists
   * them first).
   */
  private async pickInstalledRepository(tx: TenantTx, draft: ProjectDraft): Promise<ProjectDraft> {
    if (!draft.awaitingInstallationId) return draft;
    const data = parseDraftData(draft.data);
    if (data.repoConnectionId) return draft;
    const installation = await tx.gitInstallation.findUnique({
      where: { id: draft.awaitingInstallationId },
    });
    if (!installation?.lastSyncedAt || installation.lastSyncedAt < installation.installedAt) {
      return draft;
    }
    const repos =
      installation.status === 'active'
        ? await tx.repoConnection.findMany({
            where: { installationId: installation.id, status: 'active' },
            take: 2,
          })
        : [];
    if (repos.length !== 1 || !repos[0]) return draft;
    return tx.projectDraft.update({
      where: { id: draft.id },
      data: {
        data: { ...data, repoConnectionId: repos[0].id } as Prisma.InputJsonValue,
        awaitingInstallationId: null,
      },
    });
  }

  private async toDraftDto(
    tx: TenantTx,
    principal: Principal,
    draft: ProjectDraft,
  ): Promise<ProjectDraftDto> {
    const data = parseDraftData(draft.data);
    const settings = settingsOfDraft(data);
    const problems = await this.assess(tx, settings, { complete: false });
    const orgIds = [settings.prodOrgConnectionId, ...settings.validationOrgConnectionIds].filter(
      (id): id is string => !!id,
    );
    const prod = settings.prodOrgConnectionId
      ? await tx.orgConnection.findUnique({ where: { id: settings.prodOrgConnectionId } })
      : null;
    const installation = draft.awaitingInstallationId
      ? await tx.gitInstallation.findUnique({ where: { id: draft.awaitingInstallationId } })
      : null;
    const canManage = can(principal.role, 'connections.manage');
    const admins = canManage
      ? []
      : await tx.user.findMany({
          where: { role: 'admin', status: 'active' },
          select: { id: true, name: true, email: true },
          orderBy: { email: 'asc' },
        });
    return {
      id: draft.id,
      step: draft.step as ProjectWizardStep,
      values: {
        name: settings.name ?? null,
        repoConnectionId: settings.repoConnectionId ?? null,
        releaseBranchPattern: settings.releaseBranchPattern,
        prodOrgConnectionId: settings.prodOrgConnectionId ?? null,
        validationOrgConnectionIds: settings.validationOrgConnectionIds,
        apiVersion: settings.apiVersion,
        mode: settings.mode,
        policy: {
          defaultTestLevel: settings.policy.defaultTestLevel,
          overrideRoles: settings.policy.overrideRoles,
        },
      },
      problems,
      sharedOrgs: (await this.sharedOrgs(tx, principal, [{ orgIds }]))[0] ?? [],
      lastError: problemOf(draft.lastError),
      awaitingInstallation: installation
        ? {
            id: installation.id,
            accountLogin: installation.accountLogin,
            synced:
              !!installation.lastSyncedAt && installation.lastSyncedAt >= installation.installedAt,
          }
        : null,
      defaultApiVersion: prod?.maxApiVersion ?? null,
      connections: { canManage, admins },
      createdAt: draft.createdAt.toISOString(),
      updatedAt: draft.updatedAt.toISOString(),
      expiresAt: draft.expiresAt.toISOString(),
    };
  }

  private async toProjectDto(
    tx: TenantTx,
    principal: Principal,
    row: ProjectWithRefs,
  ): Promise<ProjectDto> {
    const [dto] = await this.toProjectDtos(tx, principal, [row]);
    if (!dto) throw AppError.notFound('The project');
    return dto;
  }

  /** DTOs for several projects, with their shared orgs looked up together (no N+1). */
  private async toProjectDtos(
    tx: TenantTx,
    principal: Principal,
    rows: ProjectWithRefs[],
  ): Promise<ProjectDto[]> {
    const shared = await this.sharedOrgs(
      tx,
      principal,
      rows.map((row) => ({
        orgIds: [row.prodOrgConnectionId, ...row.validationOrgs.map((v) => v.orgConnectionId)],
        excludeProjectId: row.id,
      })),
    );
    return rows.flatMap((row, index) => {
      const grant = grantOf(principal, row.memberships?.[0]?.role ?? null);
      if (!grant) return [];
      const policy = parseStoredPolicy(row.policy);
      return [
        {
          id: row.id,
          name: row.name,
          repository: {
            id: row.repoConnection.id,
            fullName: row.repoConnection.fullName,
            defaultBranch: row.repoConnection.defaultBranch,
            status: row.repoConnection.status,
            selectable:
              row.repoConnection.status === 'active' &&
              row.repoConnection.installation.status === 'active',
          },
          releaseBranchPattern: row.releaseBranchPattern,
          prodOrg: toOrgDto(row.prodOrg),
          validationOrgs: row.validationOrgs.map((v) => toOrgDto(v.org)),
          apiVersion: row.apiVersion,
          effectiveApiVersion: row.apiVersion ?? row.prodOrg.maxApiVersion,
          mode: row.mode,
          policy: {
            version: policy.version,
            defaultTestLevel: policy.defaultTestLevel,
            overrideRoles: policy.overrideRoles,
          },
          sharedOrgs: shared[index] ?? [],
          permissions: grant.permissions,
          lastDeployedCommitSha: row.lastDeployedCommitSha,
          lastDeployedAt: row.lastDeployedAt?.toISOString() ?? null,
          createdById: row.createdById,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        },
      ];
    });
  }
}

function orgNotFound(field: Field): ProjectProblem {
  return {
    field,
    code: 'org_not_found',
    cause: 'A chosen org is not connected to this workspace.',
    fix: 'Pick an org from the list.',
  };
}

/** Whether an org can serve as the production org or as a validation sandbox. */
function orgProblems(
  org: OrgConnection,
  expected: OrgType,
  field: Field,
  complete: boolean,
): ProjectProblem[] {
  const label = orgLabel(org);
  if (org.status === 'checking') {
    // Its type is only what the user said when connecting; the check reads the real one.
    return complete
      ? [
          {
            field,
            code: 'org_checking',
            cause: `${label} is still being checked, so we don't know yet whether it is a production org or a sandbox.`,
            fix: 'Wait a few seconds and try again.',
          },
        ]
      : [];
  }
  if (org.orgType !== expected) {
    return [
      expected === 'production'
        ? {
            field,
            code: 'org_not_production',
            cause: `${label} is a sandbox. A project's production org must be a production org.`,
            fix: 'Pick a production org, or connect one with org type Production.',
          }
        : {
            field,
            code: 'org_not_sandbox',
            cause: `${label} is a production org. Validation sandboxes must be sandboxes.`,
            fix: 'Remove it from the validation sandboxes and pick a sandbox, or connect one with org type Sandbox.',
          },
    ];
  }
  if (org.status === 'disconnected') {
    return [
      {
        field,
        code: 'org_disconnected',
        cause: `${label} is disconnected, so the app can't check or deploy to it.`,
        fix: 'Reconnect it in Settings → Salesforce orgs, or pick another org.',
      },
    ];
  }
  if (org.status === 'error' && complete) {
    const lastError = problemOf(org.lastError);
    return [
      {
        field,
        code: 'org_connection_error',
        cause: `${label} can't be used right now: ${lastError?.cause ?? 'its last check failed.'}`,
        fix:
          lastError?.fix ??
          'Open Settings → Salesforce orgs and click Check again, or pick another org.',
      },
    ];
  }
  return [];
}

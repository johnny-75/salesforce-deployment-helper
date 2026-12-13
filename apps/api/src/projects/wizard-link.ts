import { Prisma, type ProjectDraft, type TenantTx } from '@sfdh/db';
import { PROJECT_DRAFT_TTL_MS } from '@sfdh/types';
import { AppError } from '../errors/app-error.js';
import { parseDraftData } from './projects.schemas.js';

/**
 * Connecting an org or installing the GitHub App from the New project wizard. Only the draft's ID
 * travels with the Salesforce or GitHub round trip (on the flow row, behind the OAuth `state`);
 * the callback then selects the new org or repository in the draft, or records why it failed, and
 * sends the browser back to the wizard.
 */

/** The wizard's page in the web app. */
export function projectWizardPath(draftId: string): string {
  return `/projects/new/${draftId}`;
}

export const draftNotFound = () =>
  new AppError(
    404,
    'project_draft_not_found',
    'This New project wizard was not found. Wizards are kept for 24 hours after their last change, and only for the person who started them.',
    'Start a new project from Projects → New project.',
  );

/** The user's own wizard, if it is still open. */
export async function findOpenDraft(
  tx: TenantTx,
  userId: string,
  draftId: string,
): Promise<ProjectDraft | null> {
  return tx.projectDraft.findFirst({
    where: { id: draftId, userId, expiresAt: { gt: new Date() } },
  });
}

/** For the connect and install start endpoints: the draft must be the caller's and still open. */
export async function requireOpenDraft(
  tx: TenantTx,
  userId: string,
  draftId: string,
): Promise<ProjectDraft> {
  const draft = await findOpenDraft(tx, userId, draftId);
  if (!draft) throw draftNotFound();
  return draft;
}

/** Any change keeps the wizard for another 24 hours. */
export function draftExpiry(now = Date.now()): Date {
  return new Date(now + PROJECT_DRAFT_TTL_MS);
}

/**
 * A new org connected from the wizard: a production org becomes the project's production org, a
 * sandbox is added to its validation sandboxes. Whether the org really is what the user said is
 * known once the worker has checked it; the wizard re-checks before the project is created.
 */
export async function selectConnectedOrg(
  tx: TenantTx,
  userId: string,
  draftId: string,
  org: { id: string; orgType: 'production' | 'sandbox' },
): Promise<boolean> {
  const draft = await findOpenDraft(tx, userId, draftId);
  if (!draft) return false;
  const data = parseDraftData(draft.data);
  if (org.orgType === 'production') {
    data.prodOrgConnectionId = org.id;
    data.validationOrgConnectionIds = data.validationOrgConnectionIds?.filter(
      (id) => id !== org.id,
    );
  } else {
    const ids = data.validationOrgConnectionIds ?? [];
    if (!ids.includes(org.id)) data.validationOrgConnectionIds = [...ids, org.id];
    if (data.prodOrgConnectionId === org.id) delete data.prodOrgConnectionId;
  }
  await tx.projectDraft.update({
    where: { id: draft.id },
    data: { data, lastError: Prisma.DbNull, expiresAt: draftExpiry() },
  });
  return true;
}

/**
 * The GitHub App installed from the wizard. Its repositories arrive with the worker's sync, so the
 * draft waits for the installation; reading the draft picks its repository once it is known.
 */
export async function awaitInstallation(
  tx: TenantTx,
  userId: string,
  draftId: string,
  gitInstallationId: string,
): Promise<boolean> {
  const draft = await findOpenDraft(tx, userId, draftId);
  if (!draft) return false;
  await tx.projectDraft.update({
    where: { id: draft.id },
    data: {
      awaitingInstallationId: gitInstallationId,
      lastError: Prisma.DbNull,
      expiresAt: draftExpiry(),
    },
  });
  return true;
}

/** A connect or install from the wizard failed or was cancelled: the wizard shows why on return. */
export async function recordDraftFailure(
  tx: TenantTx,
  userId: string,
  draftId: string,
  problem: { code: string; cause: string; fix: string },
): Promise<void> {
  await tx.projectDraft.updateMany({
    where: { id: draftId, userId, expiresAt: { gt: new Date() } },
    data: {
      lastError: { code: problem.code, cause: problem.cause, fix: problem.fix },
      expiresAt: draftExpiry(),
    },
  });
}

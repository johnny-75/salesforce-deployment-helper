import { REPO_CONNECTION_STATUSES } from '@sfdh/types';
import { z } from 'zod';

export const gitInstallationIdSchema = z.uuid({ message: 'must be a Git installation ID' });

export const startGitInstallSchema = z.object({
  /** Web app path to come back to after installing on GitHub. Unsafe values become the default. */
  returnTo: z.string().max(1000).optional(),
  /**
   * Installing from the New project wizard: the draft waits for the installation's repositories
   * and the browser returns to the wizard.
   */
  projectDraftId: z.uuid({ message: 'must be a project draft ID' }).optional(),
});

export type StartGitInstallInput = z.infer<typeof startGitInstallSchema>;

export const listRepoConnectionsSchema = z.object({
  /** `true`: only repositories a project can use now. */
  selectable: z
    .enum(['true', 'false'], { error: 'must be "true" or "false"' })
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  status: z.enum(REPO_CONNECTION_STATUSES, { error: 'must be "active" or "disabled"' }).optional(),
  gitInstallationId: gitInstallationIdSchema.optional(),
});

export type ListRepoConnectionsInput = z.infer<typeof listRepoConnectionsSchema>;

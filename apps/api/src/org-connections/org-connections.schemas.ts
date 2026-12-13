import { ORG_TYPES } from '@sfdh/types';
import { z } from 'zod';

export const orgConnectionIdSchema = z.uuid({ message: 'must be an org connection ID' });

export const startOrgConnectionSchema = z.object({
  orgType: z.enum(ORG_TYPES, { error: 'must be "production" or "sandbox"' }),
  /** Optional My Domain login address, for orgs that block login.salesforce.com / test.salesforce.com. */
  myDomain: z.string().trim().max(200).optional(),
  /** Web app path to come back to after approving in Salesforce. Unsafe values become the default. */
  returnTo: z.string().max(1000).optional(),
});

export type StartOrgConnectionInput = z.infer<typeof startOrgConnectionSchema>;

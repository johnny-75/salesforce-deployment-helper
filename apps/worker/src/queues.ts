import { SSO_DOMAIN_QUEUE } from '@sfdh/types';

/** Queue names shared by the API (producer) and the worker (consumer). */
export const QUEUES = {
  health: 'health',
  auditExport: 'audit-export',
  ssoDomains: SSO_DOMAIN_QUEUE,
} as const;

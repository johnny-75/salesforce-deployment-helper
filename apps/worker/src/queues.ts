import {
  EMAIL_QUEUE,
  GIT_INSTALLATION_QUEUE,
  ORG_CONNECTION_QUEUE,
  PROD_RETRIEVAL_QUEUE,
  RELEASE_QUEUE,
  SSO_DOMAIN_QUEUE,
} from '@sfdh/types';

/** Queue names shared by the API (producer) and the worker (consumer). */
export const QUEUES = {
  health: 'health',
  auditExport: 'audit-export',
  ssoDomains: SSO_DOMAIN_QUEUE,
  email: EMAIL_QUEUE,
  orgConnections: ORG_CONNECTION_QUEUE,
  gitInstallations: GIT_INSTALLATION_QUEUE,
  releases: RELEASE_QUEUE,
  prodRetrievals: PROD_RETRIEVAL_QUEUE,
} as const;

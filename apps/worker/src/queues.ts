/** Queue names shared by the API (producer) and the worker (consumer). */
export const QUEUES = {
  health: 'health',
  auditExport: 'audit-export',
} as const;

import { PROJECT_ROLES, ROLES } from '@sfdh/types';
import { z } from 'zod';

export const inviteUserSchema = z.object({
  email: z
    .string({ error: 'is required' })
    .trim()
    .toLowerCase()
    .pipe(z.email({ message: 'must be a valid email address' }))
    .refine((email) => email.length <= 254, 'must be at most 254 characters'),
  role: z.enum(ROLES, { message: `must be one of ${ROLES.join(', ')}` }),
});
export type InviteUserInput = z.infer<typeof inviteUserSchema>;

export const updateUserSchema = z.object({
  role: z.enum(ROLES, { message: `must be one of ${ROLES.join(', ')}` }),
});
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const userIdSchema = z.uuid({ message: 'must be a user ID' });

/** Most projects one user can be given a role in at once. */
export const MAX_PROJECT_ROLES = 500;

/** "All projects" (the workspace role everywhere) or "Selected projects" with a role in each. */
export const projectAccessSchema = z.discriminatedUnion(
  'access',
  [
    z.object({ access: z.literal('all') }),
    z.object({
      access: z.literal('selected'),
      projects: z
        .array(
          z.object({
            projectId: z.uuid({ message: 'must be a project ID' }),
            role: z.enum(PROJECT_ROLES, {
              message: `must be one of ${PROJECT_ROLES.join(', ')}`,
            }),
          }),
          { error: 'is required' },
        )
        .max(MAX_PROJECT_ROLES, `must list at most ${MAX_PROJECT_ROLES} projects`)
        .refine(
          (list) => new Set(list.map((p) => p.projectId)).size === list.length,
          'must list each project once',
        ),
    }),
  ],
  { error: 'must be "all" or "selected"' },
);
export type ProjectAccessInput = z.infer<typeof projectAccessSchema>;

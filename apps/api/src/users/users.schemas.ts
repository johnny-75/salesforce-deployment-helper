import { ROLES } from '@sfdh/types';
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

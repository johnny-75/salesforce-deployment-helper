import type { z } from 'zod';
import { AppError } from './app-error.js';

/** Parse a request body or params with zod; invalid input becomes a 400 with field-level detail. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const problems = result.error.issues
    .map((issue) =>
      issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
    )
    .join('; ');
  throw AppError.badRequest(
    `The request was not valid (${problems}).`,
    'Correct the fields listed and try again.',
  );
}

import { z } from 'zod';

/**
 * Whether `value` is a syntactically valid email address.
 *
 * Matches Better Auth's own send-code validation so a malformed address is
 * rejected the same way here and at the endpoint.
 */
export function isValidEmail(value: string): boolean {
  return z.email().safeParse(value).success;
}

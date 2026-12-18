import { isValidEmail } from '../../../shared/validation/email.ts';
import type { Role } from './identity.ts';

export type { Role };

/** Roles accepted by {@link createInvite}. */
export const INVITE_ROLES: readonly Role[] = ['admin', 'member', 'limited'];

/** Thrown when an invite cannot be created or is malformed. */
export class InviteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InviteError';
  }
}

/** Input accepted by {@link createInvite}. */
export interface CreateInviteInput {
  email: string;
  role: Role;
  /** User that issued the invite, when known. */
  invitedBy?: string | null;
  /** Days the invite remains valid. Defaults to seven days. */
  expiresInDays?: number;
}

/** An invite as returned to the caller; `token` is the only plaintext copy. */
export interface Invite {
  id: string;
  email: string;
  role: Role;
  householdId: string;
  token: string;
  expiresAt: Date;
}

/** A pending invite resolved for sign-in. */
export interface PendingInvite {
  id: string;
  householdId: string;
  role: Role;
}

/** Trim and lower-case an email address for comparison and storage. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Whether `value` is a role this application can assign. */
export function isRole(value: string): value is Role {
  return (INVITE_ROLES as readonly string[]).includes(value);
}

/**
 * Whether `email` is a syntactically valid address.
 *
 * Matches Better Auth's own send-code validation so a malformed address is
 * rejected the same way here and at the endpoint.
 */
export function isValidInviteEmail(email: string): boolean {
  return isValidEmail(email);
}

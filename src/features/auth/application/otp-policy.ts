import 'server-only';

import { normalizeEmail } from '../domain/invite.ts';

/** Input accepted by {@link shouldSendSignInCode}. */
export interface ShouldSendSignInCodeInput {
  /** Address the caller asked to sign in. */
  email: string;
  /** Reserved device address that never receives codes. */
  deviceEmail: string;
  /** Whether an unexpired, unaccepted invite matches the address. */
  hasPendingInvite: boolean;
  /** Whether an existing user matches the address. */
  userExists: boolean;
}

/**
 * Whether a sign-in code may be sent to this address.
 *
 * Invited addresses and returning members receive codes; the reserved device
 * address, blank addresses, and unknown addresses are silently ignored.
 */
export function shouldSendSignInCode({
  email,
  deviceEmail,
  hasPendingInvite,
  userExists,
}: ShouldSendSignInCodeInput): boolean {
  const normalized = normalizeEmail(email);
  if (normalized === '' || normalized === normalizeEmail(deviceEmail)) {
    return false;
  }

  return hasPendingInvite || userExists;
}

import type postgres from 'postgres';
import { nodePinHasher } from '../../../../src/features/auth/data/crypto/pin-hasher';
import type { Role } from '../../../../src/features/auth/domain/identity';
import type { Invite } from '../../../../src/features/auth/domain/invite';
import { sessionCredentials } from './cookies';
import type { SessionCredentials } from './cookies';
import { SEND_CODE_PATH, SIGN_IN_PATH } from './harness';
import type { AuthScope } from './harness';

/** A row from the Better Auth `verifications` table. */
export interface VerificationRow {
  id: string;
  identifier: string;
  value: string;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

/** The newest verification row in the current scope. */
export async function latestVerification(sql: postgres.Sql): Promise<VerificationRow> {
  const rows = await sql<VerificationRow[]>`
    select id, identifier, value, expires_at, created_at, updated_at
    from verifications
    order by created_at desc, id desc
    limit 1
  `;

  const row = rows[0];
  if (row === undefined) {
    throw new Error('no verification row was found');
  }
  return row;
}

/** Move the newest verification row's expiry into the past. */
export async function expireLatestVerification(sql: postgres.Sql): Promise<void> {
  await sql`
    update verifications
    set expires_at = now() - interval '1 minute'
    where id = (
      select id from verifications order by created_at desc, id desc limit 1
    )
  `;
}

/** A row from the Better Auth `sessions` table. */
export interface SessionRow {
  id: string;
  household_id: string;
  user_id: string;
  token_hash: string;
  kind: string;
  expires_at: Date;
  created_at: Date;
  revoked_at: Date | null;
}

/** The newest session row in the current scope. */
export async function latestSession(sql: postgres.Sql): Promise<SessionRow> {
  const rows = await sql<SessionRow[]>`
    select
      id,
      household_id,
      user_id,
      token_hash,
      kind,
      expires_at,
      created_at,
      revoked_at
    from sessions
    order by created_at desc, id desc
    limit 1
  `;

  const row = rows[0];
  if (row === undefined) {
    throw new Error('no session row was found');
  }
  return row;
}

/**
 * Hash `pin` and store it on the single household.
 *
 * Returns the stored hash so a caller can assert the raw PIN was never kept.
 */
export async function setHouseholdPin(sql: postgres.Sql, pin: string): Promise<string> {
  const hash = await nodePinHasher.hash(pin);
  const rows = await sql<{ id: string }[]>`
    update households set pin_hash = ${hash} returning id
  `;
  if (rows[0] === undefined) {
    throw new Error('no household exists to receive a PIN');
  }
  return hash;
}

/** Input accepted by {@link inviteAndSignIn}. */
export interface InviteAndSignInOptions {
  email: string;
  role: Role;
}

/** A completed OTP sign-in plus the invite that authorized it. */
export interface SignedInSession extends SessionCredentials {
  readonly email: string;
  readonly invite: Invite;
}

/**
 * Invite `email` with `role`, deliver a sign-in code, and complete sign-in.
 *
 * This mirrors the browser-facing email OTP flow rather than using a
 * server-only shortcut, so cookie and session behavior are exercised exactly
 * as a real sign-in would exercise them.
 */
export async function inviteAndSignIn(
  scope: AuthScope,
  options: InviteAndSignInOptions,
): Promise<SignedInSession> {
  const invite = await scope.invites.createInvite({
    email: options.email,
    role: options.role,
  });
  const email = invite.email;

  scope.mailer.reset();
  const sent = await scope.request(SEND_CODE_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, type: 'sign-in' }),
  });
  if (sent.status !== 200) {
    throw new Error(`could not request a sign-in code (status ${sent.status})`);
  }

  const code = scope.mailer.lastCode(email);
  if (code === undefined) {
    throw new Error(`no sign-in code was sent to ${email}`);
  }

  const response = await scope.request(SIGN_IN_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, otp: code }),
  });
  if (response.status !== 200) {
    throw new Error(`OTP sign-in failed (status ${response.status})`);
  }

  return { email, invite, ...sessionCredentials(response) };
}

interface ServerOnlyAuthApi {
  createVerificationOTP(input: {
    body: { email: string; type: 'sign-in' };
  }): Promise<string>;
}

/**
 * Mint a sign-in code through Better Auth's server API.
 *
 * Useful when a test needs a session for an existing user without going
 * through the email delivery flow.
 */
export async function createServerSignInCode(
  scope: AuthScope,
  email: string,
): Promise<string> {
  const api = scope.auth.api as unknown as ServerOnlyAuthApi;
  const code = await api.createVerificationOTP({ body: { email, type: 'sign-in' } });
  if (!/^\d{6}$/.test(code)) {
    throw new Error('server did not create a six-digit sign-in code');
  }
  return code;
}

/** Sign an existing user in with a server-minted OTP. */
export async function signInWithServerCode(
  scope: AuthScope,
  email: string,
): Promise<Response> {
  const otp = await createServerSignInCode(scope, email);
  return scope.request(SIGN_IN_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, otp }),
  });
}

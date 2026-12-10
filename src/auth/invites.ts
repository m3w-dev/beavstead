import type postgres from 'postgres';
import { z } from 'zod';
import { DEVICE_EMAIL } from './device.ts';
import { generateToken, hashToken } from './tokens.ts';

/** Roles a household member can hold. */
export type Role = 'admin' | 'member' | 'limited';

/** Roles accepted by {@link createInvite}. */
export const INVITE_ROLES: readonly Role[] = ['admin', 'member', 'limited'];

const DEFAULT_EXPIRY_DAYS = 7;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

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

interface InviteRow {
  id: string;
  email: string;
  role: string;
  household_id: string;
  expires_at: Date;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isRole(value: string): value is Role {
  return (INVITE_ROLES as readonly string[]).includes(value);
}

function toInvite(row: InviteRow, token: string): Invite {
  return {
    id: row.id,
    email: row.email,
    role: isRole(row.role) ? row.role : 'member',
    householdId: row.household_id,
    token,
    expiresAt: row.expires_at,
  };
}

async function singleHouseholdId(sql: postgres.Sql): Promise<string> {
  const rows = await sql<{ id: string }[]>`
    select id from households order by created_at asc, id asc limit 1
  `;
  const row = rows[0];
  if (row === undefined) {
    throw new InviteError('no household exists to invite into');
  }
  return row.id;
}

/**
 * Create a pending invite, or rotate an existing pending invite for the same
 * email so only one pending invite remains.
 *
 * The plaintext token is returned once; only its SHA-256 hash is stored.
 */
export async function createInvite(
  sql: postgres.Sql,
  input: CreateInviteInput,
): Promise<Invite> {
  const email = normalizeEmail(input.email);

  // Match Better Auth's own send-code validation so a malformed address is
  // rejected the same way here and at the endpoint.
  if (!z.email().safeParse(email).success) {
    throw new InviteError(`invalid invite email ${JSON.stringify(input.email)}`);
  }

  if (!isRole(input.role)) {
    throw new InviteError(`invalid invite role ${JSON.stringify(input.role)}`);
  }

  if (email === normalizeEmail(DEVICE_EMAIL)) {
    throw new InviteError('the reserved device account cannot be invited');
  }

  const existingUsers = await sql<{ id: string }[]>`
    select id from users where lower(email) = lower(${email}) limit 1
  `;
  if (existingUsers[0] !== undefined) {
    throw new InviteError('a user with that email already exists');
  }

  const householdId = await singleHouseholdId(sql);
  const token = generateToken();
  const tokenHash = hashToken(token);
  const expiresInDays = input.expiresInDays ?? DEFAULT_EXPIRY_DAYS;
  const expiresAt = new Date(Date.now() + expiresInDays * MILLISECONDS_PER_DAY);
  const invitedBy = input.invitedBy ?? null;

  const pending = await sql<{ id: string }[]>`
    select id from invites
    where lower(email) = lower(${email}) and accepted_at is null
    order by created_at desc, id desc
    limit 1
  `;
  const existing = pending[0];

  if (existing !== undefined) {
    const rows = await sql<InviteRow[]>`
      update invites
      set email = ${email},
          role = ${input.role},
          token_hash = ${tokenHash},
          expires_at = ${expiresAt},
          invited_by = ${invitedBy}
      where id = ${existing.id}
      returning id, email, role, household_id, expires_at
    `;
    const row = rows[0];
    if (row === undefined) {
      throw new InviteError('failed to rotate the pending invite');
    }
    return toInvite(row, token);
  }

  const rows = await sql<InviteRow[]>`
    insert into invites (household_id, email, role, token_hash, invited_by, expires_at)
    values (${householdId}, ${email}, ${input.role}, ${tokenHash}, ${invitedBy}, ${expiresAt})
    returning id, email, role, household_id, expires_at
  `;
  const row = rows[0];
  if (row === undefined) {
    throw new InviteError('failed to create the invite');
  }
  return toInvite(row, token);
}

/**
 * Find the newest pending invite for an email address.
 *
 * Expired and already-accepted invites never match. Email comparison is
 * case-insensitive.
 */
export async function findPendingInviteByEmail(
  sql: postgres.Sql,
  email: string,
): Promise<PendingInvite | null> {
  const normalized = normalizeEmail(email);

  const rows = await sql<{ id: string; household_id: string; role: string }[]>`
    select id, household_id, role from invites
    where lower(email) = lower(${normalized})
      and accepted_at is null
      and expires_at > now()
    order by created_at desc, id desc
    limit 1
  `;
  const row = rows[0];
  if (row === undefined) {
    return null;
  }

  return {
    id: row.id,
    householdId: row.household_id,
    role: isRole(row.role) ? row.role : 'member',
  };
}

/**
 * Mark every live pending invite for an email address as accepted.
 *
 * Already-accepted and expired invites are left untouched.
 */
export async function markInviteAccepted(
  sql: postgres.Sql,
  email: string,
): Promise<void> {
  const normalized = normalizeEmail(email);

  await sql`
    update invites
    set accepted_at = now()
    where lower(email) = lower(${normalized})
      and accepted_at is null
      and expires_at > now()
  `;
}

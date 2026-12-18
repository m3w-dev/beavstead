import type { Role } from './identity.ts';
import { isRole } from './invite.ts';

/** How a session was created: an emailed sign-in code or the household PIN. */
export type SessionKind = 'personal' | 'device';

/** Actions an authenticated actor is allowed to take. */
export type Capability =
  | 'household:read'
  | 'personal:read'
  | 'members:manage'
  | 'mods:manage'
  | 'household-layouts:manage';

/** Extra proof carried by an elevated session. */
export type Elevation = 'pin' | null;

/**
 * Untrusted values read from a session and its user.
 *
 * Every value is a string because a session row or user row may have drifted
 * or be missing an additional field; resolution fails closed.
 */
export interface SessionClaims {
  sessionId: string;
  householdId: string;
  sessionKind: string;
  userId: string;
  userHouseholdId: string;
  role: string;
  userKind: string;
}

/** A frozen authorization snapshot resolved from one request's session. */
export interface Actor {
  readonly subject: string | null;
  readonly householdId: string;
  readonly role: Role;
  readonly capabilities: readonly Capability[];
  readonly sessionKind: SessionKind;
  readonly elevation: Elevation;
}

const HOUSEHOLD_READ: readonly Capability[] = ['household:read'];
const PERSONAL_READ: readonly Capability[] = ['household:read', 'personal:read'];
const ADMIN_CAPABILITIES: readonly Capability[] = [
  'household:read',
  'personal:read',
  'members:manage',
  'mods:manage',
  'household-layouts:manage',
];

function capabilitiesForPersonal(role: Role): readonly Capability[] {
  switch (role) {
    case 'admin':
      return ADMIN_CAPABILITIES;
    case 'member':
      return PERSONAL_READ;
    case 'limited':
      return HOUSEHOLD_READ;
  }
}

function freezeActor(
  subject: string | null,
  householdId: string,
  role: Role,
  capabilities: readonly Capability[],
  sessionKind: SessionKind,
  elevation: Elevation,
): Actor {
  return Object.freeze({
    subject,
    householdId,
    role,
    capabilities: Object.freeze([...capabilities]),
    sessionKind,
    elevation,
  });
}

/** Resolve untrusted session claims into a frozen actor, or null when invalid. */
export function createActorFromSession(
  claims: SessionClaims | null,
): Actor | null {
  if (claims === null) {
    return null;
  }

  const {
    sessionId,
    householdId,
    sessionKind,
    userId,
    userHouseholdId,
    role,
    userKind,
  } = claims;
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    return null;
  }
  if (householdId === '' || householdId !== userHouseholdId) {
    return null;
  }
  if (!isRole(role)) {
    return null;
  }
  if (userId === '') {
    return null;
  }

  if (sessionKind === 'personal') {
    if (userKind !== 'person') {
      return null;
    }
    return freezeActor(
      userId,
      householdId,
      role,
      capabilitiesForPersonal(role),
      'personal',
      null,
    );
  }

  if (sessionKind === 'device') {
    if (userKind !== 'device' || role !== 'limited') {
      return null;
    }
    return freezeActor(
      null,
      householdId,
      role,
      HOUSEHOLD_READ,
      'device',
      'pin',
    );
  }

  return null;
}

import 'server-only';

import type { Logger } from '../../../shared/observability/logger.ts';
import type { Actor, SessionClaims } from '../domain/actor.ts';
import type { Role } from '../domain/identity.ts';
import type {
  CreateInviteInput,
  Invite,
  PendingInvite,
} from '../domain/invite.ts';

export type { Actor, SessionClaims };

/** Generates and hashes opaque tokens such as invite links. */
export interface TokenService {
  /** Generate a cryptographically random, URL-safe token. */
  generate(bytes?: number): string;
  /** Hash a token so only its digest is stored. */
  hash(token: string): string;
}

/** Hashes and verifies household PINs. */
export interface PinHasher {
  hash(pin: string): Promise<string>;
  verify(pin: string, stored: string): Promise<boolean>;
}

/** A row-shaped invite as the store returns it; `role` is untrusted text. */
export interface InviteRecord {
  id: string;
  email: string;
  role: string;
  householdId: string;
  expiresAt: Date;
}

/** The values written when an invite is created or rotated. */
export interface InviteWrite {
  email: string;
  role: Role;
  householdId: string;
  tokenHash: string;
  invitedBy: string | null;
  expiresAt: Date;
}

/** A pending invite row as the store returns it; `role` is untrusted text. */
export interface PendingInviteRecord {
  id: string;
  householdId: string;
  role: string;
}

/** Persistence for invites and the users they are checked against. */
export interface InviteStore {
  /** The single seeded household id, or null when none exists. */
  findSingleHouseholdId(): Promise<string | null>;
  /** The user with this email, matched case-insensitively, when one exists. */
  findUserByEmail(email: string): Promise<{ id: string } | null>;
  /** The newest non-accepted invite id for this email, expired or not. */
  findLatestPendingInviteId(email: string): Promise<string | null>;
  insertInvite(write: InviteWrite): Promise<InviteRecord | null>;
  rotateInvite(id: string, write: InviteWrite): Promise<InviteRecord | null>;
  /** The newest unexpired, unaccepted invite for this email. */
  findPendingInvite(email: string): Promise<PendingInviteRecord | null>;
  /** Accept every unexpired, unaccepted invite for this email. */
  markInvitesAccepted(email: string): Promise<void>;
}

/** The reserved device account as returned to callers. */
export interface DeviceUser {
  id: string;
  email: string;
  displayName: string;
  role: 'limited';
  kind: 'device';
  householdId: string;
}

/** Persistence for the reserved household device account. */
export interface DeviceStore {
  /** The single seeded household id, or null when none exists. */
  findDefaultHouseholdId(): Promise<string | null>;
  /** Idempotently insert the device user for a household. */
  insertDeviceUser(input: {
    householdId: string;
    email: string;
    displayName: string;
  }): Promise<void>;
  /** The device user in this household, when the reserved row is a device. */
  findDeviceUser(householdId: string, email: string): Promise<DeviceUser | null>;
  /** The kind of whichever user holds the reserved email in this household. */
  findOccupantKind(householdId: string, email: string): Promise<string | null>;
}

/** The household PIN hash as returned by the store. */
export interface HouseholdPin {
  householdId: string;
  pinHash: string;
}

/** The PIN change and device-session revocation applied together. */
export interface HouseholdPinChange {
  householdId: string;
  pinHash: string;
  deviceUserId: string;
}

/** Persistence for the household PIN. */
export interface PinStore {
  /** The single household's PIN hash, or null when none is configured. */
  readHouseholdPin(): Promise<HouseholdPin | null>;
  /**
   * Atomically replace the household PIN hash and delete the device user's
   * sessions so a PIN change and revocation are never observed half-applied.
   */
  setHouseholdPinAndRevokeSessions(change: HouseholdPinChange): Promise<void>;
}

/** Invite operations the application exposes to adapters. */
export interface InviteService {
  createInvite(input: CreateInviteInput): Promise<Invite>;
  findPending(email: string): Promise<PendingInvite | null>;
  markAccepted(email: string): Promise<void>;
}

/** Device-account operations the application exposes to adapters. */
export interface DeviceService {
  ensureDeviceUser(householdId?: string): Promise<DeviceUser>;
}

/** Reads untrusted session claim values from a cookie header. */
export interface SessionReader {
  read(cookieHeader: string | null): Promise<SessionClaims | null>;
}

/** Resolves the actor for one request's cookie header. */
export interface ActorResolver {
  resolve(cookieHeader: string | null): Promise<Actor | null>;
}

/** Trace data available while a request is being handled. */
export interface RequestScopeContext {
  readonly traceId: string;
  readonly logger: Logger;
}

/** Runs one request's work inside an isolated trace context. */
export interface RequestScopeRunner {
  run<T>(
    operation: (context: RequestScopeContext) => Promise<T> | T,
  ): Promise<T>;
}

import { DEVICE_EMAIL } from '../domain/identity.ts';
import {
  InviteError,
  isValidInviteEmail,
  isRole,
  normalizeEmail,
  type CreateInviteInput,
  type Invite,
  type PendingInvite,
} from '../domain/invite.ts';
import type { InviteRecord, InviteStore, InviteWrite, TokenService } from './ports.ts';

const DEFAULT_EXPIRY_DAYS = 7;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

function toInvite(record: InviteRecord, token: string): Invite {
  return {
    id: record.id,
    email: record.email,
    role: isRole(record.role) ? record.role : 'member',
    householdId: record.householdId,
    token,
    expiresAt: record.expiresAt,
  };
}

/** Collaborators used to create and maintain invites. */
export interface InviteServiceDependencies {
  store: InviteStore;
  tokens: TokenService;
}

/** Invite operations the application exposes to adapters. */
export interface InviteService {
  createInvite(input: CreateInviteInput): Promise<Invite>;
  findPending(email: string): Promise<PendingInvite | null>;
  markAccepted(email: string): Promise<void>;
}

/**
 * Create a pending invite, or rotate an existing pending invite for the same
 * email so only one pending invite remains.
 *
 * The plaintext token is returned once; only its hash is stored.
 */
export function createInviteService({
  store,
  tokens,
}: InviteServiceDependencies): InviteService {
  return {
    async createInvite(input: CreateInviteInput): Promise<Invite> {
      const email = normalizeEmail(input.email);

      if (!isValidInviteEmail(email)) {
        throw new InviteError(`invalid invite email ${JSON.stringify(input.email)}`);
      }

      if (!isRole(input.role)) {
        throw new InviteError(`invalid invite role ${JSON.stringify(input.role)}`);
      }

      if (email === normalizeEmail(DEVICE_EMAIL)) {
        throw new InviteError('the reserved device account cannot be invited');
      }

      const existingUser = await store.findUserByEmail(email);
      if (existingUser !== null) {
        throw new InviteError('a user with that email already exists');
      }

      const householdId = await store.findSingleHouseholdId();
      if (householdId === null) {
        throw new InviteError('no household exists to invite into');
      }

      const token = tokens.generate();
      const tokenHash = tokens.hash(token);
      const expiresInDays = input.expiresInDays ?? DEFAULT_EXPIRY_DAYS;
      const expiresAt = new Date(Date.now() + expiresInDays * MILLISECONDS_PER_DAY);

      const write: InviteWrite = {
        email,
        role: input.role,
        householdId,
        tokenHash,
        invitedBy: input.invitedBy ?? null,
        expiresAt,
      };

      const pendingId = await store.findLatestPendingInviteId(email);
      if (pendingId === null) {
        const record = await store.insertInvite(write);
        if (record === null) {
          throw new InviteError('failed to create the invite');
        }
        return toInvite(record, token);
      }

      const record = await store.rotateInvite(pendingId, write);
      if (record === null) {
        throw new InviteError('failed to rotate the pending invite');
      }
      return toInvite(record, token);
    },

    async findPending(email: string): Promise<PendingInvite | null> {
      const record = await store.findPendingInvite(normalizeEmail(email));
      if (record === null) {
        return null;
      }

      return {
        id: record.id,
        householdId: record.householdId,
        role: isRole(record.role) ? record.role : 'member',
      };
    },

    async markAccepted(email: string): Promise<void> {
      await store.markInvitesAccepted(normalizeEmail(email));
    },
  };
}

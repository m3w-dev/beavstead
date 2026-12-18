import 'server-only';

import type postgres from 'postgres';
import type {
  InviteRecord,
  InviteStore,
  InviteWrite,
  PendingInviteRecord,
} from '../../application/ports';

interface InviteRow {
  id: string;
  email: string;
  role: string;
  household_id: string;
  expires_at: Date;
}

function toInviteRecord(row: InviteRow): InviteRecord {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    householdId: row.household_id,
    expiresAt: row.expires_at,
  };
}

/** PostgreSQL-backed {@link InviteStore}. */
export function createInviteStore(sql: postgres.Sql): InviteStore {
  return {
    async findSingleHouseholdId(): Promise<string | null> {
      const rows = await sql<{ id: string }[]>`
        select id from households order by created_at asc, id asc limit 1
      `;
      return rows[0]?.id ?? null;
    },

    async findUserByEmail(email: string): Promise<{ id: string } | null> {
      const rows = await sql<{ id: string }[]>`
        select id from users where lower(email) = lower(${email}) limit 1
      `;
      return rows[0] ?? null;
    },

    async findLatestPendingInviteId(email: string): Promise<string | null> {
      const rows = await sql<{ id: string }[]>`
        select id from invites
        where lower(email) = lower(${email}) and accepted_at is null
        order by created_at desc, id desc
        limit 1
      `;
      return rows[0]?.id ?? null;
    },

    async insertInvite(write: InviteWrite): Promise<InviteRecord | null> {
      const rows = await sql<InviteRow[]>`
        insert into invites (household_id, email, role, token_hash, invited_by, expires_at)
        values (
          ${write.householdId},
          ${write.email},
          ${write.role},
          ${write.tokenHash},
          ${write.invitedBy},
          ${write.expiresAt}
        )
        returning id, email, role, household_id, expires_at
      `;
      const row = rows[0];
      return row === undefined ? null : toInviteRecord(row);
    },

    async rotateInvite(id: string, write: InviteWrite): Promise<InviteRecord | null> {
      const rows = await sql<InviteRow[]>`
        update invites
        set email = ${write.email},
            role = ${write.role},
            token_hash = ${write.tokenHash},
            expires_at = ${write.expiresAt},
            invited_by = ${write.invitedBy}
        where id = ${id}
        returning id, email, role, household_id, expires_at
      `;
      const row = rows[0];
      return row === undefined ? null : toInviteRecord(row);
    },

    async findPendingInvite(email: string): Promise<PendingInviteRecord | null> {
      const rows = await sql<
        { id: string; household_id: string; role: string }[]
      >`
        select id, household_id, role from invites
        where lower(email) = lower(${email})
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
        role: row.role,
      };
    },

    async markInvitesAccepted(email: string): Promise<void> {
      await sql`
        update invites
        set accepted_at = now()
        where lower(email) = lower(${email})
          and accepted_at is null
          and expires_at > now()
      `;
    },
  };
}

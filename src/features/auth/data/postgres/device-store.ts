import 'server-only';

import type postgres from 'postgres';
import type { DeviceStore, DeviceUser } from '../../application/ports';

interface DeviceUserRow {
  id: string;
  email: string;
  display_name: string;
  role: string;
  kind: string;
  household_id: string;
}

/** PostgreSQL-backed {@link DeviceStore}. */
export function createDeviceStore(sql: postgres.Sql): DeviceStore {
  return {
    async findDefaultHouseholdId(): Promise<string | null> {
      const rows = await sql<{ id: string }[]>`
        select id from households order by created_at asc, id asc limit 1
      `;
      return rows[0]?.id ?? null;
    },

    async insertDeviceUser(input): Promise<void> {
      await sql`
        insert into users (household_id, email, display_name, role, kind, email_verified)
        values (
          ${input.householdId},
          ${input.email},
          ${input.displayName},
          'limited',
          'device',
          true
        )
        on conflict do nothing
      `;
    },

    async findDeviceUser(
      householdId: string,
      email: string,
    ): Promise<DeviceUser | null> {
      const rows = await sql<DeviceUserRow[]>`
        select id, email, display_name, role, kind, household_id
        from users
        where household_id = ${householdId}
          and lower(email) = lower(${email})
          and kind = 'device'
        limit 1
      `;
      const row = rows[0];
      if (row === undefined) {
        return null;
      }

      return {
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        role: 'limited',
        kind: 'device',
        householdId: row.household_id,
      };
    },

    async findOccupantKind(
      householdId: string,
      email: string,
    ): Promise<string | null> {
      const rows = await sql<{ kind: string }[]>`
        select kind from users
        where household_id = ${householdId}
          and lower(email) = lower(${email})
        limit 1
      `;
      return rows[0]?.kind ?? null;
    },
  };
}

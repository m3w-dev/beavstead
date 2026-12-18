import 'server-only';

import type postgres from 'postgres';
import type { HouseholdPin, PinStore } from '../../application/ports';

/** PostgreSQL-backed {@link PinStore}. */
export function createPinStore(sql: postgres.Sql): PinStore {
  return {
    async readHouseholdPin(): Promise<HouseholdPin | null> {
      const rows = await sql<{ id: string; pin_hash: string | null }[]>`
        select id, pin_hash from households order by created_at asc, id asc limit 1
      `;

      const row = rows[0];
      if (row === undefined || row.pin_hash === null) {
        return null;
      }

      return { householdId: row.id, pinHash: row.pin_hash };
    },
  };
}

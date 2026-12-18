import 'server-only';

import type postgres from 'postgres';
import type {
  HouseholdPin,
  HouseholdPinChange,
  PinStore,
} from '../../application/ports';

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

    async setHouseholdPinAndRevokeSessions({
      householdId,
      pinHash,
      deviceUserId,
    }: HouseholdPinChange): Promise<void> {
      await sql.begin(async (trx) => {
        await trx`
          update households set pin_hash = ${pinHash} where id = ${householdId}
        `;

        await trx`delete from sessions where user_id = ${deviceUserId}`;
      });
    },
  };
}

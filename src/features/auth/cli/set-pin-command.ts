import 'server-only';

import type postgres from 'postgres';
import { createDeviceService } from '../application/device-service.ts';
import { nodePinHasher } from '../data/crypto/pin-hasher.ts';
import { createDeviceStore } from '../data/postgres/device-store.ts';

/** Hash and store the household PIN, revoking existing device sessions. */
export async function runSetPinCommand(
  sql: postgres.Sql,
  pin: string,
): Promise<void> {
  // Validation happened in the CLI parser; hashPin re-asserts the same contract.
  const pinHash = await nodePinHasher.hash(pin);
  const devices = createDeviceService({ store: createDeviceStore(sql) });
  const device = await devices.ensureDeviceUser();

  await sql.begin(async (trx) => {
    await trx`
      update households set pin_hash = ${pinHash} where id = ${device.householdId}
    `;

    // A changed PIN must invalidate any previously issued device sessions. The
    // update and delete commit together so a PIN change and revocation cannot
    // be observed half-applied.
    await trx`delete from sessions where user_id = ${device.id}`;
  });

  console.log(`[beavstead] household PIN updated for device user ${device.id}`);
}

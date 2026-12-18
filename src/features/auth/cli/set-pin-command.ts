import 'server-only';

import type { DatabaseClient } from '../../../platform/db/connection.ts';
import { createDeviceService } from '../application/device-service.ts';
import { nodePinHasher } from '../data/crypto/pin-hasher.ts';
import { createDeviceStore } from '../data/postgres/device-store.ts';
import { createPinStore } from '../data/postgres/pin-store.ts';

/** Hash and store the household PIN, revoking existing device sessions. */
export async function runSetPinCommand(
  sql: DatabaseClient,
  pin: string,
): Promise<void> {
  // Validation happened in the CLI parser; hashPin re-asserts the same contract.
  const pinHash = await nodePinHasher.hash(pin);
  const devices = createDeviceService({ store: createDeviceStore(sql) });
  const device = await devices.ensureDeviceUser();

  // A changed PIN must invalidate any previously issued device sessions. The
  // update and delete commit together so a PIN change and revocation cannot
  // be observed half-applied.
  await createPinStore(sql).setHouseholdPinAndRevokeSessions({
    householdId: device.householdId,
    pinHash,
    deviceUserId: device.id,
  });

  console.log(`[beavstead] household PIN updated for device user ${device.id}`);
}

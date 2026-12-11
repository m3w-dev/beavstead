import { DEVICE_DISPLAY_NAME, DEVICE_EMAIL } from '../domain/identity.ts';
import type { DeviceStore, DeviceUser } from './ports.ts';

/** Collaborators used to ensure the reserved device account exists. */
export interface DeviceServiceDependencies {
  store: DeviceStore;
}

/** Device-account operations the application exposes to adapters. */
export interface DeviceService {
  ensureDeviceUser(householdId?: string): Promise<DeviceUser>;
}

/**
 * Ensure the reserved device user exists and return it.
 *
 * Creation is idempotent: a concurrent or repeated call re-selects the same
 * row rather than failing on the household/email unique index.
 */
export function createDeviceService({
  store,
}: DeviceServiceDependencies): DeviceService {
  return {
    async ensureDeviceUser(householdId?: string): Promise<DeviceUser> {
      const targetHousehold =
        householdId ?? (await store.findDefaultHouseholdId());
      if (targetHousehold === null) {
        throw new Error('cannot create the device user without a household');
      }

      await store.insertDeviceUser({
        householdId: targetHousehold,
        email: DEVICE_EMAIL,
        displayName: DEVICE_DISPLAY_NAME,
      });

      const device = await store.findDeviceUser(targetHousehold, DEVICE_EMAIL);
      if (device !== null) {
        return device;
      }

      const occupant = await store.findOccupantKind(targetHousehold, DEVICE_EMAIL);
      if (occupant !== null) {
        throw new Error(
          `the reserved device email ${DEVICE_EMAIL} is occupied by a ${occupant} user`,
        );
      }
      throw new Error('the device user could not be created or found');
    },
  };
}

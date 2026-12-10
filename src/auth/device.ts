import type postgres from 'postgres';

/**
 * Reserved address for the single household device account.
 *
 * The device user pairs with a PIN rather than an emailed sign-in code, so it
 * must never be invited or used for an interactive login.
 */
export const DEVICE_EMAIL = 'device@beavstead.invalid';

/** Display name shown for the reserved device account. */
export const DEVICE_DISPLAY_NAME = 'Household display';

/** The reserved device account as returned to callers. */
export interface DeviceUser {
  id: string;
  email: string;
  displayName: string;
  role: 'limited';
  kind: 'device';
  householdId: string;
}

interface DeviceUserRow {
  id: string;
  email: string;
  display_name: string;
  role: string;
  kind: string;
  household_id: string;
}

async function resolveHouseholdId(
  sql: postgres.Sql,
  householdId: string | undefined,
): Promise<string> {
  if (householdId !== undefined) {
    return householdId;
  }

  const rows = await sql<{ id: string }[]>`
    select id from households order by created_at asc, id asc limit 1
  `;
  const row = rows[0];
  if (row === undefined) {
    throw new Error('cannot create the device user without a household');
  }
  return row.id;
}

/**
 * Ensure the reserved device user exists and return it.
 *
 * Creation is idempotent: a concurrent or repeated call re-selects the same
 * row rather than failing on the household/email unique index.
 */
export async function ensureDeviceUser(
  sql: postgres.Sql,
  householdId?: string,
): Promise<DeviceUser> {
  const targetHousehold = await resolveHouseholdId(sql, householdId);

  await sql`
    insert into users (household_id, email, display_name, role, kind, email_verified)
    values (
      ${targetHousehold},
      ${DEVICE_EMAIL},
      ${DEVICE_DISPLAY_NAME},
      'limited',
      'device',
      true
    )
    on conflict do nothing
  `;

  const rows = await sql<DeviceUserRow[]>`
    select id, email, display_name, role, kind, household_id
    from users
    where household_id = ${targetHousehold}
      and lower(email) = lower(${DEVICE_EMAIL})
      and kind = 'device'
    limit 1
  `;
  const row = rows[0];
  if (row === undefined) {
    const occupant = await sql<{ kind: string }[]>`
      select kind from users
      where household_id = ${targetHousehold}
        and lower(email) = lower(${DEVICE_EMAIL})
      limit 1
    `;
    if (occupant[0] !== undefined) {
      throw new Error(
        `the reserved device email ${DEVICE_EMAIL} is occupied by a ${occupant[0].kind} user`,
      );
    }
    throw new Error('the device user could not be created or found');
  }

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: 'limited',
    kind: 'device',
    householdId: row.household_id,
  };
}

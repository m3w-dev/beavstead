import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import type postgres from 'postgres';
import { z } from 'zod';
import { DEVICE_EMAIL, ensureDeviceUser } from './device';
import { verifyPin } from './pin';

/** Path, relative to the auth base path, that exchanges a PIN for a session. */
export const PIN_SIGN_IN_PATH = '/pin/sign-in';

/** Lifetime of a household-device session, in seconds. */
export const PIN_SESSION_TTL_SECONDS = 15 * 60;

/** Input accepted by {@link pinPlugin}. */
export interface PinPluginOptions {
  /** PostgreSQL client used to read the household PIN and device account. */
  sql: postgres.Sql;
}

const pinSignInBodySchema = z.object({
  pin: z.string(),
});

/**
 * The single generic rejection used for both an unconfigured household and a
 * wrong PIN, so a caller cannot tell the two states apart.
 */
function invalidPin(): APIError {
  return new APIError('UNAUTHORIZED', { message: 'Invalid PIN.' });
}

async function readHouseholdPin(
  sql: postgres.Sql,
): Promise<{ householdId: string; pinHash: string } | null> {
  const rows = await sql<{ id: string; pin_hash: string | null }[]>`
    select id, pin_hash from households order by created_at asc, id asc limit 1
  `;

  const row = rows[0];
  if (row === undefined || row.pin_hash === null) {
    return null;
  }

  return { householdId: row.id, pinHash: row.pin_hash };
}

/**
 * Better Auth plugin that signs the household device user in with the
 * household's PIN instead of an emailed code.
 *
 * A successful sign-in issues a short-lived (15 minute) device session, marked
 * with `kind: 'device'`, and sets the normal session cookie with a matching
 * `Max-Age`.
 */
export function pinPlugin({ sql }: PinPluginOptions): BetterAuthPlugin {
  return {
    id: 'pin',
    endpoints: {
      pinSignIn: createAuthEndpoint(
        PIN_SIGN_IN_PATH,
        {
          method: 'POST',
          body: pinSignInBodySchema,
        },
        async (ctx) => {
          const household = await readHouseholdPin(sql);
          if (household === null) {
            throw invalidPin();
          }

          const matches = await verifyPin(ctx.body.pin, household.pinHash);
          if (!matches) {
            throw invalidPin();
          }

          await ensureDeviceUser(sql, household.householdId);

          const device = await ctx.context.internalAdapter.findUserByEmail(DEVICE_EMAIL);
          if (device === null) {
            throw new APIError('INTERNAL_SERVER_ERROR', {
              message: 'The household device account could not be loaded.',
            });
          }

          const session = await ctx.context.internalAdapter.createSession(
            device.user.id,
            false,
            {
              kind: 'device',
              expiresAt: new Date(Date.now() + PIN_SESSION_TTL_SECONDS * 1000),
            },
            true,
          );

          await setSessionCookie(ctx, { session, user: device.user }, false, {
            maxAge: PIN_SESSION_TTL_SECONDS,
          });

          return ctx.json({
            user: {
              id: device.user.id,
              email: device.user.email,
              name: device.user.name,
              role: 'limited',
              kind: 'device',
            },
          });
        },
      ),
    },
  };
}

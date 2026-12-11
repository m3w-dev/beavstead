import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { z } from 'zod';
import type { DeviceService } from '../../application/device-service';
import type { PinHasher, PinStore } from '../../application/ports';
import { DEVICE_EMAIL } from '../../domain/identity';
import { PIN_SESSION_TTL_SECONDS } from '../../domain/session';

/** Path, relative to the auth base path, that exchanges a PIN for a session. */
export const PIN_SIGN_IN_PATH = '/pin/sign-in';

/** Input accepted by {@link pinPlugin}. */
export interface PinPluginOptions {
  /** Reads the household PIN hash. */
  pinStore: PinStore;
  /** Verifies a supplied PIN against the stored hash. */
  pinHasher: PinHasher;
  /** Ensures and returns the reserved device account. */
  deviceService: DeviceService;
  /** Lifetime of a device session, in seconds. Defaults to 15 minutes. */
  sessionTtlSeconds?: number;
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

/**
 * Better Auth plugin that signs the household device user in with the
 * household's PIN instead of an emailed code.
 *
 * A successful sign-in issues a short-lived (15 minute) device session, marked
 * with `kind: 'device'`, and sets the normal session cookie with a matching
 * `Max-Age`.
 */
export function pinPlugin({
  pinStore,
  pinHasher,
  deviceService,
  sessionTtlSeconds = PIN_SESSION_TTL_SECONDS,
}: PinPluginOptions): BetterAuthPlugin {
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
          const household = await pinStore.readHouseholdPin();
          if (household === null) {
            throw invalidPin();
          }

          const matches = await pinHasher.verify(ctx.body.pin, household.pinHash);
          if (!matches) {
            throw invalidPin();
          }

          await deviceService.ensureDeviceUser(household.householdId);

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
              expiresAt: new Date(Date.now() + sessionTtlSeconds * 1000),
            },
            true,
          );

          await setSessionCookie(ctx, { session, user: device.user }, false, {
            maxAge: sessionTtlSeconds,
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

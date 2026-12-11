import { createHmac } from 'node:crypto';
import { kyselyAdapter } from '@better-auth/kysely-adapter';
import type {
  BetterAuthOptions,
  BetterAuthPlugin,
  BetterAuthRateLimitOptions,
} from 'better-auth';
import { emailOTP } from 'better-auth/plugins/email-otp';
import type { Kysely } from 'kysely';
import type postgres from 'postgres';
import type { Mailer } from '../../../../platform/email';
import type { InviteService } from '../../application/invite-service';
import type { InviteStore } from '../../application/ports';
import { PERSONAL_SESSION_TTL_SECONDS } from '../../domain/session';
import { wrapSessionTokenAdapter } from './adapter';
import { DISABLED_PATHS } from './disabled-paths';
import {
  createAfterHooks,
  createDatabaseHooks,
  createSendVerificationOtp,
} from './hooks';

/** Rate-limit overrides accepted by {@link buildAuthOptions}. */
export type AuthRateLimitOptions = Pick<
  BetterAuthRateLimitOptions,
  'enabled' | 'window' | 'max' | 'customRules'
>;

/** Dependencies used to build the Better Auth options. */
export interface BuildAuthOptionsInput {
  /** PostgreSQL client, used by the session household hook. */
  sql: postgres.Sql;
  /** Kysely client wrapped with session-token hashing. */
  kysely: Kysely<any>;
  /** Better Auth signing/encryption secret. */
  secret: string;
  /** Public origin Better Auth trusts and uses to build links. */
  baseURL?: string;
  /** Transport used to deliver sign-in codes. */
  mailer: Mailer;
  /** Pending-invite lookup and acceptance. */
  invites: InviteService;
  /** Existing-user lookup used by the sign-in code policy. */
  inviteStore: InviteStore;
  /** Better Auth plugin that signs the device account in with the household PIN. */
  pinPlugin: BetterAuthPlugin;
  /** Origins Better Auth should trust for a request. */
  trustedOrigins: (request?: Request) => string[];
  /** Whether auth cookies carry the `Secure` attribute. Defaults to `false`. */
  cookieSecure?: boolean;
  /** Rate-limit overrides. Defaults to enabled with a 60 second / 100 request window. */
  rateLimit?: AuthRateLimitOptions;
}

/**
 * Build the Better Auth options for the invitation-only household flow.
 *
 * The database adapter stores session tokens as SHA-256 hashes while Better
 * Auth continues to see raw tokens.
 */
export function buildAuthOptions(input: BuildAuthOptionsInput): BetterAuthOptions {
  const secureCookies = input.cookieSecure ?? false;

  const database = (authOptions: BetterAuthOptions) =>
    wrapSessionTokenAdapter(
      kyselyAdapter(input.kysely, { type: 'postgres', transaction: true })(authOptions),
    );

  return {
    appName: 'Beavstead',
    secret: input.secret,
    ...(input.baseURL === undefined ? {} : { baseURL: input.baseURL }),
    // A configured base URL is the allowlist: no request-derived origin is
    // added. Only when it is absent do the request URL and Host origins apply
    // (never a caller-supplied Origin header), so requests are not rejected
    // with INVALID_ORIGIN.
    trustedOrigins: input.trustedOrigins,
    database,
    user: {
      modelName: 'users',
      fields: {
        name: 'display_name',
        emailVerified: 'email_verified',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        image: 'image',
      },
      additionalFields: {
        householdId: {
          type: 'string',
          required: false,
          input: false,
          fieldName: 'household_id',
        },
        role: {
          type: 'string',
          required: false,
          input: false,
          fieldName: 'role',
        },
        kind: {
          type: 'string',
          required: false,
          input: false,
          fieldName: 'kind',
        },
      },
    },
    session: {
      modelName: 'sessions',
      fields: {
        token: 'token_hash',
        userId: 'user_id',
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
      },
      additionalFields: {
        householdId: {
          type: 'string',
          required: false,
          input: false,
          fieldName: 'household_id',
        },
        kind: {
          type: 'string',
          required: false,
          input: false,
          fieldName: 'kind',
        },
      },
      // Personal sessions last seven days. Set explicitly so the documented
      // lifetime does not depend on a Better Auth library default.
      expiresIn: PERSONAL_SESSION_TTL_SECONDS,
      cookieCache: {
        enabled: false,
      },
      // Sessions are absolute: personal sessions last seven days and PIN
      // device sessions last fifteen minutes, with no sliding refresh. Letting
      // get-session apply the global refresh would extend a device session to
      // the personal expiry.
      disableSessionRefresh: true,
    },
    account: {
      modelName: 'accounts',
      fields: {
        userId: 'user_id',
        accountId: 'account_id',
        providerId: 'provider_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    verification: {
      modelName: 'verifications',
      fields: {
        expiresAt: 'expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
      storeIdentifier: 'hashed',
    },
    emailAndPassword: {
      enabled: false,
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        resendStrategy: 'rotate',
        disableSignUp: false,
        // A keyed HMAC keeps the stored OTP useless to a database-only reader
        // who could otherwise brute-force a six-digit code offline.
        storeOTP: {
          hash: async (otp) =>
            createHmac('sha256', input.secret).update(otp).digest('hex'),
        },
        sendVerificationOTP: createSendVerificationOtp({
          invites: input.invites,
          inviteStore: input.inviteStore,
          mailer: input.mailer,
        }),
      }),
      input.pinPlugin,
    ],
    hooks: createAfterHooks(),
    databaseHooks: createDatabaseHooks({
      sql: input.sql,
      invites: input.invites,
    }),
    rateLimit: {
      enabled: input.rateLimit?.enabled ?? true,
      window: input.rateLimit?.window ?? 60,
      max: input.rateLimit?.max ?? 100,
      customRules: {
        // Default: at most five PIN attempts per minute. Caller-supplied
        // rules win so tests and deployments can override this default.
        '/pin/sign-in': { window: 60, max: 5 },
        ...(input.rateLimit?.customRules ?? {}),
      },
    },
    advanced: {
      useSecureCookies: secureCookies,
      cookiePrefix: 'beavstead',
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: secureCookies,
      },
      database: {
        // The project owns its schema; runtime introspection of this custom
        // adapter is unnecessary and noisy.
        validateSchema: false,
        generateId: 'uuid',
      },
    },
    disabledPaths: [...DISABLED_PATHS],
  };
}

import { createHmac } from 'node:crypto';
import { kyselyAdapter } from '@better-auth/kysely-adapter';
import { APIError, betterAuth } from 'better-auth';
import type { BetterAuthOptions, BetterAuthRateLimitOptions } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { Kysely } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import postgres from 'postgres';
import { resolveDatabaseUrl } from '../platform/db/connection';
import { createMailer } from '../platform/email';
import type { Mailer } from '../platform/email';
import { wrapSessionTokenAdapter } from './adapter';
import { readAuthConfig } from './config';
import { DEVICE_EMAIL } from './device';
import { findPendingInviteByEmail, markInviteAccepted } from './invites';
import { buildTrustedOrigins } from './origins';
import { PIN_SESSION_TTL_SECONDS, pinPlugin } from './pin-plugin';

/** Rate-limit overrides accepted by {@link createAuth}. */
export type AuthRateLimitOptions = Pick<
  BetterAuthRateLimitOptions,
  'enabled' | 'window' | 'max' | 'customRules'
>;

/** Input accepted by {@link createAuth}. */
export interface CreateAuthOptions {
  /** PostgreSQL connection string. */
  databaseUrl: string;
  /** Better Auth signing/encryption secret. */
  secret: string;
  /** Public origin Better Auth trusts and uses to build links. */
  baseURL?: string;
  /** Transport used to deliver sign-in codes. */
  mailer: Mailer;
  /** Whether auth cookies carry the `Secure` attribute. Defaults to `false`. */
  cookieSecure?: boolean;
  /** Rate-limit overrides. Defaults to enabled with a 60 second / 100 request window. */
  rateLimit?: AuthRateLimitOptions;
}

/** Paths that are not part of this application's invitation-only auth flow. */
const DISABLED_PATHS: readonly string[] = [
  '/sign-up/email',
  '/sign-in/email',
  '/sign-in/social',
  '/reset-password',
  '/request-password-reset',
  '/forget-password',
  '/send-verification-email',
  '/verify-email',
  '/change-email',
  '/change-password',
  '/set-password',
  '/delete-user',
  '/email-otp/request-password-reset',
  '/email-otp/reset-password',
  '/forget-password/email-otp',
  '/email-otp/verify-email',
  '/email-otp/change-email',
  '/email-otp/request-email-change',
  '/email-otp/check-verification-otp',
  '/list-sessions',
  '/revoke-other-sessions',
];

/**
 * Build a Better Auth instance backed by PostgreSQL.
 *
 * The returned bundle owns the postgres client and the Kysely instance used by
 * the adapter; call {@link AuthBundle.close} to release them. The database
 * adapter stores session tokens as SHA-256 hashes while Better Auth continues
 * to see raw tokens.
 */
export async function createAuth(options: CreateAuthOptions) {
  const sql = postgres(options.databaseUrl);
  const secureCookies = options.cookieSecure ?? false;

  let kysely: Kysely<any> | undefined;
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;

    if (kysely !== undefined) {
      // Kysely's PostgresJS driver ends the underlying postgres client.
      await kysely.destroy();
      return;
    }

    await sql.end({ timeout: 5 });
  };

  try {
    const client = new Kysely<any>({
      dialect: new PostgresJSDialect({ postgres: sql }),
    });
    kysely = client;

    const database = (authOptions: BetterAuthOptions) =>
      wrapSessionTokenAdapter(
        kyselyAdapter(client, { type: 'postgres', transaction: true })(authOptions),
      );

    const authOptions: BetterAuthOptions = {
      appName: 'Beavstead',
      secret: options.secret,
      ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
      // A configured base URL is the allowlist: no request-derived origin is
      // added. Only when it is absent do the request URL and Host origins apply
      // (never a caller-supplied Origin header), so requests are not rejected
      // with INVALID_ORIGIN.
      trustedOrigins: (request?: Request) => buildTrustedOrigins(options, request),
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
        expiresIn: 7 * 24 * 60 * 60,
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
              createHmac('sha256', options.secret).update(otp).digest('hex'),
          },
          async sendVerificationOTP({ email, otp, type }) {
            if (type !== 'sign-in') {
              return;
            }

            const normalized = email.trim().toLowerCase();
            if (normalized === '' || normalized === DEVICE_EMAIL) {
              return;
            }

            const invite = await findPendingInviteByEmail(sql, normalized);
            if (invite === null) {
              // Returning members have no pending invite but must still be able
              // to sign in; the user.create.before hook enforces invites for
              // genuinely new users.
              const existing = await sql<{ id: string }[]>`
                select id from users where lower(email) = lower(${normalized}) limit 1
              `;
              if (existing[0] === undefined) {
                return;
              }
            }

            await options.mailer.sendSignInCode({
              to: normalized,
              code: otp,
              expiresInMinutes: 10,
            });
          },
        }),
        pinPlugin({ sql }),
      ],
      hooks: {
        after: createAuthMiddleware(async (ctx) => {
          // Sessions are absolute, so refresh is disabled: personal sessions
          // last seven days and PIN device sessions last fifteen minutes.
          // Re-issue only the device session's browser cookie at the remaining
          // database TTL so its Max-Age never exceeds or silently outlives the
          // stored session.
          if (ctx.path !== '/get-session') {
            return;
          }

          const current = ctx.context.session;
          if (current?.session?.kind !== 'device') {
            return;
          }

          const remainingMs = current.session.expiresAt.getTime() - Date.now();
          if (remainingMs <= 0) {
            return;
          }

          const maxAge = Math.min(PIN_SESSION_TTL_SECONDS, Math.ceil(remainingMs / 1000));
          const sessionToken = ctx.context.authCookies.sessionToken;
          await ctx.setSignedCookie(
            sessionToken.name,
            current.session.token,
            ctx.context.secret,
            { ...sessionToken.attributes, maxAge },
          );
        }),
      },
      databaseHooks: {
        user: {
          create: {
            async before(user) {
              const email =
                typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
              const invite = email === '' ? null : await findPendingInviteByEmail(sql, email);
              if (invite === null) {
                throw new APIError('BAD_REQUEST', {
                  message: 'An invitation is required to sign in.',
                });
              }

              const name =
                typeof user.name === 'string' && user.name.trim() !== ''
                  ? user.name
                  : (email.split('@')[0] ?? email);

              return {
                data: {
                  ...user,
                  email,
                  name,
                  householdId: invite.householdId,
                  role: invite.role,
                  kind: 'person',
                  emailVerified: true,
                },
              };
            },
            async after(user) {
              if (typeof user.email === 'string' && user.email !== '') {
                await markInviteAccepted(sql, user.email);
              }
            },
          },
        },
        session: {
          create: {
            async before(session) {
              const userId =
                typeof session.userId === 'string' ? session.userId : '';
              if (userId === '') {
                throw new APIError('BAD_REQUEST', {
                  message: 'Cannot create a session without a user.',
                });
              }

              const rows = await sql<{ household_id: string }[]>`
                select household_id from users where id = ${userId} limit 1
              `;
              const row = rows[0];
              if (row === undefined) {
                throw new APIError('BAD_REQUEST', {
                  message: 'Cannot create a session for an unknown user.',
                });
              }

              return {
                data: {
                  ...session,
                  householdId: row.household_id,
                },
              };
            },
          },
        },
      },
      rateLimit: {
        enabled: options.rateLimit?.enabled ?? true,
        window: options.rateLimit?.window ?? 60,
        max: options.rateLimit?.max ?? 100,
        customRules: {
          // Default: at most five PIN attempts per minute. Caller-supplied
          // rules win so tests and deployments can override this default.
          '/pin/sign-in': { window: 60, max: 5 },
          ...(options.rateLimit?.customRules ?? {}),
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

    const auth = betterAuth(authOptions);

    return { auth, sql, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** The instance returned by {@link createAuth}. */
export type AuthBundle = Awaited<ReturnType<typeof createAuth>>;

let authPromise: Promise<AuthBundle> | undefined;

async function createAuthFromEnvironment(): Promise<AuthBundle> {
  const config = readAuthConfig(process.env);

  if (config.mail.transport === 'console') {
    console.warn(
      '[beavstead] EMAIL_TRANSPORT=console: sign-in codes are written to the server log. Configure RESEND_API_KEY and EMAIL_FROM for real email delivery.',
    );
  }

  return createAuth({
    databaseUrl: resolveDatabaseUrl(process.env),
    secret: config.secret,
    ...(config.baseURL === undefined ? {} : { baseURL: config.baseURL }),
    mailer: createMailer(config.mail),
    cookieSecure: config.cookieSecure,
  });
}

/**
 * Lazily create and cache the process-wide auth instance from the environment.
 *
 * A failed initialization is not cached, so a later call can retry.
 */
export function getAuth(): Promise<AuthBundle> {
  if (authPromise === undefined) {
    authPromise = createAuthFromEnvironment().catch((error: unknown) => {
      authPromise = undefined;
      throw error;
    });
  }
  return authPromise;
}

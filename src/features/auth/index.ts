import 'server-only';

import { betterAuth } from 'better-auth';
import { Kysely } from 'kysely';
import { PostgresJSDialect } from 'kysely-postgres-js';
import postgres from 'postgres';
import { resolveDatabaseUrl } from '../../platform/db/connection';
import { createMailer } from '../../platform/email';
import type { Mailer } from '../../platform/email';
import { createDeviceService } from './application/device-service';
import { createInviteService } from './application/invite-service';
import { readAuthConfig } from './config';
import { buildAuthOptions } from './data/better-auth/config';
import type { AuthRateLimitOptions } from './data/better-auth/config';
import { nodePinHasher } from './data/crypto/pin-hasher';
import { nodeTokenService } from './data/crypto/token-service';
import { createDeviceStore } from './data/postgres/device-store';
import { createInviteStore } from './data/postgres/invite-store';
import { createPinStore } from './data/postgres/pin-store';
import { pinPlugin } from './network/server/pin-plugin';
import { buildTrustedOrigins } from './network/server/trusted-origins';

export type { AuthRateLimitOptions };
export { createAuthHandler } from './network/server/auth-route';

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

/**
 * Build a Better Auth instance backed by PostgreSQL.
 *
 * The bundle owns the postgres and Kysely clients; call {@link AuthBundle.close}
 * to release them. Session tokens are stored as SHA-256 hashes while Better
 * Auth continues to see raw tokens.
 */
export async function createAuth(options: CreateAuthOptions) {
  const sql = postgres(options.databaseUrl);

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

    // Composition: the application services depend on ports, the data
    // adapters implement them against PostgreSQL and Node cryptography.
    const inviteStore = createInviteStore(sql);
    const invites = createInviteService({
      store: inviteStore,
      tokens: nodeTokenService,
    });
    const devices = createDeviceService({ store: createDeviceStore(sql) });
    const pinStore = createPinStore(sql);

    const authOptions = buildAuthOptions({
      sql,
      kysely: client,
      secret: options.secret,
      ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
      mailer: options.mailer,
      invites,
      inviteStore,
      pinPlugin: pinPlugin({
        pinStore,
        pinHasher: nodePinHasher,
        deviceService: devices,
      }),
      trustedOrigins: (request?: Request) =>
        buildTrustedOrigins({ baseURL: options.baseURL }, request),
      ...(options.cookieSecure === undefined
        ? {}
        : { cookieSecure: options.cookieSecure }),
      ...(options.rateLimit === undefined
        ? {}
        : { rateLimit: options.rateLimit }),
    });

    return { auth: betterAuth(authOptions), sql, close };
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

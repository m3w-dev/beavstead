import 'server-only';

import { betterAuth } from 'better-auth';
import { resolveDatabaseUrl } from '../../platform/db/connection';
import { createMailer } from '../../platform/email';
import type { Mailer, MailerDependencies } from '../../platform/email';
import { createLogger } from '../../platform/observability/trace';
import { createCoreEgressBroker } from '../egress';
import { createActorResolver } from './application/actor-service';
import { createDeviceService } from './application/device-service';
import { createInviteService } from './application/invite-service';
import { readAuthConfig } from './config';
import { createAuthDatabase } from './data/better-auth/auth-database';
import { buildAuthOptions } from './data/better-auth/config';
import type { AuthRateLimitOptions } from './data/better-auth/config';
import { createBetterAuthSessionReader } from './data/better-auth/session-reader';
import { nodePinHasher } from './data/crypto/pin-hasher';
import { nodeTokenService } from './data/crypto/token-service';
import { createDeviceStore } from './data/postgres/device-store';
import { createInviteStore } from './data/postgres/invite-store';
import { createPinStore } from './data/postgres/pin-store';
import { withActor } from './network/server/actor-guard';
import { pinPlugin } from './network/server/pin-plugin';
import { buildTrustedOrigins } from './network/server/trusted-origins';

export type { AuthRateLimitOptions };
export type { Actor, Capability, Elevation, SessionClaims, SessionKind } from './domain/actor';
export type { ActorResolver, RequestScopeContext, RequestScopeRunner, SessionReader } from './application/ports';
export type { ActorServiceDependencies } from './application/actor-service';
export type { ActorGuardDependencies, ActorRequestContext, ActorRequestHandler } from './network/server/actor-guard';
export { createActorResolver };
export { withActor };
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
  const database = await createAuthDatabase(options.databaseUrl);
  const sql = database.sql;

  try {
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
      kysely: database.kysely,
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

    const auth = betterAuth(authOptions);
    const actors = createActorResolver({
      sessions: createBetterAuthSessionReader(auth),
    });

    return { auth, sql, close: database.close, actors };
  } catch (error) {
    await database.close();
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
    mailer:
      config.mail.transport === 'resend'
        ? createMailer(config.mail, createResendMailerDependencies())
        : createMailer(config.mail),
    cookieSecure: config.cookieSecure,
  });
}

function createResendMailerDependencies(): MailerDependencies {
  const broker = createCoreEgressBroker({ logger: createLogger() });
  return { egress: { send: (request) => broker.send({ ...request, principal: { kind: 'core', name: 'email' } }) } };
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

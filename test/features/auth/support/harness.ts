import type { Auth } from 'better-auth';
import type postgres from 'postgres';
import { createAuth } from '../../../../src/features/auth';
import type { CreateAuthOptions } from '../../../../src/features/auth';
import type { DeviceService } from '../../../../src/features/auth/application/device-service';
import { createDeviceService } from '../../../../src/features/auth/application/device-service';
import type { InviteService } from '../../../../src/features/auth/application/invite-service';
import { createInviteService } from '../../../../src/features/auth/application/invite-service';
import type {
  ActorResolver,
  PinHasher,
  PinStore,
  TokenService,
} from '../../../../src/features/auth/application/ports';
import { nodePinHasher } from '../../../../src/features/auth/data/crypto/pin-hasher';
import { nodeTokenService } from '../../../../src/features/auth/data/crypto/token-service';
import { createDeviceStore } from '../../../../src/features/auth/data/postgres/device-store';
import { createInviteStore } from '../../../../src/features/auth/data/postgres/invite-store';
import { createPinStore } from '../../../../src/features/auth/data/postgres/pin-store';
import { runMigrateCli, startPostgresCluster } from '../../../platform/db/test-support';
import { CapturingMailer } from './mailer';

/** Base URL the harness tells Better Auth to trust. */
export const BASE_URL = 'http://localhost:8347';

/** Better Auth's default base path, used to build request URLs. */
export const AUTH_BASE_PATH = '/api/auth';

/** Endpoint that mails a sign-in code to an invited address. */
export const SEND_CODE_PATH = `${AUTH_BASE_PATH}/email-otp/send-verification-otp`;

/** Endpoint that exchanges a sign-in code for a session. */
export const SIGN_IN_PATH = `${AUTH_BASE_PATH}/sign-in/email-otp`;

/** Endpoint that resolves the current session. */
export const GET_SESSION_PATH = `${AUTH_BASE_PATH}/get-session`;

/** Secret used by the harness; must be at least 32 characters. */
export const TEST_SECRET = 'beavstead-test-secret-that-is-32-chars';

/** Options accepted by {@link AuthHarness.createScope}. */
export interface CreateScopeOptions {
  /**
   * Base URL configured on the auth instance. Defaults to {@link BASE_URL};
   * `null` omits it so Better Auth must infer the origin from each request.
   */
  baseURL?: string | null;
  /** Overrides for the auth instance's rate limiter. Defaults to disabled. */
  rateLimit?: CreateAuthOptions['rateLimit'];
}

/** One isolated database plus its booted auth instance and application services. */
export interface AuthScope {
  readonly auth: Auth;
  readonly sql: postgres.Sql;
  readonly mailer: CapturingMailer;
  readonly databaseUrl: string;
  /** Invite use cases wired to this scope's database. */
  readonly invites: InviteService;
  /** Reserved device-account use cases wired to this scope's database. */
  readonly devices: DeviceService;
  /** Household PIN reader wired to this scope's database. */
  readonly pinStore: PinStore;
  /** Actor resolver wired to this scope's auth instance. */
  readonly actors: ActorResolver;
  /** Token generation and hashing used by the auth feature. */
  readonly tokenService: TokenService;
  /** PIN hashing and verification used by the auth feature. */
  readonly pinHasher: PinHasher;
  /** Send a request through Better Auth's real handler. */
  request(path: string, init?: RequestInit): Promise<Response>;
  /** Close the auth instance and its database client. */
  close(): Promise<void>;
}

/** A per-file harness that hands out fresh scopes. */
export interface AuthHarness {
  createScope(options?: CreateScopeOptions): Promise<AuthScope>;
  stop(): Promise<void>;
}

/** Construct a request against the auth handler with a trusted Origin. */
function buildRequest(auth: Auth, path: string, init?: RequestInit): Request {
  const url = new URL(path, BASE_URL);
  const headers = new Headers(init?.headers);
  headers.set('origin', BASE_URL);
  if (init?.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  return new Request(url, { ...init, headers });
}

/** Start the ephemeral cluster used by one auth test file. */
export async function startAuthHarness(): Promise<AuthHarness> {
  const cluster = await startPostgresCluster();

  return {
    async createScope(options: CreateScopeOptions = {}): Promise<AuthScope> {
      const databaseUrl = await cluster.createDatabase();

      const migrated = runMigrateCli(databaseUrl);
      if (migrated.status !== 0) {
        throw new Error(
          `migration CLI failed (exit ${migrated.status ?? 'signal'}): ${migrated.stderr.trim()}`,
        );
      }

      const baseURL = options.baseURL === undefined ? BASE_URL : options.baseURL;
      const mailer = new CapturingMailer();
      const bundle = await createAuth({
        databaseUrl,
        secret: TEST_SECRET,
        ...(baseURL === null ? {} : { baseURL }),
        mailer,
        cookieSecure: false,
        rateLimit: options.rateLimit ?? { enabled: false },
      });

      const invites = createInviteService({
        store: createInviteStore(bundle.sql),
        tokens: nodeTokenService,
      });
      const devices = createDeviceService({ store: createDeviceStore(bundle.sql) });
      const pinStore = createPinStore(bundle.sql);

      return {
        auth: bundle.auth,
        sql: bundle.sql,
        mailer,
        databaseUrl,
        invites,
        devices,
        pinStore,
        actors: bundle.actors,
        tokenService: nodeTokenService,
        pinHasher: nodePinHasher,
        request(path: string, init?: RequestInit): Promise<Response> {
          return bundle.auth.handler(buildRequest(bundle.auth, path, init));
        },
        async close(): Promise<void> {
          await bundle.close();
        },
      };
    },
    async stop(): Promise<void> {
      await cluster.stop();
    },
  };
}

/**
 * Integration-test infrastructure for the auth slice.
 *
 * This module is imported by `*.test.ts` files but is deliberately not itself a
 * test: Vitest's `include` pattern only picks up `.test.ts`, so nothing here
 * runs during `pnpm test`.
 *
 * Each test file starts one throwaway PostgreSQL cluster. Each call to
 * `createScope` creates a fresh database in that cluster, applies the real
 * migrations, and boots the real Better Auth instance through `createAuth`, so
 * cookie, OTP, and session behavior is exercised end to end.
 */

import type { Auth } from 'better-auth';
import type postgres from 'postgres';
import { createAuth } from '../../src/auth';
import type { Mailer } from '../../src/auth/mailer';
import { runMigrateCli, startPostgresCluster } from '../db/test-support';

/** Base URL the harness tells Better Auth to trust. */
export const BASE_URL = 'http://localhost:8347';

/** Better Auth's default base path, used to build request URLs. */
export const AUTH_BASE_PATH = '/api/auth';

/** Secret used by the harness; must be at least 32 characters. */
export const TEST_SECRET = 'beavstead-test-secret-that-is-32-chars';

/** A sign-in code captured by {@link CapturingMailer}. */
export interface CapturedMessage {
  to: string;
  code: string;
  expiresInMinutes: number;
}

/**
 * In-memory mailer that records every code instead of sending anything.
 *
 * Tests use this as both the production `Mailer` implementation handed to
 * `createAuth` and the observable record of what was sent.
 */
export class CapturingMailer implements Mailer {
  readonly messages: CapturedMessage[] = [];

  async sendSignInCode(message: CapturedMessage): Promise<void> {
    this.messages.push({ ...message });
  }

  /** The most recent code sent to `email`, or `undefined` when none was. */
  lastCode(email: string): string | undefined {
    const needle = email.toLowerCase();
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const message = this.messages[index];
      if (message !== undefined && message.to.toLowerCase() === needle) {
        return message.code;
      }
    }
    return undefined;
  }

  /** Forget captured messages so a test can assert on a fresh window. */
  reset(): void {
    this.messages.length = 0;
  }
}

/** One isolated database plus its booted auth instance. */
export interface AuthScope {
  readonly auth: Auth;
  readonly sql: postgres.Sql;
  readonly mailer: CapturingMailer;
  readonly databaseUrl: string;
  /** Send a request through Better Auth's real handler. */
  request(path: string, init?: RequestInit): Promise<Response>;
  /** Close the auth instance and its database client. */
  close(): Promise<void>;
}

/** A per-file harness that hands out fresh scopes. */
export interface AuthHarness {
  createScope(): Promise<AuthScope>;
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
    async createScope(): Promise<AuthScope> {
      const databaseUrl = await cluster.createDatabase();

      const migrated = runMigrateCli(databaseUrl);
      if (migrated.status !== 0) {
        throw new Error(
          `migration CLI failed (exit ${migrated.status ?? 'signal'}): ${migrated.stderr.trim()}`,
        );
      }

      const mailer = new CapturingMailer();
      const bundle = await createAuth({
        databaseUrl,
        secret: TEST_SECRET,
        baseURL: BASE_URL,
        mailer,
        cookieSecure: false,
        rateLimit: { enabled: false },
      });

      return {
        auth: bundle.auth,
        sql: bundle.sql,
        mailer,
        databaseUrl,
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

/** Read a response body without consuming the original. */
export async function readJson<T = unknown>(response: Response): Promise<T> {
  return (await response.clone().json()) as T;
}

/** Join every `Set-Cookie` pair into one `Cookie` request header value. */
export function sessionCookieHeader(response: Response): string {
  const pairs: string[] = [];
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';', 1)[0];
    if (pair !== undefined && pair.length > 0) {
      pairs.push(pair);
    }
  }

  if (pairs.length === 0) {
    throw new Error('response did not set a session cookie');
  }

  return pairs.join('; ');
}

/** Pull the raw session token out of a sign-in response body. */
export async function signInToken(response: Response): Promise<string> {
  const body = await readJson<{ token?: unknown }>(response);
  if (typeof body.token !== 'string') {
    throw new Error('sign-in response did not include a string token');
  }
  return body.token;
}

/** A row from the Better Auth `verifications` table. */
export interface VerificationRow {
  id: string;
  identifier: string;
  value: string;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

/** The newest verification row in the current scope. */
export async function latestVerification(sql: postgres.Sql): Promise<VerificationRow> {
  const rows = await sql<VerificationRow[]>`
    select id, identifier, value, expires_at, created_at, updated_at
    from verifications
    order by created_at desc, id desc
    limit 1
  `;

  const row = rows[0];
  if (row === undefined) {
    throw new Error('no verification row was found');
  }
  return row;
}

/** Move the newest verification row's expiry into the past. */
export async function expireLatestVerification(sql: postgres.Sql): Promise<void> {
  await sql`
    update verifications
    set expires_at = now() - interval '1 minute'
    where id = (
      select id from verifications order by created_at desc, id desc limit 1
    )
  `;
}

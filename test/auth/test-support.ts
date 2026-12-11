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
import type { CreateAuthOptions } from '../../src/auth';
import { createInvite } from '../../src/auth/invites';
import type { Invite, Role } from '../../src/auth/invites';
import { hashPin } from '../../src/auth/pin';
import type { Mailer } from '../../src/platform/email';
import { runMigrateCli, startPostgresCluster } from '../platform/db/test-support';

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

/** One parsed `Set-Cookie` header. */
export interface ParsedSetCookie {
  /** Cookie name, such as `beavstead.session_token`. */
  readonly name: string;
  /** Raw, still percent-encoded cookie value. */
  readonly value: string;
  /** Lower-cased attribute names mapped to their values or `true` for flags. */
  readonly attributes: ReadonlyMap<string, string | true>;
  /** The original header value. */
  readonly raw: string;
}

function parseSetCookie(raw: string): ParsedSetCookie {
  const parts = raw.split(';');
  const pair = parts[0];
  if (pair === undefined) {
    throw new Error(`malformed Set-Cookie header: ${raw}`);
  }

  const separator = pair.indexOf('=');
  if (separator < 1) {
    throw new Error(`malformed Set-Cookie pair: ${pair}`);
  }

  const attributes = new Map<string, string | true>();
  for (const part of parts.slice(1)) {
    const attribute = part.trim();
    if (attribute === '') {
      continue;
    }

    const equals = attribute.indexOf('=');
    if (equals < 0) {
      attributes.set(attribute.toLowerCase(), true);
      continue;
    }

    attributes.set(
      attribute.slice(0, equals).toLowerCase(),
      attribute.slice(equals + 1),
    );
  }

  return {
    name: pair.slice(0, separator).trim(),
    value: pair.slice(separator + 1).trim(),
    attributes,
    raw,
  };
}

/** Parse every `Set-Cookie` header on a response. */
export function parseSetCookies(response: Response): ParsedSetCookie[] {
  return response.headers.getSetCookie().map(parseSetCookie);
}

/** The response's session cookie, or a descriptive error when absent. */
export function sessionCookie(response: Response): ParsedSetCookie {
  const cookie = parseSetCookies(response).find((candidate) =>
    candidate.name.includes('session_token'),
  );
  if (cookie === undefined) {
    throw new Error('response did not set a session cookie');
  }
  return cookie;
}

/**
 * Extract the raw session token from a signed session cookie.
 *
 * Better Auth signs cookies as `<token>.<signature>` and percent-encodes the
 * result, so the raw token is the prefix before the final dot.
 */
export function sessionTokenFromCookie(response: Response): string {
  const cookie = sessionCookie(response);
  let decoded: string;
  try {
    decoded = decodeURIComponent(cookie.value);
  } catch {
    throw new Error(`session cookie value is not percent-encoded: ${cookie.value}`);
  }

  const signatureStart = decoded.lastIndexOf('.');
  const token = signatureStart < 1 ? decoded : decoded.slice(0, signatureStart);
  if (token === '') {
    throw new Error('session cookie did not contain a token');
  }
  return token;
}

/** Request credentials and cookies captured from a successful sign-in. */
export interface SessionCredentials {
  readonly response: Response;
  /** Joinable `Cookie` request header for this session. */
  readonly cookie: string;
  /** Raw session token, with the cookie signature removed. */
  readonly token: string;
  /** Every cookie the response set. */
  readonly cookies: readonly ParsedSetCookie[];
}

/** Read the session credentials from a successful sign-in response. */
export function sessionCredentials(response: Response): SessionCredentials {
  return {
    response,
    cookie: sessionCookieHeader(response),
    token: sessionTokenFromCookie(response),
    cookies: parseSetCookies(response),
  };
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

/** A row from the Better Auth `sessions` table. */
export interface SessionRow {
  id: string;
  household_id: string;
  user_id: string;
  token_hash: string;
  kind: string;
  expires_at: Date;
  created_at: Date;
  revoked_at: Date | null;
}

/** The newest session row in the current scope. */
export async function latestSession(sql: postgres.Sql): Promise<SessionRow> {
  const rows = await sql<SessionRow[]>`
    select
      id,
      household_id,
      user_id,
      token_hash,
      kind,
      expires_at,
      created_at,
      revoked_at
    from sessions
    order by created_at desc, id desc
    limit 1
  `;

  const row = rows[0];
  if (row === undefined) {
    throw new Error('no session row was found');
  }
  return row;
}

/**
 * Hash `pin` and store it on the single household.
 *
 * Returns the stored hash so a caller can assert the raw PIN was never kept.
 */
export async function setHouseholdPin(sql: postgres.Sql, pin: string): Promise<string> {
  const hash = await hashPin(pin);
  const rows = await sql<{ id: string }[]>`
    update households set pin_hash = ${hash} returning id
  `;
  if (rows[0] === undefined) {
    throw new Error('no household exists to receive a PIN');
  }
  return hash;
}

/** Input accepted by {@link inviteAndSignIn}. */
export interface InviteAndSignInOptions {
  email: string;
  role: Role;
}

/** A completed OTP sign-in plus the invite that authorized it. */
export interface SignedInSession extends SessionCredentials {
  readonly email: string;
  readonly invite: Invite;
}

/**
 * Invite `email` with `role`, deliver a sign-in code, and complete sign-in.
 *
 * This mirrors the browser-facing email OTP flow rather than using a
 * server-only shortcut, so cookie and session behavior are exercised exactly
 * as a real sign-in would exercise them.
 */
export async function inviteAndSignIn(
  scope: AuthScope,
  options: InviteAndSignInOptions,
): Promise<SignedInSession> {
  const invite = await createInvite(scope.sql, {
    email: options.email,
    role: options.role,
  });
  const email = invite.email;

  scope.mailer.reset();
  const sent = await scope.request(SEND_CODE_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, type: 'sign-in' }),
  });
  if (sent.status !== 200) {
    throw new Error(`could not request a sign-in code (status ${sent.status})`);
  }

  const code = scope.mailer.lastCode(email);
  if (code === undefined) {
    throw new Error(`no sign-in code was sent to ${email}`);
  }

  const response = await scope.request(SIGN_IN_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, otp: code }),
  });
  if (response.status !== 200) {
    throw new Error(`OTP sign-in failed (status ${response.status})`);
  }

  return { email, invite, ...sessionCredentials(response) };
}

interface ServerOnlyAuthApi {
  createVerificationOTP(input: {
    body: { email: string; type: 'sign-in' };
  }): Promise<string>;
}

/**
 * Mint a sign-in code through Better Auth's server API.
 *
 * Useful when a test needs a session for an existing user without going
 * through the email delivery flow.
 */
export async function createServerSignInCode(
  scope: AuthScope,
  email: string,
): Promise<string> {
  const api = scope.auth.api as unknown as ServerOnlyAuthApi;
  const code = await api.createVerificationOTP({ body: { email, type: 'sign-in' } });
  if (!/^\d{6}$/.test(code)) {
    throw new Error('server did not create a six-digit sign-in code');
  }
  return code;
}

/** Sign an existing user in with a server-minted OTP. */
export async function signInWithServerCode(
  scope: AuthScope,
  email: string,
): Promise<Response> {
  const otp = await createServerSignInCode(scope, email);
  return scope.request(SIGN_IN_PATH, {
    method: 'POST',
    body: JSON.stringify({ email, otp }),
  });
}

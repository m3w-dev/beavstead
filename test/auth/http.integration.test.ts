import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVICE_EMAIL } from '../../src/auth/device';
import { createInvite } from '../../src/auth/invites';
import { hashToken } from '../../src/auth/tokens';
import {
  AUTH_BASE_PATH,
  GET_SESSION_PATH,
  inviteAndSignIn,
  latestSession,
  parseSetCookies,
  readJson,
  SEND_CODE_PATH,
  sessionCookie,
  sessionCredentials,
  sessionTokenFromCookie,
  setHouseholdPin,
  signInWithServerCode,
  startAuthHarness,
} from './test-support';
import type { AuthHarness, AuthScope } from './test-support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

const PIN_SIGN_IN_PATH = `${AUTH_BASE_PATH}/pin/sign-in`;
/** Better Auth strips the base path before matching rate-limit rules. */
const PIN_RATE_LIMIT_PATH = '/pin/sign-in';
const SIGN_OUT_PATH = `${AUTH_BASE_PATH}/sign-out`;
const REVOKE_SESSION_PATH = `${AUTH_BASE_PATH}/revoke-session`;

let harness: AuthHarness | undefined;

function getHarness(): AuthHarness {
  if (harness === undefined) {
    throw new Error('auth harness was not started');
  }
  return harness;
}

async function countSessions(sql: AuthScope['sql']): Promise<number> {
  const rows = await sql<{ count: number }[]>`
    select count(*)::int as count from sessions
  `;
  return rows[0]?.count ?? -1;
}

describe.skipIf(!enabled)('auth HTTP surface (integration)', () => {
  beforeAll(async () => {
    harness = await startAuthHarness();
  }, 60_000);

  afterAll(async () => {
    await harness?.stop();
  }, 30_000);

  it(
    'T-B3-06b sends an OTP when Better Auth must infer the request origin',
    async () => {
      const scope = await getHarness().createScope({ baseURL: null });
      try {
        const email = 'inferred-origin@example.com';
        await createInvite(scope.sql, { email, role: 'member' });
        scope.mailer.reset();

        const response = await scope.request(SEND_CODE_PATH, {
          method: 'POST',
          body: JSON.stringify({ email, type: 'sign-in' }),
        });
        expect(response.status).toBe(200);

        const body = await readJson<{ success?: boolean }>(response);
        expect(body.success).toBe(true);
        expect(scope.mailer.messages).toHaveLength(1);
        expect(scope.mailer.messages[0]?.to).toBe(email);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-12 sets a host-scoped, HTTP-only 7-day personal session cookie',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const session = await inviteAndSignIn(scope, {
          email: 'cookie@example.com',
          role: 'member',
        });
        const cookie = sessionCookie(session.response);

        expect(cookie.name).toContain('session_token');
        expect(cookie.attributes.has('httponly')).toBe(true);
        expect(cookie.attributes.get('path')).toBe('/');
        expect(String(cookie.attributes.get('samesite')).toLowerCase()).toBe('lax');
        expect(cookie.attributes.has('domain')).toBe(false);
        expect(cookie.attributes.has('secure')).toBe(false);
        expect(cookie.attributes.get('max-age')).toBe('604800');
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-12b leaves a personal session untouched by the device after-hook',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const session = await inviteAndSignIn(scope, {
          email: 'personal-refresh@example.com',
          role: 'member',
        });

        const before = await latestSession(scope.sql);
        const beforeExpiry = before.expires_at.getTime();

        const response = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: session.cookie },
        });
        expect(response.status).toBe(200);

        const after = await latestSession(scope.sql);
        expect(after.expires_at.getTime()).toBe(beforeExpiry);

        const reissued = parseSetCookies(response).filter((cookie) =>
          cookie.name.includes('session_token'),
        );
        expect(reissued).toHaveLength(0);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-14 signs in with the household PIN as the reserved device user',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const pin = '246810';
        const storedHash = await setHouseholdPin(scope.sql, pin);

        const households = await scope.sql<{ pin_hash: string | null }[]>`
          select pin_hash from households limit 1
        `;
        expect(households[0]?.pin_hash).toBe(storedHash);
        expect(households[0]?.pin_hash).not.toBe(pin);

        const requestedAt = Date.now();
        const response = await scope.request(PIN_SIGN_IN_PATH, {
          method: 'POST',
          body: JSON.stringify({ pin }),
        });
        expect(response.status).toBe(200);

        const body = await readJson<{ user?: { role?: unknown; kind?: unknown } }>(
          response,
        );
        expect(body.user?.role).toBe('limited');
        expect(body.user?.kind).toBe('device');

        const cookie = sessionCookie(response);
        expect(cookie.attributes.get('max-age')).toBe('900');

        const session = await latestSession(scope.sql);
        expect(session.kind).toBe('device');

        const devices = await scope.sql<{ id: string }[]>`
          select id from users where lower(email) = lower(${DEVICE_EMAIL})
        `;
        expect(devices).toHaveLength(1);
        expect(session.user_id).toBe(devices[0]?.id);

        const ttl = session.expires_at.getTime() - requestedAt;
        expect(ttl).toBeGreaterThanOrEqual(14 * 60 * 1000);
        expect(ttl).toBeLessThanOrEqual(16 * 60 * 1000);

        const rawToken = sessionTokenFromCookie(response);
        expect(session.token_hash).not.toBe(rawToken);
        expect(session.token_hash).toBe(hashToken(rawToken));
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-14b keeps the PIN session TTL through get-session',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const pin = '246810';
        await setHouseholdPin(scope.sql, pin);

        const requestedAt = Date.now();
        const signIn = await scope.request(PIN_SIGN_IN_PATH, {
          method: 'POST',
          body: JSON.stringify({ pin }),
        });
        expect(signIn.status).toBe(200);
        const credentials = sessionCredentials(signIn);

        const stored = await latestSession(scope.sql);
        const storedTtl = stored.expires_at.getTime() - requestedAt;
        expect(storedTtl).toBeGreaterThanOrEqual(14 * 60 * 1000);
        expect(storedTtl).toBeLessThanOrEqual(16 * 60 * 1000);

        const sessionResponse = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: credentials.cookie },
        });
        expect(sessionResponse.status).toBe(200);

        const body = await readJson<{
          session?: { expiresAt?: unknown };
        } | null>(sessionResponse);
        expect(body).not.toBeNull();

        const expiresAt = body?.session?.expiresAt;
        if (typeof expiresAt !== 'string') {
          throw new Error(
            `get-session did not return a string expiresAt: ${String(expiresAt)}`,
          );
        }
        const returnedTtl = new Date(expiresAt).getTime() - requestedAt;
        expect(returnedTtl).toBeGreaterThanOrEqual(14 * 60 * 1000);
        expect(returnedTtl).toBeLessThanOrEqual(16 * 60 * 1000);

        const refreshed = sessionCookie(sessionResponse);
        expect(refreshed.attributes.get('max-age')).toBe('900');
        expect(sessionTokenFromCookie(sessionResponse)).toBe(credentials.token);

        // A browser applies the reissued cookie and keeps using the session.
        const reusedResponse = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: `${refreshed.name}=${refreshed.value}` },
        });
        expect(reusedResponse.status).toBe(200);

        const reusedBody = await readJson<{
          session?: { kind?: unknown; expiresAt?: unknown };
        } | null>(reusedResponse);
        expect(reusedBody).not.toBeNull();
        expect(reusedBody?.session?.kind).toBe('device');

        const reusedExpiresAt = reusedBody?.session?.expiresAt;
        if (typeof reusedExpiresAt !== 'string') {
          throw new Error(
            `reused get-session did not return a string expiresAt: ${String(reusedExpiresAt)}`,
          );
        }
        const reusedTtl = new Date(reusedExpiresAt).getTime() - requestedAt;
        expect(reusedTtl).toBeGreaterThanOrEqual(14 * 60 * 1000);
        expect(reusedTtl).toBeLessThanOrEqual(16 * 60 * 1000);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-15 rejects wrong PINs and rate-limits the sixth attempt',
    async () => {
      const scope = await getHarness().createScope({
        rateLimit: {
          enabled: true,
          customRules: {
            [PIN_RATE_LIMIT_PATH]: { window: 60, max: 5 },
          },
        },
      });
      try {
        await setHouseholdPin(scope.sql, '135790');
        const wrongPin = '000000';

        for (let attempt = 1; attempt <= 5; attempt += 1) {
          const response = await scope.request(PIN_SIGN_IN_PATH, {
            method: 'POST',
            body: JSON.stringify({ pin: wrongPin }),
          });
          expect(response.status, `attempt ${attempt}`).toBe(401);
        }

        await expect(countSessions(scope.sql)).resolves.toBe(0);

        const sixth = await scope.request(PIN_SIGN_IN_PATH, {
          method: 'POST',
          body: JSON.stringify({ pin: wrongPin }),
        });
        expect(sixth.status).toBe(429);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-17 signs out server-side and clears the browser cookie',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const session = await inviteAndSignIn(scope, {
          email: 'sign-out@example.com',
          role: 'member',
        });

        const signOut = await scope.request(SIGN_OUT_PATH, {
          method: 'POST',
          headers: { cookie: session.cookie },
        });
        expect(signOut.status).toBe(200);

        const cleared = sessionCookie(signOut);
        expect(cleared.value).toBe('');
        expect(cleared.attributes.get('max-age')).toBe('0');

        const afterSignOut = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: session.cookie },
        });
        expect(afterSignOut.status).toBe(200);
        await expect(readJson(afterSignOut)).resolves.toBeNull();

        const rows = await scope.sql<{ id: string }[]>`
          select id from sessions where token_hash = ${hashToken(session.token)}
        `;
        expect(rows).toHaveLength(0);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-18 revokes another session without disturbing the current one',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const first = await inviteAndSignIn(scope, {
          email: 'revoke@example.com',
          role: 'member',
        });

        const secondResponse = await signInWithServerCode(scope, first.email);
        expect(secondResponse.status).toBe(200);
        const second = sessionCredentials(secondResponse);
        expect(first.token).not.toBe(second.token);

        const revoke = await scope.request(REVOKE_SESSION_PATH, {
          method: 'POST',
          headers: { cookie: first.cookie },
          body: JSON.stringify({ token: second.token }),
        });
        expect(revoke.status).toBe(200);

        const revoked = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: second.cookie },
        });
        expect(revoked.status).toBe(200);
        await expect(readJson(revoked)).resolves.toBeNull();

        const rows = await scope.sql<{ id: string }[]>`
          select id from sessions where token_hash = ${hashToken(second.token)}
        `;
        expect(rows).toHaveLength(0);

        const current = await scope.request(GET_SESSION_PATH, {
          headers: { cookie: first.cookie },
        });
        expect(current.status).toBe(200);
        const body = await readJson<{ user?: { email?: string } }>(current);
        expect(body?.user?.email).toBe(first.email);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-22 rejects sign-up, password sign-in, and password reset',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const disabled = [
          `${AUTH_BASE_PATH}/sign-up/email`,
          `${AUTH_BASE_PATH}/sign-in/email`,
          `${AUTH_BASE_PATH}/email-otp/request-password-reset`,
        ];

        for (const path of disabled) {
          const response = await scope.request(path, {
            method: 'POST',
            body: JSON.stringify({}),
          });
          expect([404, 405]).toContain(response.status);
        }
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B3-22b rejects list-sessions, revoke-other-sessions, and OTP checks',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const session = await inviteAndSignIn(scope, {
          email: 'disabled-session-endpoints@example.com',
          role: 'member',
        });

        const list = await scope.request(`${AUTH_BASE_PATH}/list-sessions`, {
          headers: { cookie: session.cookie },
        });
        expect.soft(list.status, 'list-sessions').toBe(404);

        const revokeOthers = await scope.request(
          `${AUTH_BASE_PATH}/revoke-other-sessions`,
          {
            method: 'POST',
            headers: { cookie: session.cookie },
            body: JSON.stringify({}),
          },
        );
        expect.soft(revokeOthers.status, 'revoke-other-sessions').toBe(404);

        const check = await scope.request(
          `${AUTH_BASE_PATH}/email-otp/check-verification-otp`,
          {
            method: 'POST',
            body: JSON.stringify({ email: session.email, otp: '000000' }),
          },
        );
        expect.soft(check.status, 'check-verification-otp').toBe(404);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});

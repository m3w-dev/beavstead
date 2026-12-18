import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVICE_EMAIL } from '../../../../../src/features/auth/domain/identity';
import {
  AUTH_BASE_PATH,
  GET_SESSION_PATH,
  latestSession,
  readJson,
  sessionCookie,
  sessionCredentials,
  sessionTokenFromCookie,
  setHouseholdPin,
  startAuthHarness,
} from '../../support';
import type { AuthHarness, AuthScope } from '../../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';

const PIN_SIGN_IN_PATH = `${AUTH_BASE_PATH}/pin/sign-in`;
/** Better Auth strips the base path before matching rate-limit rules. */
const PIN_RATE_LIMIT_PATH = '/pin/sign-in';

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
        expect(session.token_hash).toBe(scope.tokenService.hash(rawToken));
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
});

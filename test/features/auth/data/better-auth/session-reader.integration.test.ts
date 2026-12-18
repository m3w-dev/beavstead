import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withActor } from '../../../../../src/features/auth';
import { createActorResolver } from '../../../../../src/features/auth/application/actor-service';
import { createBetterAuthSessionReader } from '../../../../../src/features/auth/data/better-auth/session-reader';
import {
  AUTH_BASE_PATH,
  inviteAndSignIn,
  latestSession,
  sessionCredentials,
  setHouseholdPin,
  startAuthHarness,
} from '../../support';
import { cookieRequest, createRecordingRequestScope } from '../../support/actors';
import type { AuthHarness } from '../../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';
const PIN_SIGN_IN_PATH = `${AUTH_BASE_PATH}/pin/sign-in`;

let harness: AuthHarness | undefined;

function getHarness(): AuthHarness {
  if (harness === undefined) {
    throw new Error('auth harness was not started');
  }
  return harness;
}

describe.skipIf(!enabled)('Better Auth session reader drift matrix (integration)', () => {
  beforeAll(async () => {
    harness = await startAuthHarness();
  }, 60_000);

  afterAll(async () => {
    await harness?.stop();
  }, 30_000);

  it(
    'T-B4-24 fails closed across stored session and user drift',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const resolver = createActorResolver({
          sessions: createBetterAuthSessionReader(scope.auth),
        });
        const trace = createRecordingRequestScope();
        const handler = vi.fn(async (): Promise<Response> => new Response('unexpected'));
        const guarded = withActor(
          { resolver, requestScope: trace.requestScope },
          handler,
        );
        const expectRefusal = async (cookie: string | null): Promise<void> => {
          await expect(resolver.resolve(cookie)).resolves.toBeNull();
          const response = await guarded(cookieRequest(cookie));
          expect(response.status).toBe(401);
          await expect(response.json()).resolves.toEqual({
            error: 'unauthenticated',
          });
        };

        const person = await inviteAndSignIn(scope, {
          email: 'drift-device-session@example.com',
          role: 'limited',
        });
        const personSession = await latestSession(scope.sql);
        expect(personSession.kind).toBe('personal');
        await scope.sql`
          update sessions set kind = 'device'
          where token_hash = ${scope.tokenService.hash(person.token)}
        `;
        const driftedSession = await scope.sql<{ kind: string }[]>`
          select kind from sessions where id = ${personSession.id}
        `;
        expect(driftedSession[0]?.kind).toBe('device');
        await expectRefusal(person.cookie);

        await setHouseholdPin(scope.sql, '246810');
        const pinSignIn = await scope.request(PIN_SIGN_IN_PATH, {
          method: 'POST',
          body: JSON.stringify({ pin: '246810' }),
        });
        expect(pinSignIn.status).toBe(200);
        const deviceSession = sessionCredentials(pinSignIn);
        const device = await scope.devices.ensureDeviceUser();
        await scope.sql`update users set role = 'admin' where id = ${device.id}`;
        const driftedUser = await scope.sql<{ role: string }[]>`
          select role from users where id = ${device.id}
        `;
        expect(driftedUser[0]?.role).toBe('admin');
        await expectRefusal(deviceSession.cookie);

        const expired = await inviteAndSignIn(scope, {
          email: 'drift-expired@example.com',
          role: 'member',
        });
        await scope.sql`
          update sessions set expires_at = now() - interval '1 minute'
          where token_hash = ${scope.tokenService.hash(expired.token)}
        `;
        await expectRefusal(expired.cookie);

        const deleted = await inviteAndSignIn(scope, {
          email: 'drift-deleted@example.com',
          role: 'member',
        });
        await scope.sql`
          delete from sessions
          where token_hash = ${scope.tokenService.hash(deleted.token)}
        `;
        await expectRefusal(deleted.cookie);

        await expectRefusal('beavstead.session_token=garbage');

        expect(handler).not.toHaveBeenCalled();
      } finally {
        await scope.close();
      }
    },
    60_000,
  );
});

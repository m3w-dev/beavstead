import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withActor } from '../../../../../src/features/auth';
import type { Actor } from '../../../../../src/features/auth';
import type { ActorRequestContext } from '../../../../../src/features/auth/network/server/actor-guard';
import { DEVICE_EMAIL } from '../../../../../src/features/auth/domain/identity';
import {
  AUTH_BASE_PATH,
  inviteAndSignIn,
  latestSession,
  sessionCredentials,
  setHouseholdPin,
  signInWithServerCode,
  startAuthHarness,
} from '../../support';
import { cookieRequest, createRecordingRequestScope } from '../../support/actors';
import type { AuthHarness } from '../../support';

const enabled = process.env.BEAVSTEAD_TEST_PG === '1';
const PIN_SIGN_IN_PATH = `${AUTH_BASE_PATH}/pin/sign-in`;
const SIGN_OUT_PATH = `${AUTH_BASE_PATH}/sign-out`;

let harness: AuthHarness | undefined;

function getHarness(): AuthHarness {
  if (harness === undefined) {
    throw new Error('auth harness was not started');
  }
  return harness;
}

describe.skipIf(!enabled)('actor resolution and request guard (integration)', () => {
  beforeAll(async () => {
    harness = await startAuthHarness();
  }, 60_000);

  afterAll(async () => {
    await harness?.stop();
  }, 30_000);

  it(
    'T-B4-12 resolves a real personal session to a frozen actor and guards a request',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const signed = await inviteAndSignIn(scope, {
          email: 'actor-personal@example.com',
          role: 'admin',
        });
        const session = await latestSession(scope.sql);
        const users = await scope.sql<{ id: string; household_id: string }[]>`
          select id, household_id from users
          where lower(email) = lower(${signed.email})
        `;
        expect(users).toHaveLength(1);

        const actor: Actor | null = await scope.actors.resolve(signed.cookie);
        expect(actor).toEqual({
          subject: users[0]?.id,
          householdId: users[0]?.household_id,
          role: 'admin',
          capabilities: [
            'household:read',
            'personal:read',
            'members:manage',
            'mods:manage',
            'household-layouts:manage',
          ],
          sessionKind: 'personal',
          elevation: null,
        });
        expect(actor).not.toBeNull();
        expect(actor?.subject).toBe(session.user_id);
        expect(actor?.householdId).toBe(session.household_id);
        expect(Object.isFrozen(actor)).toBe(true);
        expect(Object.isFrozen(actor?.capabilities)).toBe(true);

        const trace = createRecordingRequestScope(['trace-personal']);
        let seenContext: ActorRequestContext | undefined;
        const handler = vi.fn(
          async (_request: Request, context: ActorRequestContext) => {
            seenContext = context;
            return new Response(context.actor.subject ?? 'missing-subject');
          },
        );
        const guarded = withActor(
          { resolver: scope.actors, requestScope: trace.requestScope },
          handler,
        );
        const response = await guarded(cookieRequest(signed.cookie));

        expect(response.status).toBe(200);
        await expect(response.text()).resolves.toBe(session.user_id);
        expect(handler).toHaveBeenCalledTimes(1);
        expect(seenContext?.actor).toEqual(actor);
        expect(seenContext?.traceId).toBe('trace-personal');
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B4-13 resolves a real PIN device session to a limited device actor',
    async () => {
      const scope = await getHarness().createScope();
      try {
        await setHouseholdPin(scope.sql, '246810');
        const signIn = await scope.request(PIN_SIGN_IN_PATH, {
          method: 'POST',
          body: JSON.stringify({ pin: '246810' }),
        });
        expect(signIn.status).toBe(200);
        const credentials = sessionCredentials(signIn);

        const session = await latestSession(scope.sql);
        const devices = await scope.sql<{ id: string }[]>`
          select id from users where lower(email) = lower(${DEVICE_EMAIL})
        `;
        expect(devices).toHaveLength(1);
        expect(session.user_id).toBe(devices[0]?.id);

        const actor: Actor | null = await scope.actors.resolve(credentials.cookie);
        expect(actor).toEqual({
          subject: null,
          householdId: session.household_id,
          role: 'limited',
          capabilities: ['household:read'],
          sessionKind: 'device',
          elevation: 'pin',
        });
        expect(actor).not.toBeNull();
        expect(actor?.subject).toBeNull();
        expect(actor?.subject).not.toBe(devices[0]?.id);
        expect(Object.isFrozen(actor)).toBe(true);
        expect(Object.isFrozen(actor?.capabilities)).toBe(true);
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B4-14 yields no actor and returns 401 for missing, malformed, signed-out, and expired sessions',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const trace = createRecordingRequestScope();
        const handler = vi.fn(async (): Promise<Response> => new Response('unexpected'));
        const guarded = withActor(
          { resolver: scope.actors, requestScope: trace.requestScope },
          handler,
        );
        const expectRefusal = async (cookie: string | null): Promise<void> => {
          await expect(scope.actors.resolve(cookie)).resolves.toBeNull();
          const response = await guarded(cookieRequest(cookie));
          expect(response.status).toBe(401);
          await expect(response.json()).resolves.toEqual({
            error: 'unauthenticated',
          });
        };

        await expectRefusal(null);
        await expect(scope.actors.resolve('')).resolves.toBeNull();
        await expectRefusal('not-a-cookie');
        await expectRefusal('beavstead.session_token=unknown-token');

        const signedOut = await inviteAndSignIn(scope, {
          email: 'actor-signed-out@example.com',
          role: 'member',
        });
        const signOut = await scope.request(SIGN_OUT_PATH, {
          method: 'POST',
          headers: { cookie: signedOut.cookie },
        });
        expect(signOut.status).toBe(200);
        await expectRefusal(signedOut.cookie);

        const expired = await inviteAndSignIn(scope, {
          email: 'actor-expired@example.com',
          role: 'member',
        });
        await scope.sql`
          update sessions set expires_at = now() - interval '1 minute'
          where token_hash = ${scope.tokenService.hash(expired.token)}
        `;
        await expectRefusal(expired.cookie);

        expect(handler).not.toHaveBeenCalled();
      } finally {
        await scope.close();
      }
    },
    30_000,
  );

  it(
    'T-B4-23 refuses a personal session created for the device account',
    async () => {
      const scope = await getHarness().createScope();
      try {
        const device = await scope.devices.ensureDeviceUser();
        const signIn = await signInWithServerCode(scope, DEVICE_EMAIL);
        expect(signIn.status).toBe(200);
        const credentials = sessionCredentials(signIn);
        const session = await latestSession(scope.sql);
        expect(session.user_id).toBe(device.id);
        expect(session.kind).toBe('personal');

        await expect(scope.actors.resolve(credentials.cookie)).resolves.toBeNull();

        const trace = createRecordingRequestScope();
        const handler = vi.fn(async (): Promise<Response> => new Response('unexpected'));
        const guarded = withActor(
          { resolver: scope.actors, requestScope: trace.requestScope },
          handler,
        );
        const response = await guarded(cookieRequest(credentials.cookie));
        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toEqual({
          error: 'unauthenticated',
        });
        expect(handler).not.toHaveBeenCalled();
      } finally {
        await scope.close();
      }
    },
    30_000,
  );
});

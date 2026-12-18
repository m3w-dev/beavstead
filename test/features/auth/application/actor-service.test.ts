import { describe, expect, it, vi } from 'vitest';
import { createActorResolver } from '../../../../src/features/auth/application/actor-service';
import type {
  SessionClaims,
  SessionReader,
} from '../../../../src/features/auth/application/ports';

const ALL_CAPABILITIES = [
  'household:read',
  'personal:read',
  'members:manage',
  'mods:manage',
  'household-layouts:manage',
] as const;

function claims(overrides: Partial<SessionClaims> = {}): SessionClaims {
  return {
    sessionId: 'session-1',
    householdId: 'household-1',
    sessionKind: 'personal',
    userId: 'user-1',
    userHouseholdId: 'household-1',
    role: 'admin',
    userKind: 'person',
    ...overrides,
  };
}

describe('T-B4-04 actor resolver null handling', () => {
  it('returns null when the session reader returns null', async () => {
    const read = vi.fn(
      async (_cookieHeader: string | null): Promise<SessionClaims | null> => null,
    );
    const sessions: SessionReader = { read };
    const resolver = createActorResolver({ sessions });

    await expect(resolver.resolve('beavstead.session_token=missing')).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('beavstead.session_token=missing');
  });
});

describe('T-B4-05 actor resolver mapping', () => {
  it('maps personal session claims to a personal actor', async () => {
    const read = vi.fn(
      async (_cookieHeader: string | null): Promise<SessionClaims | null> =>
        claims({ role: 'admin' }),
    );
    const resolver = createActorResolver({ sessions: { read } });

    await expect(resolver.resolve('cookie=personal')).resolves.toEqual({
      subject: 'user-1',
      householdId: 'household-1',
      role: 'admin',
      capabilities: [...ALL_CAPABILITIES],
      sessionKind: 'personal',
      elevation: null,
    });
  });

  it('maps device session claims to a device actor', async () => {
    const read = vi.fn(
      async (_cookieHeader: string | null): Promise<SessionClaims | null> =>
        claims({
          sessionKind: 'device',
          userKind: 'device',
          role: 'limited',
          userId: 'device-user-1',
        }),
    );
    const resolver = createActorResolver({ sessions: { read } });

    await expect(resolver.resolve('cookie=device')).resolves.toEqual({
      subject: null,
      householdId: 'household-1',
      role: 'limited',
      capabilities: ['household:read'],
      sessionKind: 'device',
      elevation: 'pin',
    });
  });

  it('returns null when the session reader returns inconsistent claims', async () => {
    const read = vi.fn(
      async (_cookieHeader: string | null): Promise<SessionClaims | null> =>
        claims({ householdId: 'household-1', userHouseholdId: 'household-2' }),
    );
    const resolver = createActorResolver({ sessions: { read } });

    await expect(resolver.resolve('cookie=drift')).resolves.toBeNull();
  });
});

describe('T-B4-06 actor resolver session reader calls', () => {
  it('passes each cookie header through once without extra reader calls', async () => {
    const read = vi.fn(
      async (_cookieHeader: string | null): Promise<SessionClaims | null> =>
        claims({ role: 'member' }),
    );
    const resolver = createActorResolver({ sessions: { read } });

    await resolver.resolve('beavstead.session_token=abc; theme=dark');
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenLastCalledWith('beavstead.session_token=abc; theme=dark');

    await resolver.resolve(null);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(null);

    await resolver.resolve('');
    expect(read).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenLastCalledWith('');
  });
});

import { describe, expect, it } from 'vitest';
import { createActorFromSession } from '../../../../src/features/auth/domain/actor';
import type {
  Actor,
  Capability,
  SessionClaims,
} from '../../../../src/features/auth/domain/actor';

const ALL_CAPABILITIES: readonly Capability[] = [
  'household:read',
  'personal:read',
  'members:manage',
  'mods:manage',
  'household-layouts:manage',
];

function claims(overrides: Partial<SessionClaims> = {}): SessionClaims {
  return {
    sessionId: 'session-1',
    householdId: 'household-1',
    sessionKind: 'personal',
    userId: 'user-1',
    userHouseholdId: 'household-1',
    role: 'member',
    userKind: 'person',
    ...overrides,
  };
}

function requireActor(value: Actor | null): Actor {
  if (value === null) {
    throw new Error('expected an actor');
  }
  return value;
}

describe('T-B4-01 actor snapshots', () => {
  it('maps an admin personal session to an exact actor', () => {
    const actor = createActorFromSession(claims({ role: 'admin' }));

    expect(actor).toEqual({
      subject: 'user-1',
      householdId: 'household-1',
      role: 'admin',
      capabilities: [...ALL_CAPABILITIES],
      sessionKind: 'personal',
      elevation: null,
    });
  });

  it('maps a member personal session to an exact actor', () => {
    const actor = createActorFromSession(claims({ role: 'member' }));

    expect(actor).toEqual({
      subject: 'user-1',
      householdId: 'household-1',
      role: 'member',
      capabilities: ['household:read', 'personal:read'],
      sessionKind: 'personal',
      elevation: null,
    });
  });

  it('maps a limited personal session to an exact actor', () => {
    const actor = createActorFromSession(claims({ role: 'limited' }));

    expect(actor).toEqual({
      subject: 'user-1',
      householdId: 'household-1',
      role: 'limited',
      capabilities: ['household:read'],
      sessionKind: 'personal',
      elevation: null,
    });
  });

  it('maps a device session with a null subject even when claims carry a user id', () => {
    const actor = createActorFromSession(
      claims({
        sessionKind: 'device',
        userKind: 'device',
        role: 'limited',
        userId: 'device-user-1',
      }),
    );

    expect(actor).toEqual({
      subject: null,
      householdId: 'household-1',
      role: 'limited',
      capabilities: ['household:read'],
      sessionKind: 'device',
      elevation: 'pin',
    });
  });
});

describe('T-B4-02 capability matrix and elevation', () => {
  it.each([
    ['admin', [...ALL_CAPABILITIES]],
    ['member', ['household:read', 'personal:read']],
    ['limited', ['household:read']],
  ] as const)(
    'grants a personal %s session %j in canonical order',
    (role, capabilities) => {
      const actor = requireActor(createActorFromSession(claims({ role })));

      expect(actor.capabilities).toEqual(capabilities);
      expect(actor.elevation).toBeNull();
    },
  );

  it('grants only household:read to a device session with pin elevation', () => {
    const actor = requireActor(
      createActorFromSession(
        claims({
          sessionKind: 'device',
          userKind: 'device',
          role: 'limited',
        }),
      ),
    );

    expect(actor.capabilities).toEqual(['household:read']);
    expect(actor.elevation).toBe('pin');
    expect(actor.sessionKind).toBe('device');
  });

  it('keeps capability order stable across repeated resolutions', () => {
    const first = requireActor(createActorFromSession(claims({ role: 'admin' })));
    const second = requireActor(createActorFromSession(claims({ role: 'admin' })));

    expect(first.capabilities).toEqual(ALL_CAPABILITIES);
    expect(second.capabilities).toEqual(ALL_CAPABILITIES);
  });
});

describe('T-B4-03 frozen actors and mutation safety', () => {
  it('returns frozen actors with copied frozen capability arrays', () => {
    const first = requireActor(createActorFromSession(claims({ role: 'admin' })));
    const second = requireActor(createActorFromSession(claims({ role: 'admin' })));

    expect(first).not.toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.capabilities)).toBe(true);
    expect(first.capabilities).not.toBe(second.capabilities);
  });

  it('rejects mutation attempts without changing the actor', () => {
    const actor = requireActor(createActorFromSession(claims({ role: 'admin' })));
    const capabilitiesBefore = [...actor.capabilities];

    expect(() => {
      (actor as { role: string }).role = 'member';
    }).toThrow(TypeError);
    expect(() => {
      (actor.capabilities as Capability[]).push('mods:manage');
    }).toThrow(TypeError);
    expect(() => {
      (actor.capabilities as Capability[])[0] = 'mods:manage';
    }).toThrow(TypeError);

    expect(actor.role).toBe('admin');
    expect(actor.capabilities).toEqual(capabilitiesBefore);
  });
});

describe('T-B4-03b invalid or missing claims fail closed', () => {
  const cases: [string, SessionClaims | null][] = [
    ['null claims', null],
    ['an empty household id', claims({ householdId: '', userHouseholdId: '' })],
    ['an empty session id', claims({ sessionId: '' })],
    [
      'a session/user household mismatch',
      claims({ householdId: 'household-1', userHouseholdId: 'household-2' }),
    ],
    ['an unknown session kind', claims({ sessionKind: 'household' })],
    ['an empty session kind', claims({ sessionKind: '' })],
    ['an unknown user kind', claims({ userKind: 'admin' })],
    ['an empty user kind', claims({ userKind: '' })],
    ['an unknown role', claims({ role: 'owner' })],
    ['an empty role', claims({ role: '' })],
    [
      'a personal session bound to a device user',
      claims({ sessionKind: 'personal', userKind: 'device', role: 'limited' }),
    ],
    [
      'a device session bound to a person user',
      claims({ sessionKind: 'device', userKind: 'person', role: 'limited' }),
    ],
    [
      'a device session with an admin role',
      claims({ sessionKind: 'device', userKind: 'device', role: 'admin' }),
    ],
    [
      'a device session with a member role',
      claims({ sessionKind: 'device', userKind: 'device', role: 'member' }),
    ],
    ['a personal session without a user id', claims({ userId: '' })],
    [
      'a device session without a user id',
      claims({ sessionKind: 'device', userKind: 'device', role: 'limited', userId: '' }),
    ],
  ];

  it.each(cases)('rejects %s', (_label, input) => {
    expect(createActorFromSession(input)).toBeNull();
  });
});

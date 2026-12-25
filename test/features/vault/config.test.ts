import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { VaultKeyConfigError, readVaultKeyConfig } from '../../../src/features/vault/config';

function base64Key(): string {
  return randomBytes(32).toString('base64');
}

function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: 'test', ...overrides };
}

function configError(fn: () => unknown): VaultKeyConfigError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(VaultKeyConfigError);
  return caught as VaultKeyConfigError;
}

describe('readVaultKeyConfig valid configuration', () => {
  it('decodes base64 keys into 32-byte Buffers keyed by numeric version', () => {
    const key1 = randomBytes(32);
    const key2 = randomBytes(32);
    const config = readVaultKeyConfig(
      env({
        VAULT_KEYS: JSON.stringify({
          '1': key1.toString('base64'),
          '2': key2.toString('base64'),
        }),
        VAULT_ACTIVE_KEY_VERSION: '1',
      }),
    );

    expect(config.activeVersion).toBe(1);
    expect(Array.from<number>(config.keys.keys()).sort((a, b) => a - b)).toEqual([1, 2]);
    const decoded1 = config.keys.get(1);
    expect(decoded1).toBeInstanceOf(Buffer);
    expect(decoded1?.equals(key1)).toBe(true);
    expect(config.keys.get(2)?.equals(key2)).toBe(true);
  });

  it('defaults activeVersion to the numeric maximum, not lexicographic max, when unset', () => {
    const keys = {
      '2': base64Key(),
      '10': base64Key(),
      '1': base64Key(),
    };

    expect(readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify(keys) })).activeVersion).toBe(10);
  });

  it('treats an empty VAULT_ACTIVE_KEY_VERSION as unset', () => {
    const keys = { '2': base64Key(), '10': base64Key() };

    expect(
      readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify(keys), VAULT_ACTIVE_KEY_VERSION: '' }))
        .activeVersion,
    ).toBe(10);
  });

  it('honors an explicit configured active version', () => {
    const keys = { '1': base64Key(), '2': base64Key() };

    expect(
      readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify(keys), VAULT_ACTIVE_KEY_VERSION: '1' }))
        .activeVersion,
    ).toBe(1);
  });
});

describe('readVaultKeyConfig VAULT_KEYS validation', () => {
  it('requires VAULT_KEYS when absent', () => {
    const error = configError(() => readVaultKeyConfig(env()));

    expect(error.name).toBe('VaultKeyConfigError');
    expect(error.variable).toBe('VAULT_KEYS');
    expect(error.message).toContain('VAULT_KEYS');
  });

  it.each([
    ['an empty string', ''],
    ['malformed JSON', '{'],
    ['a JSON array', '[]'],
    ['a JSON string', '"key"'],
    ['a JSON number', '42'],
    ['JSON null', 'null'],
    ['an empty object', '{}'],
  ])('rejects %s as VAULT_KEYS', (_label, raw) => {
    const error = configError(() => readVaultKeyConfig(env({ VAULT_KEYS: raw })));

    expect(error.variable).toBe('VAULT_KEYS');
    expect(error.message).toContain('VAULT_KEYS');
  });

  it.each(['007', '0', '+1', '-1', '1.0', '1e1', 'abc', '2.5', ' 1', '1 '])(
    'rejects non-canonical version key %j',
    (version) => {
      const error = configError(() =>
        readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify({ [version]: base64Key() }) })),
      );

      expect(error.variable).toBe('VAULT_KEYS');
    },
  );

  it.each([
    ['31 bytes', randomBytes(31).toString('base64')],
    ['33 bytes', randomBytes(33).toString('base64')],
    ['invalid characters', 'not-base64!!!'],
  ])('rejects a key value of %s', (_label, value) => {
    const error = configError(() =>
      readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify({ '1': value }) })),
    );

    expect(error.variable).toBe('VAULT_KEYS');
  });

  it('rejects non-string key values', () => {
    const error = configError(() =>
      readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify({ '1': 123 }) })),
    );

    expect(error.variable).toBe('VAULT_KEYS');
  });

  it('rejects a base64url alphabet value as non-standard base64', () => {
    const standard = Buffer.alloc(32, 0xff).toString('base64');
    expect(standard).toContain('/');
    const value = standard.replaceAll('/', '_');
    const error = configError(() =>
      readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify({ '1': value }) })),
    );

    expect(error.variable).toBe('VAULT_KEYS');
  });

  it('does not echo rejected key material in the error message', () => {
    const rejected = randomBytes(31).toString('base64');
    const error = configError(() =>
      readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify({ '1': rejected }) })),
    );

    expect(error.message).not.toContain(rejected);
  });

  it('does not echo valid sibling key material when another entry is invalid', () => {
    const valid = base64Key();
    const error = configError(() =>
      readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify({ '1': valid, bad: valid }) })),
    );

    expect(error.message).not.toContain(valid);
  });
});

describe('readVaultKeyConfig VAULT_ACTIVE_KEY_VERSION validation', () => {
  it('rejects an active version that is not configured', () => {
    const keys = { '1': base64Key(), '2': base64Key() };
    const error = configError(() =>
      readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify(keys), VAULT_ACTIVE_KEY_VERSION: '3' })),
    );

    expect(error.name).toBe('VaultKeyConfigError');
    expect(error.variable).toBe('VAULT_ACTIVE_KEY_VERSION');
    expect(error.message).toContain('VAULT_ACTIVE_KEY_VERSION');
  });

  it.each(['0', '007', '01', '+1', '-1', '1.0', '1e1', '2.5', 'abc', ' 1', '1 '])(
    'rejects non-canonical active version %j',
    (raw) => {
      const keys = { '1': base64Key(), '10': base64Key() };
      const error = configError(() =>
        readVaultKeyConfig(env({ VAULT_KEYS: JSON.stringify(keys), VAULT_ACTIVE_KEY_VERSION: raw })),
      );

      expect(error.variable).toBe('VAULT_ACTIVE_KEY_VERSION');
      expect(error.message).toContain('VAULT_ACTIVE_KEY_VERSION');
    },
  );

  it('does not echo key material in active version errors', () => {
    const secret = base64Key();
    const error = configError(() =>
      readVaultKeyConfig(
        env({
          VAULT_KEYS: JSON.stringify({ '1': secret }),
          VAULT_ACTIVE_KEY_VERSION: '2',
        }),
      ),
    );

    expect(error.message).not.toContain(secret);
  });
});

import { describe, expect, it } from 'vitest';
import { MissingDatabaseConfigError, resolveDatabaseUrl } from '../../../src/platform/db/connection';

/**
 * Next's ambient types additionally require `NODE_ENV`, so every provided
 * environment starts from a test environment and layers overrides on top.
 */
function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: 'test', ...overrides };
}

describe('resolveDatabaseUrl', () => {
  it('returns DATABASE_URL exactly as provided', () => {
    const url = 'postgres://user:pass@db.example.com:6543/app?sslmode=require';

    expect(resolveDatabaseUrl(env({ DATABASE_URL: url }))).toBe(url);
  });

  it('prefers DATABASE_URL when every POSTGRES_* variable is absent', () => {
    const url = 'postgres://user:pass@db.example.com:6543/app';

    expect(resolveDatabaseUrl(env({ DATABASE_URL: url }))).toBe(url);
  });

  it('builds a URL from POSTGRES_* using the default host and port', () => {
    expect(
      resolveDatabaseUrl(
        env({ POSTGRES_USER: 'alice', POSTGRES_PASSWORD: 'secret', POSTGRES_DB: 'beavstead' }),
      ),
    ).toBe('postgres://alice:secret@127.0.0.1:5432/beavstead');
  });

  it('honors non-empty POSTGRES_HOST and POSTGRES_PORT', () => {
    expect(
      resolveDatabaseUrl(
        env({
          POSTGRES_USER: 'alice',
          POSTGRES_PASSWORD: 'secret',
          POSTGRES_DB: 'beavstead',
          POSTGRES_HOST: 'db.internal',
          POSTGRES_PORT: '6543',
        }),
      ),
    ).toBe('postgres://alice:secret@db.internal:6543/beavstead');
  });

  it('percent-encodes user, password, and database', () => {
    expect(
      resolveDatabaseUrl(
        env({
          POSTGRES_USER: 'a@b',
          POSTGRES_PASSWORD: 'p@ss:word/with?chars',
          POSTGRES_DB: 'db name',
        }),
      ),
    ).toBe('postgres://a%40b:p%40ss%3Aword%2Fwith%3Fchars@127.0.0.1:5432/db%20name');
  });

  it('reports every missing required variable, treating empty strings as absent', () => {
    let caught: unknown;
    try {
      resolveDatabaseUrl(env({ POSTGRES_USER: 'alice', POSTGRES_PASSWORD: '' }));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(MissingDatabaseConfigError);
    const error = caught as MissingDatabaseConfigError;
    expect(error.missing).toEqual(['POSTGRES_PASSWORD', 'POSTGRES_DB']);
    expect(error.message).toContain('POSTGRES_PASSWORD');
    expect(error.message).toContain('POSTGRES_DB');
  });

  it('falls back to POSTGRES_* when DATABASE_URL is empty', () => {
    expect(
      resolveDatabaseUrl(
        env({
          DATABASE_URL: '',
          POSTGRES_USER: 'alice',
          POSTGRES_PASSWORD: 'secret',
          POSTGRES_DB: 'beavstead',
        }),
      ),
    ).toBe('postgres://alice:secret@127.0.0.1:5432/beavstead');
  });
});

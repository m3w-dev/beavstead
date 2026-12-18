import { describe, expect, it } from 'vitest';
import { InvalidProfileError, parseProfile, readConfig } from '../../../src/platform/config/profile';

/**
 * `readConfig` only inspects `PROFILE`; Next's ambient types additionally
 * require `NODE_ENV`, so provided environments must include it.
 */
function processEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { NODE_ENV: 'test', ...overrides };
}

describe('parseProfile', () => {
  it('defaults to selfhosted when the raw value is undefined', () => {
    expect(parseProfile(undefined)).toBe('selfhosted');
  });

  it('returns each supported profile unchanged', () => {
    expect(parseProfile('selfhosted')).toBe('selfhosted');
    expect(parseProfile('hosted')).toBe('hosted');
  });

  it('throws InvalidProfileError carrying the raw value', () => {
    let caught: unknown;
    try {
      parseProfile('banana');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InvalidProfileError);
    const error = caught as InvalidProfileError;
    expect(error.value).toBe('banana');
    expect(error.message).toContain('banana');
  });

  it('rejects the empty string', () => {
    expect(() => parseProfile('')).toThrow(InvalidProfileError);
  });

  it('does not trim surrounding whitespace', () => {
    expect(() => parseProfile(' hosted')).toThrow(InvalidProfileError);
    expect(() => parseProfile('hosted ')).toThrow(InvalidProfileError);
  });

  it('is case-sensitive', () => {
    expect(() => parseProfile('Hosted')).toThrow(InvalidProfileError);
  });
});

describe('readConfig', () => {
  it('reads the profile from the environment', () => {
    expect(readConfig(processEnv({ PROFILE: 'hosted' }))).toEqual({ profile: 'hosted' });
  });

  it('defaults to selfhosted for an environment without PROFILE', () => {
    expect(readConfig(processEnv())).toEqual({ profile: 'selfhosted' });
  });

  it('delegates validation to parseProfile', () => {
    expect(() => readConfig(processEnv({ PROFILE: 'nope' }))).toThrow(InvalidProfileError);
  });
});

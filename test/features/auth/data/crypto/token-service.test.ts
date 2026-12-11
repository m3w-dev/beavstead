import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  generateToken,
  hashToken,
} from '../../../../../src/features/auth/data/crypto/token-service';

describe('hashToken', () => {
  it('is deterministic', () => {
    expect(hashToken('session-token')).toBe(hashToken('session-token'));
  });

  it('returns the SHA-256 hex digest of the input', () => {
    const input = 'raw-session-token';
    const expected = createHash('sha256').update(input).digest('hex');

    expect(hashToken(input)).toBe(expected);
  });

  it('produces different hashes for different inputs', () => {
    expect(hashToken('token-a')).not.toBe(hashToken('token-b'));
  });
});

describe('generateToken', () => {
  it('is URL-safe', () => {
    expect(generateToken()).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('does not repeat across many generations', () => {
    const tokens = new Set(Array.from({ length: 100 }, () => generateToken()));

    expect(tokens.size).toBe(100);
  });

  it('returns a plausible default length for 32 bytes', () => {
    // 32 random bytes encode to at least 43 URL-safe characters.
    expect(generateToken().length).toBeGreaterThanOrEqual(43);
  });

  it('honors an explicit byte length proportionally', () => {
    const small = generateToken(16);
    const medium = generateToken(32);
    const large = generateToken(64);

    expect(small.length).toBeLessThan(medium.length);
    expect(medium.length).toBeLessThan(large.length);
    expect(large.length).toBeGreaterThanOrEqual(small.length * 2);
  });
});

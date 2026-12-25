import { describe, expect, it } from 'vitest';
import {
  CORE_EMAIL_ORIGIN,
  createCoreAllowlistPolicy,
} from '../../../../src/features/egress/data/core-allowlist';

describe('T-021 core allowlist policy', () => {
  it('uses the static Resend API origin', () => {
    expect(CORE_EMAIL_ORIGIN).toBe('https://api.resend.com');
  });

  it('allows the Resend origin for the email core principal', async () => {
    const policy = createCoreAllowlistPolicy();

    await expect(
      policy.allowedOrigins({ kind: 'core', name: 'email' }),
    ).resolves.toEqual([CORE_EMAIL_ORIGIN]);
  });

  it('returns no origins for unknown core names and mod principals', async () => {
    const policy = createCoreAllowlistPolicy();

    await expect(
      policy.allowedOrigins({ kind: 'core', name: 'other' }),
    ).resolves.toEqual([]);
    await expect(
      policy.allowedOrigins({
        kind: 'mod',
        householdId: 'household-1',
        modId: 'mod-1',
      }),
    ).resolves.toEqual([]);
  });
});

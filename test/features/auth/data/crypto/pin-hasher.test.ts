import { describe, expect, it } from 'vitest';
import {
  hashPin,
  verifyPin,
} from '../../../../../src/features/auth/data/crypto/pin-hasher';
import { PIN_LENGTH, isValidPin } from '../../../../../src/features/auth/domain/pin';

const VALID_PIN = '123456';
const OTHER_PIN = '654321';

describe('PIN_LENGTH', () => {
  it('is six', () => {
    expect(PIN_LENGTH).toBe(6);
  });
});

describe('isValidPin', () => {
  it.each(['000000', '123456', '654321', '999999'])('accepts %j', (pin) => {
    expect(isValidPin(pin)).toBe(true);
  });

  it.each([
    '12345',
    '1234567',
    '12345a',
    'abcdef',
    ' 123456',
    '123456 ',
    '123 456',
    '',
    '１２３４５６',
  ])('rejects %j', (pin) => {
    expect(isValidPin(pin)).toBe(false);
  });
});

describe('hashPin', () => {
  it('does not return the PIN and uses the scrypt format', async () => {
    const hash = await hashPin(VALID_PIN);

    expect(hash).not.toBe(VALID_PIN);
    expect(hash.startsWith('scrypt$')).toBe(true);
  });

  it('uses a random salt so the same PIN hashes differently', async () => {
    const first = await hashPin(VALID_PIN);
    const second = await hashPin(VALID_PIN);

    expect(first).not.toBe(second);
  });

  it('rejects an invalid PIN', async () => {
    await expect(hashPin('12345')).rejects.toThrow();
    await expect(hashPin('abcdef')).rejects.toThrow();
  });
});

describe('verifyPin', () => {
  it('accepts the matching PIN', async () => {
    const hash = await hashPin(VALID_PIN);

    await expect(verifyPin(VALID_PIN, hash)).resolves.toBe(true);
  });

  it('rejects a different PIN', async () => {
    const hash = await hashPin(VALID_PIN);

    await expect(verifyPin(OTHER_PIN, hash)).resolves.toBe(false);
  });

  it('rejects an invalid supplied PIN without throwing', async () => {
    const hash = await hashPin(VALID_PIN);

    await expect(verifyPin('12345', hash)).resolves.toBe(false);
  });

  it.each(['', 'not-a-hash', 'scrypt$', 'scrypt$not-enough-parts'])(
    'returns false for the malformed stored value %j without throwing',
    async (stored) => {
      await expect(verifyPin(VALID_PIN, stored)).resolves.toBe(false);
    },
  );
});

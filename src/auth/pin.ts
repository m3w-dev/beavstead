import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/** Number of digits in a valid PIN. */
export const PIN_LENGTH = 6;

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const SALT_BYTES = 16;
const HASH_PREFIX = 'scrypt';
const PIN_PATTERN = new RegExp(`^[0-9]{${PIN_LENGTH}}$`);

/** Thrown when a PIN does not match the expected {@link PIN_LENGTH} ASCII digits. */
export class InvalidPinError extends Error {
  /** The rejected PIN value. */
  readonly value: string;

  constructor(value: string) {
    super(`Invalid PIN: expected exactly ${PIN_LENGTH} ASCII digits`);
    this.name = 'InvalidPinError';
    this.value = value;
  }
}

/** Whether `pin` is exactly six ASCII digits. */
export function isValidPin(pin: string): boolean {
  return PIN_PATTERN.test(pin);
}

interface ParsedPinHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

function deriveKey(
  pin: string,
  salt: Buffer,
  keyLength: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pin, salt, keyLength, options, (error, derivedKey) => {
      if (error !== null) {
        reject(error);
        return;
      }
      resolve(derivedKey);
    });
  });
}

function parseStoredHash(stored: string): ParsedPinHash | null {
  const parts = stored.split('$');
  if (parts.length !== 6) {
    return null;
  }

  const [prefix, nRaw, rRaw, pRaw, saltRaw, hashRaw] = parts;
  if (
    prefix !== HASH_PREFIX ||
    nRaw === undefined ||
    rRaw === undefined ||
    pRaw === undefined ||
    saltRaw === undefined ||
    hashRaw === undefined ||
    saltRaw.length === 0 ||
    hashRaw.length === 0
  ) {
    return null;
  }

  const N = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  if (
    !Number.isSafeInteger(N) ||
    !Number.isSafeInteger(r) ||
    !Number.isSafeInteger(p) ||
    N <= 0 ||
    r <= 0 ||
    p <= 0
  ) {
    return null;
  }

  const salt = Buffer.from(saltRaw, 'base64url');
  const hash = Buffer.from(hashRaw, 'base64url');
  if (salt.length === 0 || hash.length === 0) {
    return null;
  }

  return { N, r, p, salt, hash };
}

/**
 * Hash a PIN with scrypt and a random 16-byte salt.
 *
 * Stored format: `scrypt$<N>$<r>$<p>$<saltBase64url>$<hashBase64url>`.
 *
 * @throws {InvalidPinError} When `pin` is not exactly six ASCII digits.
 */
export async function hashPin(pin: string): Promise<string> {
  if (!isValidPin(pin)) {
    throw new InvalidPinError(pin);
  }

  const salt = randomBytes(SALT_BYTES);
  const hash = await deriveKey(pin, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });

  return [
    HASH_PREFIX,
    String(SCRYPT_N),
    String(SCRYPT_R),
    String(SCRYPT_P),
    salt.toString('base64url'),
    hash.toString('base64url'),
  ].join('$');
}

/**
 * Verify a PIN against a stored scrypt hash.
 *
 * Returns `false` for a wrong PIN, an invalid supplied PIN, or a malformed
 * stored value; it never throws for those cases.
 */
export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  if (!isValidPin(pin)) {
    return false;
  }

  try {
    const parsed = parseStoredHash(stored);
    if (parsed === null) {
      return false;
    }

    const derived = await deriveKey(pin, parsed.salt, parsed.hash.length, {
      N: parsed.N,
      r: parsed.r,
      p: parsed.p,
      maxmem: SCRYPT_MAXMEM,
    });

    if (derived.length !== parsed.hash.length) {
      return false;
    }

    return timingSafeEqual(derived, parsed.hash);
  } catch {
    return false;
  }
}

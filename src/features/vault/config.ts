import 'server-only';

const CANONICAL_VERSION_PATTERN = /^[1-9][0-9]*$/;
const STANDARD_BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const KEY_BYTE_LENGTH = 32;

/** Resolved vault key configuration derived from the environment. */
export interface VaultKeyConfig {
  readonly activeVersion: number;
  readonly keys: ReadonlyMap<number, Buffer>;
}

/** Thrown when a vault key environment variable is missing or invalid. */
export class VaultKeyConfigError extends Error {
  /** The environment variable that failed validation. */
  readonly variable: string;

  constructor(variable: string, detail?: string) {
    super(
      detail === undefined
        ? `Invalid or missing ${variable}`
        : detail.includes(variable)
          ? detail
          : `${detail} (${variable})`,
    );
    this.name = 'VaultKeyConfigError';
    this.variable = variable;
  }
}

function parseVersion(raw: string): number | null {
  if (!CANONICAL_VERSION_PATTERN.test(raw)) {
    return null;
  }
  const version = Number(raw);
  return Number.isSafeInteger(version) ? version : null;
}

function decodeKey(raw: string): Buffer | null {
  if (!STANDARD_BASE64_PATTERN.test(raw)) {
    return null;
  }
  const decoded = Buffer.from(raw, 'base64');
  if (decoded.length !== KEY_BYTE_LENGTH) {
    return null;
  }
  if (decoded.toString('base64') !== raw) {
    return null;
  }
  return decoded;
}

function readKeys(env: NodeJS.ProcessEnv): ReadonlyMap<number, Buffer> {
  const raw = env.VAULT_KEYS;
  if (raw === undefined || raw === '') {
    throw new VaultKeyConfigError('VAULT_KEYS', 'Missing required VAULT_KEYS');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new VaultKeyConfigError(
      'VAULT_KEYS',
      'VAULT_KEYS must be a JSON object mapping versions to base64 keys',
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new VaultKeyConfigError(
      'VAULT_KEYS',
      'VAULT_KEYS must be a JSON object mapping versions to base64 keys',
    );
  }

  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) {
    throw new VaultKeyConfigError('VAULT_KEYS', 'VAULT_KEYS must contain at least one key');
  }

  const keys = new Map<number, Buffer>();
  for (const [rawVersion, rawKey] of entries) {
    const version = parseVersion(rawVersion);
    if (version === null) {
      throw new VaultKeyConfigError(
        'VAULT_KEYS',
        'VAULT_KEYS contains a non-canonical key version',
      );
    }
    if (typeof rawKey !== 'string') {
      throw new VaultKeyConfigError('VAULT_KEYS', 'VAULT_KEYS key values must be strings');
    }
    const key = decodeKey(rawKey);
    if (key === null) {
      throw new VaultKeyConfigError(
        'VAULT_KEYS',
        'VAULT_KEYS key values must be standard base64 encoding exactly 32 bytes',
      );
    }
    keys.set(version, key);
  }

  return keys;
}

function readActiveVersion(env: NodeJS.ProcessEnv, keys: ReadonlyMap<number, Buffer>): number {
  const raw = env.VAULT_ACTIVE_KEY_VERSION;
  if (raw === undefined || raw === '') {
    return Math.max(...keys.keys());
  }

  const activeVersion = parseVersion(raw);
  if (activeVersion === null) {
    throw new VaultKeyConfigError(
      'VAULT_ACTIVE_KEY_VERSION',
      'VAULT_ACTIVE_KEY_VERSION must be a canonical positive integer version',
    );
  }
  if (!keys.has(activeVersion)) {
    throw new VaultKeyConfigError(
      'VAULT_ACTIVE_KEY_VERSION',
      'VAULT_ACTIVE_KEY_VERSION must reference a configured VAULT_KEYS version',
    );
  }
  return activeVersion;
}

/**
 * Read and validate vault key configuration from an environment object.
 *
 * @throws {VaultKeyConfigError} When `VAULT_KEYS` or `VAULT_ACTIVE_KEY_VERSION` is
 * missing or invalid. Error messages never include key material.
 */
export function readVaultKeyConfig(env: NodeJS.ProcessEnv): VaultKeyConfig {
  const keys = readKeys(env);
  const activeVersion = readActiveVersion(env, keys);
  return { activeVersion, keys };
}

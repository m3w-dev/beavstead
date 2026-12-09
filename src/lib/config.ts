/**
 * Deployment profile for Beavstead.
 *
 * - `'selfhosted'`: the default when no profile is configured.
 * - `'hosted'`: an explicitly selected hosted deployment.
 */
export type Profile = 'selfhosted' | 'hosted';

/** Resolved runtime configuration derived from the environment. */
export interface ProfileConfig {
  readonly profile: Profile;
}

/**
 * Thrown when the `PROFILE` environment variable cannot be resolved to a
 * supported {@link Profile}.
 *
 * The original, unmodified raw value is preserved on {@link InvalidProfileError.value}
 * and appears verbatim in {@link InvalidProfileError.message}.
 */
export class InvalidProfileError extends Error {
  /** The raw `PROFILE` value that failed validation, exactly as supplied. */
  readonly value: string;

  constructor(value: string) {
    super(
      `Unsupported PROFILE value ${JSON.stringify(value)}; expected 'selfhosted' or 'hosted'`,
    );
    this.name = 'InvalidProfileError';
    this.value = value;
  }
}

/**
 * Resolve the deployment profile from a raw `PROFILE` value.
 *
 * Contract:
 * - `undefined` resolves to `'selfhosted'`.
 * - The exact strings `'selfhosted'` and `'hosted'` are returned unchanged.
 * - Anything else — including the empty string and values with surrounding
 *   whitespace — throws {@link InvalidProfileError} whose message contains the
 *   raw value verbatim. No trimming or normalization is performed.
 *
 * @param raw - The raw `env.PROFILE` value, if any.
 */
export function parseProfile(raw: string | undefined): Profile {
  if (raw === undefined) {
    return 'selfhosted';
  }
  if (raw === 'selfhosted' || raw === 'hosted') {
    return raw;
  }
  throw new InvalidProfileError(raw);
}

/**
 * Read the application configuration from an environment object.
 *
 * Delegates to {@link parseProfile} with `env.PROFILE`, so it inherits exactly
 * the same validation semantics.
 *
 * @param env - A `process.env`-compatible environment object.
 */
export function readConfig(env: NodeJS.ProcessEnv): ProfileConfig {
  return { profile: parseProfile(env.PROFILE) };
}

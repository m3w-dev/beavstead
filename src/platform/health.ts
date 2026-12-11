import type { Profile, ProfileConfig } from './config/profile';

/** Response body served by the unauthenticated `/healthz` endpoint. */
export interface HealthPayload {
  readonly status: 'ok';
  readonly profile: Profile;
  readonly version: string;
  readonly hostedFeatures: 'enabled' | 'disabled';
}

/**
 * Build the health-check payload.
 *
 * Contract:
 * - `status` is always `'ok'`.
 * - `profile` is the resolved profile from `config`.
 * - `version` is echoed exactly as passed in.
 * - `hostedFeatures` is `'disabled'` for **both** profiles in v1, because no
 *   control plane exists yet.
 *
 * @param config - The resolved profile configuration.
 * @param version - The runtime version to advertise.
 */
export function buildHealthPayload(config: ProfileConfig, version: string): HealthPayload {
  return {
    status: 'ok',
    profile: config.profile,
    version,
    hostedFeatures: 'disabled',
  };
}

/**
 * Produce a startup notice for profiles whose hosted features are unavailable.
 *
 * Contract:
 * - For `'hosted'`, returns a human-readable sentence that contains the exact
 *   substring `hosted-only features are disabled`.
 * - For `'selfhosted'`, returns `null`.
 *
 * @param profile - The resolved deployment profile.
 */
export function hostedBootNotice(profile: Profile): string | null {
  if (profile !== 'hosted') {
    return null;
  }
  return 'Running in the hosted profile, but hosted-only features are disabled because no control plane is configured.';
}

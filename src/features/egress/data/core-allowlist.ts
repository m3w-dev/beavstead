import 'server-only';

import type { AllowlistPolicy } from '../application/ports.ts';

/** Static origin allowed for the core email principal. */
export const CORE_EMAIL_ORIGIN = 'https://api.resend.com';

/** Creates the core egress allowlist policy. */
export function createCoreAllowlistPolicy(): AllowlistPolicy {
  return {
    async allowedOrigins(principal): Promise<readonly string[]> {
      if (principal.kind === 'core' && principal.name === 'email') {
        return [CORE_EMAIL_ORIGIN];
      }
      return [];
    },
  };
}

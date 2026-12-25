import 'server-only';

import type { EgressErrorCode } from '../domain/errors.ts';
import type { Logger } from '../../../shared/observability/logger.ts';

function sanitizeField(value: string, maxLength: number): string {
  return Array.from(value)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code <= 0x20 || code >= 0x7f ? '_' : char;
    })
    .join('')
    .slice(0, maxLength);
}

/** Logs one redacted info line after a successful response. */
export function logEgressSuccess(
  logger: Logger,
  input: {
    readonly method: string;
    readonly origin: string;
    readonly path: string;
    readonly status: number;
    readonly durationMs: number;
  },
): void {
  const method = sanitizeField(input.method, 64);
  const origin = sanitizeField(input.origin, 320);
  const path = sanitizeField(input.path, 2048);
  logger.info(
    `egress request method=${method} origin=${origin} path=${path} status=${input.status} durationMs=${input.durationMs}`,
  );
}

/** Logs one redacted warn line after any failure or refusal. */
export function logEgressFailure(
  logger: Logger,
  input: {
    readonly code: EgressErrorCode;
    readonly durationMs: number;
  },
): void {
  logger.warn(
    `egress request failed code=${input.code} durationMs=${input.durationMs}`,
  );
}

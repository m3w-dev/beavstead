import type {
  RequestScopeContext,
  RequestScopeRunner,
} from '../../../../src/features/auth/application/ports';
import type { Logger } from '../../../../src/shared/observability/logger';

/**
 * Deterministic stand-in for the production trace runner.
 *
 * Each call to `run` gets its own context and logger, and the recorded log
 * lines carry that context's trace id so tests can assert trace integration
 * without touching the real console sink.
 */
export interface RecordingRequestScope {
  readonly requestScope: RequestScopeRunner;
  readonly contexts: readonly RequestScopeContext[];
  readonly logs: readonly string[];
  /** Number of scopes currently executing their operation. */
  activeCount(): number;
}

/** Build a request-scope runner that records contexts and trace-prefixed logs. */
export function createRecordingRequestScope(
  traceIds: readonly string[] = [],
): RecordingRequestScope {
  const contexts: RequestScopeContext[] = [];
  const logs: string[] = [];
  let next = 0;
  let active = 0;

  const requestScope: RequestScopeRunner = {
    async run<T>(
      operation: (context: RequestScopeContext) => Promise<T> | T,
    ): Promise<T> {
      const traceId = traceIds[next] ?? `trace-${next + 1}`;
      next += 1;
      const logger: Logger = {
        info(message) {
          logs.push(`[${traceId}] ${message}`);
        },
        warn(message) {
          logs.push(`[${traceId}] ${message}`);
        },
        error(message) {
          logs.push(`[${traceId}] ${message}`);
        },
      };
      const context: RequestScopeContext = { traceId, logger };
      contexts.push(context);
      active += 1;
      try {
        return await operation(context);
      } finally {
        active -= 1;
      }
    },
  };

  return {
    requestScope,
    contexts,
    logs,
    activeCount: () => active,
  };
}

/** Build a request carrying `cookie`, or no cookie header when `cookie` is null. */
export function cookieRequest(
  cookie: string | null,
  init: RequestInit = {},
  url = 'http://localhost/guarded',
): Request {
  const headers = new Headers(init.headers);
  if (cookie === null) {
    headers.delete('cookie');
  } else {
    headers.set('cookie', cookie);
  }
  return new Request(url, { ...init, headers });
}

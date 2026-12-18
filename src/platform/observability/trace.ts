import 'server-only';

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

import type { Logger } from '@/shared/observability/logger';

/** Trace data available to work running inside a traced scope. */
export interface TraceContext {
  readonly traceId: string;
  readonly logger: Logger;
}

/** Options for starting a traced scope. */
export interface TraceOptions {
  readonly traceId?: string;
  readonly sink?: LogSink;
}

/** Destination for trace-prefixed log lines. */
export interface LogSink {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

const storage = new AsyncLocalStorage<TraceContext>();

const consoleSink: LogSink = {
  info(message) {
    console.info(message);
  },
  warn(message) {
    console.warn(message);
  },
  error(message) {
    console.error(message);
  },
};

/** Create a new unique trace id. */
export function createTraceId(): string {
  return randomUUID();
}

function formatMessage(traceId: string | undefined, message: string): string {
  return traceId === undefined ? message : `[trace ${traceId}] ${message}`;
}

/** Create a logger that prefixes messages with the active trace id. */
export function createLogger(sink: LogSink = consoleSink): Logger {
  return {
    info(message) {
      sink.info(formatMessage(currentTraceId(), message));
    },
    warn(message) {
      sink.warn(formatMessage(currentTraceId(), message));
    },
    error(message) {
      sink.error(formatMessage(currentTraceId(), message));
    },
  };
}

/** Return the trace id of the active async scope, if any. */
export function currentTraceId(): string | undefined {
  return storage.getStore()?.traceId;
}

/** Run an operation inside an isolated trace context. */
export async function runWithTrace<T>(
  operation: (context: TraceContext) => Promise<T> | T,
  options: TraceOptions = {},
): Promise<T> {
  const traceId = options.traceId ?? createTraceId();
  const logger = createLogger(options.sink);
  const context: TraceContext = { traceId, logger };

  return storage.run(context, async () => operation(context));
}

import 'server-only';

import { EgressError } from '../domain/errors.ts';

/** Creates the static timeout error used across broker stages. */
export function timeoutError(): EgressError {
  return new EgressError('TIMEOUT', 'Egress request timed out.');
}

/** Creates the static transport error used across broker stages. */
export function transportError(): EgressError {
  return new EgressError('TRANSPORT_ERROR', 'Egress transport failed.');
}

/** Runs one async task while honoring the shared abort signal. */
export function raceWithSignal<T>(
  task: () => Promise<T> | T,
  signal: AbortSignal,
  isTimedOut: () => boolean,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(isTimedOut() ? timeoutError() : transportError());
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(isTimedOut() ? timeoutError() : transportError());
    };

    signal.addEventListener('abort', onAbort, { once: true });

    Promise.resolve()
      .then(task)
      .then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
  });
}

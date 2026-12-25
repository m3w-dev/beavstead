import 'server-only';

import { EgressError } from '../domain/errors.ts';
import { transportError } from './broker-deadline.ts';

type Race = <T>(task: () => Promise<T> | T) => Promise<T>;

function releaseIterator(iterator: AsyncIterator<Uint8Array>): Promise<void> {
  try {
    return Promise.resolve(iterator.return?.()).then(
      () => undefined,
      () => undefined,
    );
  } catch {
    return Promise.resolve();
  }
}

/** Releases a response body without reading any chunks, best-effort. */
export async function cancelResponseBody(
  body: AsyncIterable<Uint8Array>,
): Promise<void> {
  let iterator: AsyncIterator<Uint8Array>;
  try {
    iterator = body[Symbol.asyncIterator]();
  } catch {
    return;
  }
  await releaseIterator(iterator);
}

/** Discards a redirect response body up to the response size cap. */
export async function discardResponseBody(
  body: AsyncIterable<Uint8Array>,
  maxResponseBytes: number,
  run: Race,
): Promise<void> {
  const iterator = body[Symbol.asyncIterator]();
  let total = 0;
  try {
    while (true) {
      const next = await run(() => iterator.next());
      if (next.done) {
        return;
      }
      const chunk = next.value;
      if (!(chunk instanceof Uint8Array)) {
        throw transportError();
      }
      total += chunk.length;
      if (total > maxResponseBytes) {
        await releaseIterator(iterator);
        return;
      }
    }
  } catch (error) {
    if (error instanceof EgressError && error.code === 'TIMEOUT') {
      void releaseIterator(iterator);
    } else {
      await releaseIterator(iterator);
    }
    throw error;
  }
}

/** Buffers a final response body while enforcing maxResponseBytes. */
export async function readFinalBody(
  body: AsyncIterable<Uint8Array>,
  maxResponseBytes: number,
  run: Race,
  controller: AbortController,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const iterator = body[Symbol.asyncIterator]();
  let released = false;

  async function releaseOnce(wait: boolean): Promise<void> {
    if (released) {
      return;
    }
    released = true;
    if (wait) {
      await releaseIterator(iterator);
    } else {
      void releaseIterator(iterator);
    }
  }

  try {
    while (true) {
      const next = await run(() => iterator.next());
      if (next.done) {
        break;
      }
      const chunk = next.value;
      if (!(chunk instanceof Uint8Array)) {
        await releaseOnce(true);
        throw transportError();
      }
      total += chunk.length;
      if (total > maxResponseBytes) {
        controller.abort();
        await releaseOnce(true);
        throw new EgressError(
          'RESPONSE_TOO_LARGE',
          'Egress response body is too large.',
        );
      }
      chunks.push(chunk);
    }
  } catch (error) {
    const wait = !(error instanceof EgressError && error.code === 'TIMEOUT');
    await releaseOnce(wait);
    throw error;
  }

  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

import 'server-only';

import { EgressError } from '../domain/errors.ts';
import {
  canonicalOriginOf,
  isOriginAllowed,
  resolveSameOriginRedirect,
  validateEgressUrl,
} from '../domain/url-policy.ts';
import { raceWithSignal, timeoutError, transportError } from './broker-deadline.ts';
import { logEgressFailure, logEgressSuccess } from './broker-logging.ts';
import {
  assertUrlHasNoSecretReference,
  prepareHeaders,
  prepareRequestBody,
} from './broker-request.ts';
import {
  adjustRedirectState,
  cancelResponseBody,
  discardResponseBody,
  isRedirectStatus,
  readFinalBody,
  readResponseHeader,
  resolvePinnedAddress,
  sendHop,
} from './broker-transport.ts';
import { DEFAULT_EGRESS_LIMITS } from './ports.ts';
import type {
  EgressBroker,
  EgressBrokerDependencies,
  EgressLimits,
  EgressRequest,
  EgressResponse,
} from './ports.ts';

interface HopState {
  readonly url: URL;
  readonly method: string;
  readonly body: Uint8Array | undefined;
}

interface CompletedRequest {
  readonly response: EgressResponse;
  readonly origin: string;
  readonly path: string;
}

function redirectTarget(currentUrl: URL, location: string): URL {
  try {
    return resolveSameOriginRedirect(currentUrl, location);
  } catch (error) {
    if (error instanceof EgressError) {
      throw error;
    }
    throw new EgressError(
      'REDIRECT_NOT_ALLOWED',
      'Redirect location is not allowed.',
    );
  }
}

function normalizeFailure(caught: unknown, timedOut: boolean): EgressError {
  if (caught instanceof EgressError) {
    return caught;
  }
  return timedOut ? timeoutError() : transportError();
}

async function executeRequest(
  deps: EgressBrokerDependencies,
  limits: EgressLimits,
  request: EgressRequest,
  controller: AbortController,
  isTimedOut: () => boolean,
): Promise<CompletedRequest> {
  const signal = controller.signal;
  const run = <T>(task: () => Promise<T> | T): Promise<T> =>
    raceWithSignal(task, signal, isTimedOut);

  assertUrlHasNoSecretReference(request.url);
  const initialBody = prepareRequestBody(request.body, limits.maxRequestBytes);

  const initialUrl = validateEgressUrl(request.url);
  const origin = canonicalOriginOf(initialUrl);
  const allowedOrigins = await run(() =>
    deps.allowlist.allowedOrigins(request.principal),
  );
  if (!isOriginAllowed(origin, allowedOrigins)) {
    throw new EgressError('HOST_NOT_ALLOWED', 'Egress host is not allowed.');
  }

  const headers = await prepareHeaders(
    request.principal,
    request.headers,
    deps.secrets,
    run,
  );
  const pinnedAddress = await resolvePinnedAddress(
    initialUrl.hostname,
    deps.resolver,
    run,
    isTimedOut,
  );

  let state: HopState = {
    url: initialUrl,
    method: request.method,
    body: initialBody,
  };
  const seen = new Set<string>([initialUrl.href]);
  let redirectCount = 0;

  while (true) {
    const hopResponse = await sendHop(
      deps.transport,
      {
        url: state.url,
        method: state.method,
        headers,
        pinnedAddress,
        signal,
        ...(state.body === undefined ? {} : { body: state.body }),
      },
      run,
      isTimedOut,
    );
    const location = readResponseHeader(hopResponse.headers, 'location');

    if (isRedirectStatus(hopResponse.status) && location !== undefined) {
      let target: URL;
      try {
        target = redirectTarget(state.url, location);
      } catch (error) {
        await cancelResponseBody(hopResponse.body);
        throw error;
      }
      if (seen.has(target.href) || redirectCount >= limits.maxRedirects) {
        await cancelResponseBody(hopResponse.body);
        throw new EgressError(
          'REDIRECT_LIMIT_EXCEEDED',
          'Egress redirect limit exceeded.',
        );
      }
      await discardResponseBody(
        hopResponse.body,
        limits.maxResponseBytes,
        run,
      );
      seen.add(target.href);
      redirectCount += 1;
      const next = adjustRedirectState(
        hopResponse.status,
        state.method,
        state.body,
      );
      state = { url: target, method: next.method, body: next.body };
      continue;
    }

    const body = await readFinalBody(
      hopResponse.body,
      limits.maxResponseBytes,
      run,
      controller,
    );
    return {
      response: {
        status: hopResponse.status,
        headers: hopResponse.headers,
        body,
      },
      origin,
      path: initialUrl.pathname,
    };
  }
}

/** Creates the egress broker from its collaborators. */
export function createEgressBroker(
  deps: EgressBrokerDependencies,
): EgressBroker {
  const limits: EgressLimits = { ...DEFAULT_EGRESS_LIMITS, ...deps.limits };

  return {
    async send(request: EgressRequest): Promise<EgressResponse> {
      const startedAt = Date.now();
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, limits.timeoutMs);

      try {
        const completed = await executeRequest(
          deps,
          limits,
          request,
          controller,
          () => timedOut,
        );
        logEgressSuccess(deps.logger, {
          method: request.method,
          origin: completed.origin,
          path: completed.path,
          status: completed.response.status,
          durationMs: Date.now() - startedAt,
        });
        return completed.response;
      } catch (caught) {
        controller.abort();
        const error = normalizeFailure(caught, timedOut);
        logEgressFailure(deps.logger, {
          code: error.code,
          durationMs: Date.now() - startedAt,
        });
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

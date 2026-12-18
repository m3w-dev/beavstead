import 'server-only';

import type { Logger } from '../../../../shared/observability/logger.ts';
import type {
  ActorResolver,
  RequestScopeRunner,
} from '../../application/ports.ts';
import type { Actor } from '../../domain/actor.ts';

/** Collaborators used to guard a request with an actor. */
export interface ActorGuardDependencies {
  resolver: ActorResolver;
  requestScope: RequestScopeRunner;
}

/** Actor and trace data handed to a guarded request handler. */
export interface ActorRequestContext {
  readonly actor: Actor;
  readonly traceId: string;
  readonly logger: Logger;
}

/** Handles a request after an actor has been resolved. */
export type ActorRequestHandler = (
  request: Request,
  context: ActorRequestContext,
) => Promise<Response> | Response;

/**
 * Wrap a handler so every request resolves an actor inside its own trace scope
 * and unauthenticated requests are refused before the handler runs.
 */
export function withActor(
  deps: ActorGuardDependencies,
  handler: ActorRequestHandler,
): (request: Request) => Promise<Response> {
  return (request) =>
    deps.requestScope.run(async (scopeContext) => {
      const actor = await deps.resolver.resolve(request.headers.get('cookie'));
      if (actor === null) {
        return Response.json({ error: 'unauthenticated' }, { status: 401 });
      }

      return handler(request, {
        actor,
        traceId: scopeContext.traceId,
        logger: scopeContext.logger,
      });
    });
}

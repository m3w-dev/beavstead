# Beavstead module conventions

Beavstead is a Next.js App Router full-stack application deployed as one image with
two entrypoints, `app` and `worker`, against PostgreSQL. This file defines where code
belongs and which imports are legal. For commands and setup, see `README.md`.

These rules apply to `src/` and `test/`. Follow them for new code; migrate existing
code as described at the end.

## 1. Project shape

```text
src/
  app/              Next.js App Router (framework-mandated)
  instrumentation.ts Next.js instrumentation hook (framework-mandated)
  components/       shared presentation code
    ui/             truly shared presentation primitives (Button, Input, Modal)
    layout/         shared app shell (Navbar, Sidebar)
  features/<name>/  one business capability, layered internally
  platform/         cross-cutting server infrastructure
  shared/           runtime-neutral pure code
  worker/           worker entrypoint
```

- `src/app` and `src/instrumentation.ts` are the only framework-mandated exceptions
  to the structure below. Route handlers and pages stay thin (see section 4).
- `src/features/<feature>` owns one capability end to end. A feature exposes a
  public API through `index.ts`; nothing outside the feature reaches past it.
- `src/components` is presentation code, not runtime-neutral `shared`. It may import
  `shared` and other `src/components`; it must not import features, platform,
  application, or data. Features' `presentation` may import `src/components`; other
  layers must not.
- `src/platform` holds cross-cutting server infrastructure such as `db`, `email`,
  `observability`, and other shared adapters. It knows nothing about features or the
  app.
- `src/shared` holds pure, runtime-neutral code: types, guards, formatting, and
  primitives with no Node, browser, React, database, or framework dependency. It may
  import pure libraries such as `zod`, but must stay free of Node, browser, React,
  database, and framework APIs.
- `src/worker` is the process entrypoint. It composes feature and platform public
  APIs; business logic does not live there.

## 2. Feature layers

Each feature uses these directories. Create only the layers a feature needs: a small
feature may be `presentation` + `network`, and `application`, `data`, or `domain` is
added when there is a real boundary or rule to protect, not to fill a template. Empty
layer folders are not required and should not be created speculatively.

| Directory | Contains |
| --- | --- |
| `presentation/` | Client and server components, hooks, view models |
| `application/` | Use cases, ports, DTOs, application errors |
| `data/` | Repositories, sources, mappers, query/mutation options, crypto adapters |
| `network/` | `client/` browser fetchers, `server/` route-handler functions and server actions, `contracts/` |
| `domain/` | Pure rules, types, value objects |
| `cli/` | Operator edge adapter (commands an operator runs) |
| `index.ts` | Public composition root only |

- `presentation/server` holds React Server Components and server-side view models.
  `presentation/client` holds client components and hooks.
- `application` orchestrates domain rules through ports. It has no framework, database,
  or HTTP code.
- `data` implements application ports: repositories, sources, mappers, TanStack Query
  options, and crypto adapters. Infrastructure details stop here.
- `network/server` contains route-handler functions and server actions. Handlers
  validate input, call application use cases, and map results to contracts.
  `network/client` contains browser-side fetchers. `network/contracts` holds the
  request/response shapes shared by both.
- `domain` is pure. It may import `shared` and other domain modules, nothing else.
- `cli` is a server-side operator adapter. It composes application use cases; it does
  not contain business rules.
- `index.ts` is the public API and composition root: wire implementations to ports and
  re-export what other features or entrypoints may use. It contains no business logic.
- The auth feature owns actor context (domain actor, application resolver,
  `network/server` request guard); `platform/db` owns scoped data access;
  `platform/observability` owns trace-scoped logging. Auth's pre-actor identity
  queries (invite, device, PIN, session lookup) remain privileged `data`-layer
  adapters.

## 3. Runtime boundary

This is the key rule. Every module must be safe in the runtime it is bundled for.

Server-only (start the file with `import 'server-only';`):

- `features/*/application`
- `features/*/data`
- `features/*/network/server`
- `features/*/cli`
- `features/*/index.ts`
- `features/*/config.ts`
- `platform/db`, `platform/email`, `platform/observability`, and other platform server
  adapters

Client-only (start the file with `import 'client-only';` where appropriate):

- `features/*/network/client`
- `features/*/presentation/client`

Runtime-neutral:

- `features/*/domain`
- `src/shared`

Allowed runtime edges:

- `presentation/server` (RSC) may call application use cases directly.
- `presentation/client` may call `network/client` or server actions. It must not import
  `application`, `data`, or `platform/db`.
- `src/app` route handlers delegate to `network/server` functions; pages and layouts use
  `presentation/server`.
- `src/worker`, `src/instrumentation.ts`, and `*_cli` entrypoints may compose feature
  application/data and platform modules because they run on the server.

`domain` and `shared` must not import Node built-ins, browser APIs, React, database
clients, or framework modules. `shared` may import pure libraries such as `zod`;
`domain` and `application` may use shared code but must not import external packages
directly. If a rule needs a clock, randomness, I/O, or a request, define a port and
pass the value in.

## 4. Dependency rule

Dependencies point inward and downward. A module may import only what its row allows.

| Module | May import |
| --- | --- |
| `presentation` | `application`, `data` query/mutation options, `domain`, `shared`, `src/components` |
| `application` | `domain`, `shared`, its own ports |
| `data` | `domain`, `application` ports, DTOs, and types (not concrete services), `platform`, `shared` |
| `network` | `application`, `domain`, `shared`, `contracts` |
| `src/components` | `shared`, other `src/components` |
| `src/app` | feature public API (`@/features/<name>`), `platform`, `shared`, `src/components` |
| `src/worker` | feature public API, `platform`, `shared` |
| `platform` | `shared` |

Forbidden:

- `platform` importing `features` or `app`.
- `src/components` importing `features`, `platform`, `application`, or `data`, and any
  layer other than `presentation` importing `src/components`.
- Cross-feature deep imports. Import another feature only as `@/features/<name>`.
- `next` or `react` in `application`, `data`, or `domain`.
- `postgres`, `kysely`, or `kysely-postgres-js` (any subpath, including type-only
  imports) outside a feature `data` layer or `src/platform/db/**`. They are
  forbidden in feature roots, `config`, `cli`, `network`, `presentation`, `domain`,
  `application`, `src/app`, `src/worker`, `src/shared`, `src/components`, and other
  `src/platform` areas. Application code depends on a port instead.
- `better-auth` or `@better-auth/*` in `domain`, `application`, or `shared`. Better
  Auth is not a database driver: the auth feature uses it in `data`,
  `network/server`, and its `index.ts` root, and `src/app` mounts the auth handler.
- Import cycles between features. If two features need the same rule, move it to
  `shared` or a dedicated feature both may depend on.

## 5. File and naming rules

- Production files: 250 lines soft cap, 400 hard cap.
- `index.ts` composition roots: 150 lines maximum.
- Test files: 300 lines soft cap.
- One primary responsibility per file. Split by reason to change, not by line count
  alone; size limits are a prompt to split, not the goal.
- Use kebab-case file names. For new files, suffix by role as guidance:

| Suffix | Role |
| --- | --- |
| `.use-case.ts` | application use case |
| `.service.ts` | small use-case service |
| `.store.ts` | persistence adapter |
| `.plugin.ts` | Better Auth plugin |
| `.mailer.ts` | mail transport |
| `.hasher.ts` | crypto adapter |
| `.repository.ts` | data repository |
| `.source.ts` | external or local data source |
| `.mapper.ts` | row/DTO/domain mapping |
| `.policy.ts` | domain or authorization rule |
| `.contract.ts` | network request/response shape |
| `.handler.ts` | network/server handler function |
| `.route.ts` | Next.js route module (`src/app`) |
| `.query.ts` / `.mutation.ts` | TanStack Query options |
| `.hook.ts` | presentation hook |
| `.component.tsx` | React component |

Name for the concept, not the layer: `accept-invite.use-case.ts`, not
`invite-use-case-2.ts`. Descriptive names for moved files are acceptable when they
match a listed pattern, such as `device-service.ts`, `invite-store.ts`,
`pin-plugin.ts`, `console-mailer.ts`, `pin-hasher.ts`, or `auth-route.ts`. A file
should be describable in one sentence.

## 6. SOLID

Use the principles as design checks, not ceremony:

- **SRP:** split composition roots, hooks, email sending, and stores by reason to
  change. A component renders; a hook coordinates; a use case decides.
- **OCP/LSP/ISP:** depend on narrow ports. `Mailer` and store ports let a new transport
  or storage backend be added without editing callers, and every implementation must
  honor the same contract.
- **DIP:** application declares ports; data and platform implement them; `index.ts`
  wires them. High-level policy never imports a concrete driver.

## 7. Testing

Tests mirror source structure:

```text
test/
  features/<feature>/{domain,application,data,network,presentation,cli}
  platform/...
  app/...
  worker/...
```

- `domain` and `application` unit tests use fakes for ports and need no PostgreSQL,
  HTTP, or running Next.js server.
- `.integration.test.ts` suites may wire real adapters and PostgreSQL where the boundary
  is crossed. Test the adapter against the technology it adapts.
- `presentation` tests cover view models and hooks; keep component tests focused on
  behavior the user can observe.
- Shared support code lives in fixtures and harness modules split by concern. No
  support file may exceed 400 lines.

## 8. TanStack Query

TanStack Query is only for client-side server state.

- Put query and mutation options in `features/<name>/data/queries/` and
  `features/<name>/data/mutations/`.
- Put query keys in `features/<name>/data/query-keys.ts`.
- `presentation` hooks consume those options; do not define ad-hoc queries in
  components.
- Query functions call `network/client`, never repositories, databases, or other
  server modules.
- Adopt it where the shell or dashboard needs caching, refetching, or invalidation. Do
  not use it for server-side authentication or for data an RSC already provides.

## 9. Enforcement

- `pnpm verify:boundaries` runs `scripts/check-boundaries.mjs`, which scans `src/`
  (`.ts`, `.tsx`, `.mts`, `.cts`) for the import and runtime rules in this file and
  requires `server-only`/`client-only` markers on the documented server/client
  layers. Tests mirror the source layout by convention and are not import-scanned.
  Run it with the normal verification set: `pnpm lint`, `pnpm typecheck`,
  `pnpm test`, `pnpm verify:boundaries`.
- The only allowed exceptions are `src/app` and `src/instrumentation.ts`. Do not add
  new exceptions without updating this file and the boundary check.
- If a rule blocks a legitimate need, change the architecture or the rule explicitly.
  Do not silence the check locally.

## 10. Migration note

The flat `src/auth`, `src/db`, and `src/lib` layout has moved to this structure:
`src/auth` is now `src/features/auth`, `src/db` is now `src/platform/db`, and `src/lib`
is split across `src/platform`, `src/shared`, and `src/worker`. The matching
`test/auth`, `test/db`, and `test/lib` suites moved to `test/features/auth`,
`test/platform`, and `test/shared`/`test/worker`.

- New code follows this convention immediately.
- Future feature slices — `features/auth/presentation`, `src/components`, and others —
  are added only when a real need appears, not to fill a template.
- Any further restructuring moves in behavior-preserving chunks: move, update imports,
  run the verification set, then change behavior in a separate step.
- Do not leave a feature half-moved across a behavior change. Keep the old path working
  until the new one is complete.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

# Beavstead

A self-hosted household dashboard, currently at the scaffolding stage: it boots, reports health, and does nothing else yet.

## Requirements

- Docker Engine with Compose v2 (`docker compose version`).
- BuildKit must be available: the image uses a `# syntax=docker/dockerfile:1` directive and a `RUN --mount` cache for the pnpm store, and modern engines provide BuildKit by default. If `docker buildx version` does not answer — it did not on the machine where this stack was built, and Ubuntu and Debian's `docker.io` package ships without the `docker-buildx-plugin` package — install `docker-buildx-plugin`.

## Quick start

```sh
cp .env.example .env
# edit .env: set POSTGRES_PASSWORD (and POSTGRES_USER / POSTGRES_DB if you want)
docker compose up -d --build
```

`POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` are all required. Compose interpolates each with a required-value guard, so it refuses to start if any is unset. If something on the host already listens on 5432, set `POSTGRES_PORT` to a free port in `.env` before starting (a bare port number, not `host:port`: a value like `0.0.0.0:5432` is rejected by Compose rather than widening the bind); the container port stays 5432 and the binding stays loopback-only.

```sh
curl http://localhost:8347/healthz
```

The endpoint returns compact JSON in this shape:

```json
{"status":"ok","profile":"selfhosted","version":"0.1.0","hostedFeatures":"disabled"}
```

The image build and this compose stack have now been run on a host with a port override — app and Postgres healthy, worker up, `/healthz` returning 200 under both profiles from a single image digest — but not yet on a clean Ubuntu host, so treat the steps above as the intended path rather than a certified one.

## Profiles

`PROFILE` selects the deployment profile for both `app` and `worker`; both default to `selfhosted`.

| Value | Behaviour today |
| --- | --- |
| `selfhosted` (default) | The normal single-household deployment. |
| `hosted` | Boots with no control plane configured and logs that hosted-only features are disabled. The hosted features themselves arrive later; `/healthz` still reports `"hostedFeatures": "disabled"` under both profiles. |

Any other value fails startup with a message naming the rejected value.

The container listens on **8347**. On the host, only the published port is overridable, via `APP_PORT` (`"${APP_PORT:-8347}:8347"`); the container port stays 8347.

The app is published on all host interfaces (`"${APP_PORT:-8347}:8347"`) by default, deliberately: the wall display is a LAN device and must reach the dashboard without a tunnel, so an operator who wants loopback-only should publish `127.0.0.1:${APP_PORT:-8347}:8347` instead.

## What runs

| Service | What it is |
| --- | --- |
| `app` | Next.js standalone web runtime, `node server.js`, published on host port `${APP_PORT:-8347}`. |
| `worker` | Same image, command `node dist/worker.js`; logs a heartbeat every `WORKER_HEARTBEAT_MS`, default `30000` (30 s). |
| `postgres` | `postgres:17-alpine`, bound to `127.0.0.1:${POSTGRES_PORT:-5432}` only, data in the `pgdata` volume. |

`app` and `worker` are two entrypoints of one image (`beavstead:dev`), not two images. The app and worker still hold no database client and still have no `depends_on` on `postgres`; the migration CLI is the first database client in the repository. The application data layer is separate future work.

## Bring your own tunnel

Beavstead serves plain HTTP on 8347 and deliberately ships no tunnel, reverse proxy, or VPN, so the operator picks one without being locked into a provider. The contract is one sentence: anything that can dial out from this stack or reach the host on 8347 can sit in front of it.

The two examples below are illustrative and unsupported — they are not tested, not maintained, and not part of this repository.

**(a) A tunnel container in your own compose override.** Add the service yourself and point its ingress at `http://app:8347`; the compose service name resolves inside the stack network.

```yaml
# compose.override.yaml — illustrative, unsupported
services:
  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run --token ${CLOUDFLARE_TUNNEL_TOKEN}
    depends_on: [app]
```

**(b) A host-level tunnel.** Run Tailscale or ngrok on the host and forward to the published port.

```sh
# illustrative, unsupported
ngrok http 127.0.0.1:8347
```

TLS, hostnames, and authentication at the edge are the ingress layer's responsibility. The app reads `PROFILE` (plus `PORT` and `HOSTNAME` for the listener, and `WORKER_HEARTBEAT_MS` in the worker) and no provider-specific ingress settings exist, so replacing the ingress never touches application configuration.

## Development

```sh
pnpm install
pnpm dev              # Next.js dev server on http://localhost:8347
pnpm test             # vitest run
pnpm test:db          # vitest run including the Postgres integration suite
pnpm db:migrate       # apply outstanding migrations to the configured database
pnpm lint             # eslint .
pnpm typecheck        # next typegen && tsc --noEmit
pnpm build            # next build -> .next/standalone
pnpm build:worker     # esbuild -> dist/worker.js
pnpm verify:profiles  # needs pnpm build first
```

Node 24 (`engines.node`) and pnpm 10.33.2 (pinned by `packageManager`; `corepack enable pnpm` resolves it). `pnpm verify:profiles` runs the built standalone server under `selfhosted` and `hosted` on loopback ports, asserts the `/healthz` contract for both, and checks that an unsupported profile exits non-zero. `pnpm test` runs the unit suite and skips the database suite; `pnpm test:db` runs the full suite including the Postgres integration tests and requires PostgreSQL server binaries (`initdb`, `pg_ctl`), by default under `/usr/lib/postgresql/16/bin`, overridable with `BEAVSTEAD_PG_BIN`.

Tests live under `test/`, mirroring `src/` (`test/lib`, `test/db`, `test/worker`).

## Migrations

Migration files live in `src/db/migrations/` as numeric-prefixed `.sql` files. `pnpm db:migrate` applies outstanding files in numeric order, each in its own transaction, under a session advisory lock, so two runners cannot apply concurrently. A fresh database reaches the full schema with one run; a second run applies nothing.

Migrations are forward-only and additive: never edit an applied file. The runner records a SHA-256 checksum for each applied migration and refuses to run if an applied file changed or disappeared. There is no rollback tooling.

Exactly one household is seeded, enforced by a unique index on a constant expression.

`pnpm db:migrate` uses `DATABASE_URL` when set. Otherwise it builds a URL from `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB`, with `POSTGRES_HOST` (default `127.0.0.1`) and `POSTGRES_PORT` (default `5432`). From the host against the Compose stack, set `POSTGRES_HOST=127.0.0.1` and the host `POSTGRES_PORT`. Inside the Compose network, set an explicit `DATABASE_URL=postgres://<user>:<password>@postgres:5432/<db>`, because `POSTGRES_PORT` is the host publish port, not the container port.

The container does not run migrations on boot; the operator runs `pnpm db:migrate`. Wiring migration into container startup belongs to later deployment work.

## License

AGPL-3.0; see [LICENSE](LICENSE). Contributions require DCO sign-off: commit with `git commit -s`.

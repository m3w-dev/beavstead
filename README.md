# Beavstead

A self-hosted household dashboard. It boots, reports health, and provides invite-only email/PIN authentication; the finance dashboard and application shell arrive later.

## Requirements

- Docker Engine with Compose v2 (`docker compose version`).
- Node 24 and pnpm 10.33.2 for the host-side migration and auth CLIs (`pnpm db:migrate`, `pnpm auth:invite`, `pnpm auth:set-pin`); the containers do not need them.
- BuildKit must be available: the image uses a `# syntax=docker/dockerfile:1` directive and a `RUN --mount` cache for the pnpm store, and modern engines provide BuildKit by default. If `docker buildx version` does not answer — it did not on the machine where this stack was built, and Ubuntu and Debian's `docker.io` package ships without the `docker-buildx-plugin` package — install `docker-buildx-plugin`.

## Quick start

```sh
cp .env.example .env
# edit .env: set POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB, and BETTER_AUTH_SECRET
openssl rand -base64 32   # paste the output into BETTER_AUTH_SECRET
pnpm install             # once, for the migration and auth CLIs
docker compose up -d --build
pnpm db:migrate           # run once the stack is healthy; the app does not migrate on boot
```

`POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` are all required. Compose interpolates each with a required-value guard, so it refuses to start if any is unset. If something on the host already listens on 5432, set `POSTGRES_PORT` to a free port in `.env` before starting (a bare port number, not `host:port`: a value like `0.0.0.0:5432` is rejected by Compose rather than widening the bind); the container port stays 5432 and the binding stays loopback-only.

`BETTER_AUTH_SECRET` is also required: Better Auth cannot sign cookies without it. Generate one with `openssl rand -base64 32` and paste it into `.env`. The copied `.env.example` leaves it blank on purpose, so an unedited copy fails the Compose required-value guard.

`BETTER_AUTH_URL` is optional but strongly recommended: set it to the exact URL used to reach the app (for example `http://localhost:8347` or `https://beavstead.example.com`). It is used for origin checks and links, and its scheme decides whether auth cookies are marked `Secure` (see [Authentication](#authentication)).

`pnpm db:migrate` applies the schema, including the auth tables, and must run after Postgres is healthy. Against the Compose stack from the host, `.env.example` already sets `POSTGRES_HOST=127.0.0.1` and `POSTGRES_PORT=5432`; adjust `POSTGRES_PORT` if you changed the published port, or set `DATABASE_URL` instead. A `DATABASE_URL` in `.env` is also injected into the app container, where a `127.0.0.1` address means the container itself; see [Migrations](#migrations) before pointing it at the host loopback.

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

## Authentication

Beavstead is invite-only. There is no self-service sign-up: an operator creates an invite, and the invited address signs in with a six-digit code sent to it. There is no password, passkey, or social login, and no password-reset flow; those endpoints are disabled.

### Roles

Every user carries one role — `admin`, `member`, or `limited` — assigned by the invite. The role is returned with the session. Actor context and resolved capabilities are provided by BEAV-4; per-role and per-capability enforcement — navigation and route or handler checks — remains later work (BEAV-13 and others). The reserved household device user is always `limited` with `kind: "device"`.

### Invites and first admin

Create an invite from the repository root:

```sh
pnpm auth:invite <email> <admin|member|limited>
```

Only a SHA-256 hash of the invite token is stored. The command prints the plaintext `/invite?token=...` link once, and the invite expires after seven days. Creating an invite for an address that already has a pending invite rotates it, so the previous link stops working. No route consumes the token yet; signing in with the invited address is what accepts the invite.

For the first admin, invite your own address with the `admin` role before that address first signs in. The invite is applied when the user row is created; later sign-ins by that returning member need no new invite. Inviting an address that already has an account fails.

There is no `/invite` page yet, and no sign-in page at all: the invite page, sign-in UI, navigation, and settings arrive with BEAV-13. Until then, use the auth API directly, as below.

### Signing in with an email code

Request a code, then exchange it for a session. Replace `http://localhost:8347` with the URL you use to reach the app; the `Origin` header must match that URL. Save the response cookie to a file so the next request can send it.

```sh
curl -i -c cookies.txt \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:8347' \
  -d '{"email":"you@example.com","type":"sign-in"}' \
  http://localhost:8347/api/auth/email-otp/send-verification-otp

curl -i -b cookies.txt -c cookies.txt \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:8347' \
  -d '{"email":"you@example.com","otp":"123456"}' \
  http://localhost:8347/api/auth/sign-in/email-otp
```

With `EMAIL_TRANSPORT=console` (the Compose default) the code appears in the server log as `[beavstead] sign-in code for ...`; with `EMAIL_TRANSPORT=resend` it arrives by email and is never logged. Codes are six digits, valid for 10 minutes, single-use, and invalidated after five wrong attempts; request a new code to try again.

### Household PIN (wall display)

Set the household PIN:

```sh
pnpm auth:set-pin 123456
```

The PIN is exactly six digits and is stored as a salted scrypt hash. `POST /api/auth/pin/sign-in` with `{"pin":"123456"}` signs in the reserved device account and creates a `limited`, `kind: "device"` session for 15 minutes:

```sh
curl -i -c device-cookies.txt \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:8347' \
  -d '{"pin":"123456"}' \
  http://localhost:8347/api/auth/pin/sign-in
```

Changing the PIN with `pnpm auth:set-pin` revokes every existing device session.

### Sessions

Personal sessions expire 7 days after sign-in and do not slide: using one does not extend it. Device sessions expire after 15 minutes, and `get-session` re-issues the device cookie at the 15-minute lifetime rather than upgrading it to the personal default.

```sh
# Sign out the current session (cookies.txt from the sign-in above).
curl -i -b cookies.txt -X POST \
  -H 'Origin: http://localhost:8347' \
  http://localhost:8347/api/auth/sign-out

# Revoke a specific session by the raw token returned by sign-in.
curl -i -b cookies.txt \
  -H 'Content-Type: application/json' \
  -H 'Origin: http://localhost:8347' \
  -d '{"token":"<raw-session-token>"}' \
  http://localhost:8347/api/auth/revoke-session
```

`/api/auth/list-sessions` and `/api/auth/revoke-other-sessions` are intentionally disabled: they need ID-based listing and revocation, which BEAV-13 will implement.

### Email transport

`EMAIL_TRANSPORT=console` writes sign-in codes to the server log and is development-only; anyone with log access can read the codes, and no mail is sent. For real delivery use `EMAIL_TRANSPORT=resend` with `RESEND_API_KEY` and `EMAIL_FROM` set. The Resend transport sends through the egress broker under the static core allowlist `https://api.resend.com` (see [Egress broker](#egress-broker)); it has no direct HTTP path, and a non-2xx Resend response surfaces as a mailer error carrying the status only (`Resend returned <status>`), never response-body detail.

### Cookies

Auth cookies are host-only (no `Domain` attribute), `HttpOnly`, `SameSite=Lax`, and `Path=/`. `Secure` is derived from `BETTER_AUTH_URL`: an `https://` base URL sets it, anything else leaves it off, and `AUTH_COOKIE_SECURE=true|false` overrides that derivation. Behind a tunnel or reverse proxy, set `BETTER_AUTH_URL` to the exact public URL so origin checks and cookie scope match what the browser sees. An `https://` base URL means an `http://` LAN wall display will not retain the `Secure` cookie; serve that display over HTTPS or keep the base URL on `http://`.

With `BETTER_AUTH_URL` set, every client must use that exact origin. A LAN wall display that reaches the app at another origin — for example `http://192.168.x.x:8347` while the base URL is `https://beavstead.example.com` — is rejected with `403 INVALID_ORIGIN`, because the request origin must match the configured base URL. Use split-horizon DNS so the display resolves the public name over the LAN, or make the display's origin the base URL.

Leaving `BETTER_AUTH_URL` unset is a development posture, not a deployment one. Without it, Better Auth trusts the request `Host` header for origin checks and links, so any name that resolves to this host is accepted; that suits a LAN or local setup. For anything internet-facing, set `BETTER_AUTH_URL`: otherwise DNS rebinding can defeat the origin check, and with no `https://` base to derive from, cookies are not marked `Secure`. The same posture includes `EMAIL_TRANSPORT=console`, which writes sign-in codes to the log and is development-only (see [Email transport](#email-transport)).

## What runs

| Service | What it is |
| --- | --- |
| `app` | Next.js standalone web runtime, `node server.js`, published on host port `${APP_PORT:-8347}`; serves `/healthz` and the Better Auth handler at `/api/auth/[...all]`, and holds a Postgres client for auth. |
| `worker` | Same image, command `node dist/worker.js`; logs a heartbeat every `WORKER_HEARTBEAT_MS`, default `30000` (30 s). |
| `postgres` | `postgres:17-alpine`, bound to `127.0.0.1:${POSTGRES_PORT:-5432}` only, data in the `pgdata` volume. |

`app` and `worker` are two entrypoints of one image (`beavstead:dev`), not two images. The app now holds a database client for Better Auth and declares `depends_on: postgres` with a healthy condition; the worker still holds no database client and does not depend on Postgres. Operator-run `pnpm db:migrate` remains how the schema reaches the database; the app does not migrate on boot. The application data layer beyond auth is separate future work.

## Egress broker

Outbound HTTP from the app goes through the egress broker in `src/features/egress`. There is no HTTP route or UI that accepts egress requests.

- **Allowlist.** The core email principal is allowed the static origin `https://api.resend.com`. A mod principal is allowed the exact canonical HTTPS origins listed in `mod_installations.manifest.egress` for its household and mod; an invalid entry — a wildcard, path, query, userinfo, or non-default port — invalidates the whole manifest's allowlist, and a missing or disabled installation allows nothing.
- **URLs.** HTTPS on the default port only; userinfo is refused.
- **Addresses.** Every resolved address must be public, in every profile: RFC1918 private ranges, loopback, link-local (including cloud metadata), CGNAT, TEST-NETs, benchmarking, reserved and multicast ranges, IPv6 ULA, IPv4-mapped IPv6, and documentation and NAT64 ranges are denied, as is anything outside IPv6 global unicast. Hostnames are resolved by DNS once per request, every returned address is checked, and the first validated address is pinned for every hop. Private-network egress for self-hosted setups is not supported.
- **Redirects.** Same origin only, at most 3 (up to 4 requests), with loop detection.
- **Limits.** One 10 s deadline covers the whole request, and request bodies and each response hop are capped at 1 MiB.
- **Secret headers.** `{{secret:name}}` interpolates only inside request header values. Names match `[A-Za-z0-9._-]{1,128}` and resolve per requesting principal (household and mod for a mod caller). Unknown names, malformed references, leftover markers after substitution, and CR/LF in header values or resolved secrets are refused; `{{secret:` is refused in the URL, body, and redirect locations, and caller-supplied `host`, `content-length`, `transfer-encoding`, and `connection` headers are rejected.
- **Logging.** A completed request logs method, origin, path without its query string, status, and duration; a failed one logs the error code and duration. Headers, bodies, query strings, and secret values are not logged.

Only core Resend email is composed through the broker today: the auth feature builds `createCoreEgressBroker` and sends as the core `email` principal, with no secret resolver wired, so a `{{secret:...}}` reference there fails. The manifest-backed allowlist adapter is exported for mod callers but no entrypoint composes it yet.

## Secrets vault

`src/features/vault` stores per-mod secrets encrypted with AES-256-GCM in the `secrets` table, which `pnpm db:migrate` already creates (`0001_core_schema.sql`). No HTTP route or UI exposes it yet.

- **Keys.** `VAULT_KEYS` is a JSON object mapping canonical positive integer versions to standard base64 32-byte keys, for example `{"1":"<output of openssl rand -base64 32>"}`. `VAULT_ACTIVE_KEY_VERSION` selects the version used for new writes and defaults to the highest configured version; it must name a configured version. Keep old versions configured so rows encrypted under them stay decryptable.
- **Fail closed.** `readVaultKeyConfig` rejects a missing or empty `VAULT_KEYS`, and an invalid key or version, with a `VaultKeyConfigError` naming the variable; messages never include key material. Nothing in the app or worker entrypoints calls it yet, so boot does not require the variables: `.env.example` documents both, and Compose passes them through to `app` only (empty values included), so an unused vault does not block startup.
- **Write-only writer.** `createVaultWriter` returns metadata only — `{ name, keyVersion, updatedAt }` from `write` and `list`, a boolean from `remove` — and has no method that returns a plaintext value. Ciphertext is authenticated with the household, mod, name, and key version as associated data.
- **Broker seam.** `createBrokerSecretResolver`, built from the same key config, is the server-internal way to decrypt one secret for a household, mod, and name. The feature exports the key-config reader, the write-only writer, and this resolver; no entrypoint composes them yet.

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

The app performs its own authentication, so authentication at the edge is optional; TLS and hostnames remain the ingress layer's responsibility. The app reads `PROFILE` (plus `PORT` and `HOSTNAME` for the listener), the database and auth variables described above, and `WORKER_HEARTBEAT_MS` in the worker; no provider-specific ingress settings exist, so replacing the ingress never touches application configuration. Behind an HTTPS tunnel or reverse proxy, set `BETTER_AUTH_URL` to the exact public URL so origin checks and `Secure` cookies match.

## Development

```sh
pnpm install
pnpm dev              # Next.js dev server on http://localhost:8347
pnpm test             # vitest run
pnpm test:db          # vitest run including the Postgres integration suite
pnpm db:migrate       # apply outstanding migrations to the configured database
pnpm auth:invite      # create an invite: auth:invite <email> <admin|member|limited>
pnpm auth:set-pin     # set the household PIN: auth:set-pin <six digits>
pnpm lint             # eslint .
pnpm typecheck        # next typegen && tsc --noEmit
pnpm verify:boundaries # check module layering rules (scripts/check-boundaries.mjs)
pnpm build            # next build -> .next/standalone
pnpm build:worker     # esbuild -> dist/worker.js
pnpm verify:profiles  # needs pnpm build first
```

Node 24 (`engines.node`) and pnpm 10.33.2 (pinned by `packageManager`; `corepack enable pnpm` resolves it). `pnpm verify:profiles` runs the built standalone server under `selfhosted` and `hosted` on loopback ports, asserts the `/healthz` contract for both, and checks that an unsupported profile exits non-zero. `pnpm test` runs the unit suite and skips the database suite; `pnpm test:db` runs the full suite including the Postgres integration tests and requires PostgreSQL server binaries (`initdb`, `pg_ctl`), by default under `/usr/lib/postgresql/16/bin`, overridable with `BEAVSTEAD_PG_BIN`. The integration suite therefore runs on PostgreSQL 16, while Compose ships PostgreSQL 17; the suite does not certify the Compose version.

Tests live under `test/`, mirroring `src/`: `test/features/auth` for the auth feature, `test/platform` for cross-cutting infrastructure, `test/shared` for runtime-neutral code, and `test/worker` for the worker entrypoint. Module conventions — where code belongs and which imports are legal — are documented in [`AGENTS.md`](AGENTS.md).

## Migrations

Migration files live in `src/platform/db/migrations/` as numeric-prefixed `.sql` files. `pnpm db:migrate` applies outstanding files in numeric order, each in its own transaction, under a session advisory lock, so two runners cannot apply concurrently. A fresh database reaches the full schema with one run; a second run applies nothing.

The auth schema is applied by the same `pnpm db:migrate`: `0003_auth_schema.sql` adds the Better Auth tables (`accounts`, `verifications`) and the auth columns on `users`, `sessions`, and `households`; invites are created by the core schema.

Migrations are forward-only and additive: never edit an applied file. The runner records a SHA-256 checksum for each applied migration and refuses to run if an applied file changed or disappeared, or if a pending file's numeric prefix is lower than the highest already-applied migration's prefix (equal prefixes are allowed). There is no rollback tooling.

Exactly one household is seeded, enforced by a unique index on a constant expression.

`pnpm db:migrate` uses `DATABASE_URL` when set. Otherwise it builds a URL from `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB`, with `POSTGRES_HOST` (default `127.0.0.1`) and `POSTGRES_PORT` (default `5432`). From the host against the Compose stack, set `POSTGRES_HOST=127.0.0.1` and the host `POSTGRES_PORT`. Inside the Compose network, set an explicit `DATABASE_URL=postgres://<user>:<password>@postgres:5432/<db>`, because `POSTGRES_PORT` is the host publish port, not the container port.

Compose passes `DATABASE_URL` through to the app when it is set; an empty value falls back to the `POSTGRES_*` values, which Compose points at `postgres:5432`. That pass-through cuts both ways: a `DATABASE_URL` written for the host-side CLIs with a loopback publish (`127.0.0.1:5432`) also reaches the app container, where loopback is the container itself, so auth database calls fail. Use `@postgres:5432` for the bundled database, or leave `DATABASE_URL` unset and let `POSTGRES_*` supply the container address; an external database needs an address reachable from inside the container. The container does not run migrations on boot; the operator runs `pnpm db:migrate`. Wiring migration into container startup belongs to later deployment work.

## License

AGPL-3.0; see [LICENSE](LICENSE). Contributions require DCO sign-off: commit with `git commit -s`.

-- Better Auth integration plus the project-specific session and PIN fields.
--
-- Better Auth owns users, sessions, accounts, and verifications. The columns
-- below mirror its core schema; the session/PIN fields cover device pairing and
-- household unlock behavior that Better Auth does not model itself.

-- User identity additions. email_verified supports Better Auth's verification
-- flow, image stores the provider profile picture, updated_at lets the adapter
-- track account changes, and kind separates person logins from the reserved
-- device user used by PIN sign-in.
alter table users
  add column email_verified boolean not null default false,
  add column image text null,
  add column updated_at timestamptz not null default now(),
  add column kind text not null default 'person' check (kind in ('person', 'device'));

-- Session additions. Better Auth needs an updated_at for its session lifecycle
-- and records the client ip and user agent for revocation and auditing. Personal
-- sessions are the common case and now default to that kind; the existing check
-- still permits device sessions.
alter table sessions
  add column updated_at timestamptz not null default now(),
  add column ip_address text null,
  add column user_agent text null,
  alter column kind set default 'personal';

-- Household PIN unlock. A null hash means the household has not configured a
-- PIN; the value is stored as a hash, never as the raw PIN.
alter table households
  add column pin_hash text null;

-- OAuth and credential accounts linked to a user. A user can have several
-- providers, so the unique key is the provider's account id scoped by provider.
-- Tokens are nullable because credential accounts store only a password.
create table accounts (
  id text primary key,
  account_id text not null,
  provider_id text not null,
  user_id uuid not null references users (id) on delete cascade,
  access_token text null,
  refresh_token text null,
  id_token text null,
  access_token_expires_at timestamptz null,
  refresh_token_expires_at timestamptz null,
  scope text null,
  password text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index accounts_provider_account_key on accounts (provider_id, account_id);
create index accounts_user_id_idx on accounts (user_id);

-- Short-lived verification values (email verification, password reset, and
-- similar challenges). The identifier scopes the lookup and expires_at makes
-- stale tokens fail closed.
create table verifications (
  id text primary key,
  identifier text not null,
  value text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index verifications_identifier_idx on verifications (identifier);

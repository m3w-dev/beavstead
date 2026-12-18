-- Beavstead core schema.
-- Applied by the migration runner; this file must be idempotent only in the
-- sense that the runner records applied migrations. It does not use IF NOT
-- EXISTS for tables: a re-run is a runner bug, not something to paper over.

-- Exactly one household per deployment. The unique index on a constant
-- expression makes a second row a constraint violation rather than a
-- convention.
create table households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create unique index households_single on households ((true));

create table users (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households (id) on delete cascade,
  email text not null,
  display_name text not null,
  role text not null check (role in ('admin', 'member', 'limited')),
  created_at timestamptz not null default now()
);

create unique index users_household_email_key on users (household_id, lower(email));

create table sessions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households (id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  token_hash text not null,
  kind text not null check (kind in ('device', 'personal')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz null
);

create unique index sessions_token_hash_key on sessions (token_hash);
create index sessions_user_id_idx on sessions (user_id);

create table invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households (id) on delete cascade,
  email text not null,
  role text not null check (role in ('admin', 'member', 'limited')),
  token_hash text not null,
  invited_by uuid null references users (id) on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz null,
  created_at timestamptz not null default now()
);

create unique index invites_token_hash_key on invites (token_hash);
create index invites_household_email_idx on invites (household_id, lower(email));

create table mod_installations (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households (id) on delete cascade,
  mod_id text not null,
  version text not null,
  enabled boolean not null default true,
  manifest jsonb not null default '{}'::jsonb,
  installed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index mod_installations_household_mod_key on mod_installations (household_id, mod_id);

create table mod_grants (
  id uuid primary key default gen_random_uuid(),
  installation_id uuid not null references mod_installations (id) on delete cascade,
  capability text not null,
  granted boolean not null default true,
  created_at timestamptz not null default now()
);

create unique index mod_grants_installation_capability_key on mod_grants (installation_id, capability);

create table secrets (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households (id) on delete cascade,
  mod_id text not null,
  name text not null,
  ciphertext bytea not null,
  key_version integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index secrets_household_mod_name_key on secrets (household_id, mod_id, name);

create table jobs (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references households (id) on delete cascade,
  mod_id text not null,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  run_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  idempotency_key text null,
  locked_at timestamptz null,
  locked_by text null,
  last_error text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index jobs_status_run_at_idx on jobs (status, run_at);
create unique index jobs_mod_idempotency_key_idx on jobs (mod_id, idempotency_key) where idempotency_key is not null;

-- actor_subject deliberately has no foreign key: audit rows must survive
-- deletion of the user that produced them.
create table audit_log (
  id bigserial primary key,
  household_id uuid not null references households (id) on delete cascade,
  actor_subject uuid null,
  action text not null,
  entity_type text not null,
  entity_id text null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index audit_log_household_created_at_idx on audit_log (household_id, created_at);

create table mod_migrations (
  mod_id text not null,
  name text not null,
  checksum text not null,
  applied_at timestamptz not null default now(),
  primary key (mod_id, name)
);

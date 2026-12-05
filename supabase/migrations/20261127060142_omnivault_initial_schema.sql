-- OmniVault — initial schema
--
-- Recorded from the live project `<project-ref>`, where it is applied as
-- version 20261127060142, name `omnivault_initial_schema`. It describes the
-- database as it actually exists, so this repository can rebuild it.
--
-- `profiles` holds the display fields only: the email address and the account
-- itself belong to `auth.users`, never to a table the browser can read. The other
-- five tables are the storage hub: provider connections, virtual folders, indexed
-- files, their version history and transfer jobs.
--
-- Every statement is guarded, so running this against the live project is a no-op.

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.profiles is
  'One row per authenticated user. id is the immutable Supabase Auth user id.';

-- ---------------------------------------------------------------------------
-- Storage hub: connections, folders, files, versions, transfer jobs
-- ---------------------------------------------------------------------------

create table if not exists public.storage_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null
    check (provider in ('google_drive', 'dropbox', 'onedrive', 'terabox', 's3', 'supabase_storage', 'other')),
  label text not null,
  account_email text,
  status text not null default 'pending'
    check (status in ('pending', 'connected', 'expired', 'error', 'disconnected')),
  provider_account_id text,
  storage_limit_bytes bigint
    check (storage_limit_bytes is null or storage_limit_bytes >= 0),
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint storage_connections_user_id_provider_provider_account_id_key
    unique (user_id, provider, provider_account_id)
);

comment on table public.storage_connections is
  'One row per linked storage provider account. No token or secret is stored in a client-readable column.';

create table if not exists public.vault_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  parent_id uuid references public.vault_folders (id) on delete set null,
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.vault_folders is
  'Virtual folder tree. parent_id is null for a root folder and always belongs to the same user.';

create table if not exists public.vault_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  connection_id uuid not null references public.storage_connections (id) on delete restrict,
  folder_id uuid references public.vault_folders (id) on delete set null,
  provider_file_id text not null,
  name text not null,
  mime_type text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  checksum text,
  parent_provider_id text,
  web_url text,
  is_deleted boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  indexed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint vault_files_connection_id_provider_file_id_key
    unique (connection_id, provider_file_id)
);

comment on table public.vault_files is
  'Index of a file that lives at a provider. The bytes stay at the provider; only metadata is stored here.';

create table if not exists public.file_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  file_id uuid not null references public.vault_files (id) on delete cascade,
  provider_version_id text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  checksum text,
  created_at timestamptz not null default now()
);

comment on table public.file_versions is
  'Append-only version history for a vault file, ordered by created_at.';

create table if not exists public.transfer_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source_connection_id uuid references public.storage_connections (id) on delete set null,
  destination_connection_id uuid references public.storage_connections (id) on delete set null,
  source_file_id uuid references public.vault_files (id) on delete set null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  bytes_total bigint check (bytes_total is null or bytes_total >= 0),
  bytes_transferred bigint not null default 0 check (bytes_transferred >= 0),
  error_message text,
  options jsonb not null default '{}'::jsonb,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.transfer_jobs is
  'A queued or running copy between two connections. options holds per-job settings.';

-- ---------------------------------------------------------------------------
-- Indexes (primary-key and unique indexes come from the constraints above)
-- ---------------------------------------------------------------------------

create index if not exists storage_connections_user_id_idx
  on public.storage_connections (user_id);

create index if not exists vault_folders_parent_id_idx
  on public.vault_folders (parent_id);

create index if not exists vault_folders_user_parent_idx
  on public.vault_folders (user_id, parent_id);

create index if not exists vault_files_connection_idx
  on public.vault_files (connection_id);

create index if not exists vault_files_folder_id_idx
  on public.vault_files (folder_id);

create index if not exists vault_files_user_folder_idx
  on public.vault_files (user_id, folder_id);

create index if not exists vault_files_user_updated_idx
  on public.vault_files (user_id, updated_at desc);

create index if not exists file_versions_file_created_idx
  on public.file_versions (file_id, created_at desc);

create index if not exists file_versions_user_id_idx
  on public.file_versions (user_id);

create index if not exists transfer_jobs_source_connection_idx
  on public.transfer_jobs (source_connection_id);

create index if not exists transfer_jobs_destination_connection_idx
  on public.transfer_jobs (destination_connection_id);

create index if not exists transfer_jobs_source_file_idx
  on public.transfer_jobs (source_file_id);

create index if not exists transfer_jobs_user_status_idx
  on public.transfer_jobs (user_id, status);

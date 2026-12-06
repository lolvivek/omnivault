-- Unified storage: connections to the user's own Google Drive, Dropbox and
-- OneDrive.
--
-- No file bytes are stored here. `storage_connections` holds an AES-GCM
-- encrypted OAuth token bundle (encrypted by the Worker, never by SQL), the
-- account identity and the provider's own sync cursor.
-- `storage_file_index` holds only the metadata the explorer needs to search
-- across providers. `storage_transfers` is the copy/move history.
--
-- Every table is own-row: RLS is on, the only policies are `user_id = auth.uid()`
-- and `anon` has no privilege at all.

-- ---------------------------------------------------------------------------
-- Connections
-- ---------------------------------------------------------------------------

-- The first migration created an older, unused `storage_connections` table
-- (label / provider_account_id / storage_limit_bytes). `create table if not
-- exists` below would silently keep that shape, and every query in this engine
-- would then fail with "column ... does not exist" — reporting the tables as
-- missing on a database where the migration ran. Move the legacy table aside,
-- keeping any rows, so the table this engine expects can be created.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'storage_connections'
      and column_name = 'label'
  ) and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'storage_connections'
      and column_name = 'account_id'
  ) then
    alter table public.storage_connections rename to storage_connections_legacy;
  end if;
end
$$;

create table if not exists public.storage_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('google-drive', 'dropbox', 'onedrive')),
  account_id text not null check (char_length(account_id) between 1 and 400),
  account_email text check (account_email is null or char_length(account_email) <= 320),
  account_name text check (account_name is null or char_length(account_name) <= 320),
  -- `v1.<iv>.<ciphertext>` from worker/key-vault.ts. Never a plaintext token.
  token_ciphertext text not null check (char_length(token_ciphertext) <= 12000),
  status text not null default 'connected' check (
    status in ('connected', 'syncing', 'expired', 'error')
  ),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  last_synced_at timestamptz,
  sync_cursor text check (sync_cursor is null or char_length(sync_cursor) <= 8000),
  used_bytes bigint check (used_bytes is null or used_bytes >= 0),
  total_bytes bigint check (total_bytes is null or total_bytes >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider, account_id)
);

create index if not exists storage_connections_user_idx
  on public.storage_connections (user_id, created_at asc);

alter table public.storage_connections enable row level security;

drop policy if exists storage_connections_select_own on public.storage_connections;
create policy storage_connections_select_own on public.storage_connections
  for select to authenticated using (user_id = auth.uid());

drop policy if exists storage_connections_insert_own on public.storage_connections;
create policy storage_connections_insert_own on public.storage_connections
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists storage_connections_update_own on public.storage_connections;
create policy storage_connections_update_own on public.storage_connections
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists storage_connections_delete_own on public.storage_connections;
create policy storage_connections_delete_own on public.storage_connections
  for delete to authenticated using (user_id = auth.uid());

revoke all on public.storage_connections from anon;
grant select, insert, update, delete on public.storage_connections to authenticated;

drop trigger if exists storage_connections_set_updated_at on public.storage_connections;
create trigger storage_connections_set_updated_at
  before update on public.storage_connections
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Metadata index
-- ---------------------------------------------------------------------------

create table if not exists public.storage_file_index (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  connection_id uuid not null references public.storage_connections (id) on delete cascade,
  provider text not null check (provider in ('google-drive', 'dropbox', 'onedrive')),
  -- The provider's own identifier; Dropbox entries use their lower-cased path.
  provider_file_id text not null check (char_length(provider_file_id) between 1 and 2048),
  name text not null check (char_length(name) between 1 and 400),
  mime_type text check (mime_type is null or char_length(mime_type) <= 200),
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  is_folder boolean not null default false,
  parent_id text check (parent_id is null or char_length(parent_id) <= 2048),
  modified_at timestamptz,
  indexed_at timestamptz not null default now(),
  unique (connection_id, provider_file_id)
);

create index if not exists storage_file_index_user_modified_idx
  on public.storage_file_index (user_id, modified_at desc);

create index if not exists storage_file_index_connection_idx
  on public.storage_file_index (connection_id);

create index if not exists storage_file_index_user_name_idx
  on public.storage_file_index (user_id, lower(name));

alter table public.storage_file_index enable row level security;

drop policy if exists storage_file_index_select_own on public.storage_file_index;
create policy storage_file_index_select_own on public.storage_file_index
  for select to authenticated using (user_id = auth.uid());

drop policy if exists storage_file_index_insert_own on public.storage_file_index;
create policy storage_file_index_insert_own on public.storage_file_index
  for insert to authenticated with check (
    user_id = auth.uid()
    and exists (
      select 1 from public.storage_connections c
      where c.id = connection_id and c.user_id = auth.uid()
    )
  );

drop policy if exists storage_file_index_update_own on public.storage_file_index;
create policy storage_file_index_update_own on public.storage_file_index
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists storage_file_index_delete_own on public.storage_file_index;
create policy storage_file_index_delete_own on public.storage_file_index
  for delete to authenticated using (user_id = auth.uid());

revoke all on public.storage_file_index from anon;
grant select, insert, update, delete on public.storage_file_index to authenticated;

-- ---------------------------------------------------------------------------
-- Transfers
-- ---------------------------------------------------------------------------

create table if not exists public.storage_transfers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source_account_id uuid not null references public.storage_connections (id) on delete cascade,
  destination_account_id uuid not null references public.storage_connections (id) on delete cascade,
  source_file_id text not null check (char_length(source_file_id) between 1 and 2048),
  file_name text not null check (char_length(file_name) between 1 and 400),
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  mode text not null default 'copy' check (mode in ('copy', 'move')),
  status text not null default 'queued' check (
    status in ('queued', 'running', 'verifying', 'completed', 'failed', 'cancelled')
  ),
  progress smallint not null default 0 check (progress between 0 and 100),
  destination_file_id text check (destination_file_id is null or char_length(destination_file_id) <= 2048),
  error text check (error is null or char_length(error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists storage_transfers_user_created_idx
  on public.storage_transfers (user_id, created_at desc);

alter table public.storage_transfers enable row level security;

drop policy if exists storage_transfers_select_own on public.storage_transfers;
create policy storage_transfers_select_own on public.storage_transfers
  for select to authenticated using (user_id = auth.uid());

drop policy if exists storage_transfers_insert_own on public.storage_transfers;
create policy storage_transfers_insert_own on public.storage_transfers
  for insert to authenticated with check (
    user_id = auth.uid()
    and exists (
      select 1 from public.storage_connections c
      where c.id = source_account_id and c.user_id = auth.uid()
    )
    and exists (
      select 1 from public.storage_connections c
      where c.id = destination_account_id and c.user_id = auth.uid()
    )
  );

drop policy if exists storage_transfers_update_own on public.storage_transfers;
create policy storage_transfers_update_own on public.storage_transfers
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists storage_transfers_delete_own on public.storage_transfers;
create policy storage_transfers_delete_own on public.storage_transfers
  for delete to authenticated using (user_id = auth.uid());

revoke all on public.storage_transfers from anon;
grant select, insert, update, delete on public.storage_transfers to authenticated;

drop trigger if exists storage_transfers_set_updated_at on public.storage_transfers;
create trigger storage_transfers_set_updated_at
  before update on public.storage_transfers
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- OAuth attempts (PKCE verifier + single-use state)
-- ---------------------------------------------------------------------------

create table if not exists public.storage_oauth_states (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('google-drive', 'dropbox', 'onedrive')),
  -- The state itself is signed and holds the user id; only its hash is stored,
  -- so a database read cannot be replayed as a sign-in link.
  state_hash text not null unique check (char_length(state_hash) between 32 and 128),
  code_verifier text not null check (char_length(code_verifier) between 43 and 128),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists storage_oauth_states_expiry_idx
  on public.storage_oauth_states (expires_at);

alter table public.storage_oauth_states enable row level security;

drop policy if exists storage_oauth_states_select_own on public.storage_oauth_states;
create policy storage_oauth_states_select_own on public.storage_oauth_states
  for select to authenticated using (user_id = auth.uid());

drop policy if exists storage_oauth_states_insert_own on public.storage_oauth_states;
create policy storage_oauth_states_insert_own on public.storage_oauth_states
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists storage_oauth_states_delete_own on public.storage_oauth_states;
create policy storage_oauth_states_delete_own on public.storage_oauth_states
  for delete to authenticated using (user_id = auth.uid());

revoke all on public.storage_oauth_states from anon;
grant select, insert, delete on public.storage_oauth_states to authenticated;

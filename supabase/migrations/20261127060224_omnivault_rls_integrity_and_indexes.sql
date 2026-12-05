-- OmniVault — Row Level Security
--
-- Recorded from the live project `<project-ref>`, where it is applied as
-- version 20261127060224, name `omnivault_rls_integrity_and_indexes`.
--
-- Every table is user-owned, so every policy is the same shape: the caller sees
-- and changes only rows whose `user_id` (or, for `profiles`, `id`) equals
-- `auth.uid()`. Insert and update checks also prove ownership of every referenced
-- row, so a row can never be attached to another account's folder, file or
-- connection.
--
-- `anon` keeps no access: every policy is `to authenticated`, and no policy
-- exists for `anon`. Supabase's default table grants stay in place; the policies
-- are the barrier, which is the convention this project uses.
--
-- Safe to re-run: each policy is dropped before it is created.

alter table public.profiles enable row level security;
alter table public.storage_connections enable row level security;
alter table public.vault_folders enable row level security;
alter table public.vault_files enable row level security;
alter table public.file_versions enable row level security;
alter table public.transfer_jobs enable row level security;

-- ---------------------------------------------------------------------------
-- profiles — one row per user, keyed by the auth user id
-- ---------------------------------------------------------------------------

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (auth.uid() = id);

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles
  for insert to authenticated
  with check (auth.uid() = id);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- ---------------------------------------------------------------------------
-- storage_connections
-- ---------------------------------------------------------------------------

drop policy if exists connections_select_own on public.storage_connections;
create policy connections_select_own on public.storage_connections
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists connections_insert_own on public.storage_connections;
create policy connections_insert_own on public.storage_connections
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists connections_update_own on public.storage_connections;
create policy connections_update_own on public.storage_connections
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists connections_delete_own on public.storage_connections;
create policy connections_delete_own on public.storage_connections
  for delete to authenticated
  using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- vault_folders — a parent folder must belong to the same user
-- ---------------------------------------------------------------------------

drop policy if exists folders_select_own on public.vault_folders;
create policy folders_select_own on public.vault_folders
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists folders_insert_own on public.vault_folders;
create policy folders_insert_own on public.vault_folders
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and (
      parent_id is null
      or exists (
        select 1 from public.vault_folders parent
        where parent.id = vault_folders.parent_id
          and parent.user_id = auth.uid()
      )
    )
  );

drop policy if exists folders_update_own on public.vault_folders;
create policy folders_update_own on public.vault_folders
  for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      parent_id is null
      or exists (
        select 1 from public.vault_folders parent
        where parent.id = vault_folders.parent_id
          and parent.user_id = auth.uid()
      )
    )
  );

drop policy if exists folders_delete_own on public.vault_folders;
create policy folders_delete_own on public.vault_folders
  for delete to authenticated
  using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- vault_files — the connection and the folder must belong to the same user
-- ---------------------------------------------------------------------------

drop policy if exists files_select_own on public.vault_files;
create policy files_select_own on public.vault_files
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists files_insert_own on public.vault_files;
create policy files_insert_own on public.vault_files
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.storage_connections c
      where c.id = vault_files.connection_id
        and c.user_id = auth.uid()
    )
    and (
      folder_id is null
      or exists (
        select 1 from public.vault_folders f
        where f.id = vault_files.folder_id
          and f.user_id = auth.uid()
      )
    )
  );

drop policy if exists files_update_own on public.vault_files;
create policy files_update_own on public.vault_files
  for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.storage_connections c
      where c.id = vault_files.connection_id
        and c.user_id = auth.uid()
    )
    and (
      folder_id is null
      or exists (
        select 1 from public.vault_folders f
        where f.id = vault_files.folder_id
          and f.user_id = auth.uid()
      )
    )
  );

drop policy if exists files_delete_own on public.vault_files;
create policy files_delete_own on public.vault_files
  for delete to authenticated
  using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- file_versions — append-only, so there is no update policy
-- ---------------------------------------------------------------------------

drop policy if exists versions_select_own on public.file_versions;
create policy versions_select_own on public.file_versions
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists versions_insert_own on public.file_versions;
create policy versions_insert_own on public.file_versions
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.vault_files f
      where f.id = file_versions.file_id
        and f.user_id = auth.uid()
    )
  );

drop policy if exists versions_delete_own on public.file_versions;
create policy versions_delete_own on public.file_versions
  for delete to authenticated
  using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- transfer_jobs — every referenced connection or file must belong to the user
-- ---------------------------------------------------------------------------

drop policy if exists jobs_select_own on public.transfer_jobs;
create policy jobs_select_own on public.transfer_jobs
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists jobs_insert_own on public.transfer_jobs;
create policy jobs_insert_own on public.transfer_jobs
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and (
      source_connection_id is null
      or exists (
        select 1 from public.storage_connections c
        where c.id = transfer_jobs.source_connection_id
          and c.user_id = auth.uid()
      )
    )
    and (
      destination_connection_id is null
      or exists (
        select 1 from public.storage_connections c
        where c.id = transfer_jobs.destination_connection_id
          and c.user_id = auth.uid()
      )
    )
    and (
      source_file_id is null
      or exists (
        select 1 from public.vault_files f
        where f.id = transfer_jobs.source_file_id
          and f.user_id = auth.uid()
      )
    )
  );

drop policy if exists jobs_update_own on public.transfer_jobs;
create policy jobs_update_own on public.transfer_jobs
  for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      source_connection_id is null
      or exists (
        select 1 from public.storage_connections c
        where c.id = transfer_jobs.source_connection_id
          and c.user_id = auth.uid()
      )
    )
    and (
      destination_connection_id is null
      or exists (
        select 1 from public.storage_connections c
        where c.id = transfer_jobs.destination_connection_id
          and c.user_id = auth.uid()
      )
    )
    and (
      source_file_id is null
      or exists (
        select 1 from public.vault_files f
        where f.id = transfer_jobs.source_file_id
          and f.user_id = auth.uid()
      )
    )
  );

drop policy if exists jobs_delete_own on public.transfer_jobs;
create policy jobs_delete_own on public.transfer_jobs
  for delete to authenticated
  using (auth.uid() = user_id);

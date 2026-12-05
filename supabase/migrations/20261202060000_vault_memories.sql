-- OmniVault — assistant memory
--
-- One row per file the user connected from their own storage. The text is a
-- snapshot taken when the link was added: the provider is not called again on
-- every reply, so a reply never waits on an external service.
--
-- The bytes stay at the provider. Nothing here is readable by another account:
-- every policy is `to authenticated` and requires `auth.uid() = user_id`.

create table if not exists public.vault_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null
    check (source in ('google_drive', 'dropbox')),
  name text not null,
  source_url text not null,
  preview text not null default '',
  content text not null,
  char_count integer not null check (char_count > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint vault_memories_user_id_source_url_key unique (user_id, source_url)
);

comment on table public.vault_memories is
  'Text snapshot of one storage file, used as assistant memory. One row per user and source link.';

comment on column public.vault_memories.content is
  'Extracted plain text, capped by the Worker before it is stored. Never returned whole to the browser.';

create index if not exists vault_memories_user_created_idx
  on public.vault_memories (user_id, created_at desc);

alter table public.vault_memories enable row level security;

drop policy if exists memories_select_own on public.vault_memories;
create policy memories_select_own on public.vault_memories
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists memories_insert_own on public.vault_memories;
create policy memories_insert_own on public.vault_memories
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists memories_update_own on public.vault_memories;
create policy memories_update_own on public.vault_memories
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists memories_delete_own on public.vault_memories;
create policy memories_delete_own on public.vault_memories
  for delete to authenticated
  using (auth.uid() = user_id);

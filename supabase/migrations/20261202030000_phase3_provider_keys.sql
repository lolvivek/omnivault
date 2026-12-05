-- OmniVault — Phase 3: a user's own model provider key
--
-- One row per account: the provider, the model and the key, encrypted with the
-- server-only AI_KEY_ENCRYPTION_SECRET before it is written here. The API never
-- returns the key or its ciphertext, only the last four characters as a hint.
-- Every statement is guarded, so the file is safe to re-run.

create table if not exists public.user_ai_keys (
  user_id uuid primary key references auth.users (id) on delete cascade,
  provider text not null check (provider in ('freebuff', 'openai', 'openrouter')),
  model text not null check (char_length(model) between 1 and 120),
  key_ciphertext text not null check (char_length(key_ciphertext) between 1 and 4000),
  key_hint text not null default '' check (char_length(key_hint) <= 8),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.user_ai_keys is
  'The caller''s own model provider key. key_ciphertext is AES-GCM encrypted on the server and is never returned by the API.';

alter table public.user_ai_keys enable row level security;

drop policy if exists user_ai_keys_select_own on public.user_ai_keys;
create policy user_ai_keys_select_own on public.user_ai_keys
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists user_ai_keys_insert_own on public.user_ai_keys;
create policy user_ai_keys_insert_own on public.user_ai_keys
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists user_ai_keys_update_own on public.user_ai_keys;
create policy user_ai_keys_update_own on public.user_ai_keys
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists user_ai_keys_delete_own on public.user_ai_keys;
create policy user_ai_keys_delete_own on public.user_ai_keys
  for delete to authenticated
  using (auth.uid() = user_id);

drop trigger if exists user_ai_keys_set_updated_at on public.user_ai_keys;
create trigger user_ai_keys_set_updated_at
  before update on public.user_ai_keys
  for each row execute function public.set_updated_at();

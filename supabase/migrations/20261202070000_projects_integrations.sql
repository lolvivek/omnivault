-- OmniVault — Projects, scoped chat instructions and the Kaggle quota connector.
-- Credentials are encrypted by the Worker; only their ciphertext is stored here.

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  instructions text not null default '' check (char_length(instructions) <= 12000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists projects_user_updated_idx
  on public.projects (user_id, updated_at desc);

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
  before update on public.projects
  for each row execute function public.set_updated_at();

alter table public.projects enable row level security;

drop policy if exists projects_select_own on public.projects;
create policy projects_select_own on public.projects
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists projects_insert_own on public.projects;
create policy projects_insert_own on public.projects
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists projects_update_own on public.projects;
create policy projects_update_own on public.projects
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists projects_delete_own on public.projects;
create policy projects_delete_own on public.projects
  for delete to authenticated using (auth.uid() = user_id);

grant select, insert, update, delete on public.projects to authenticated;
revoke all on public.projects from anon;

alter table public.chat_threads
  add column if not exists project_id uuid references public.projects (id) on delete set null;

drop policy if exists chat_threads_insert_own on public.chat_threads;
create policy chat_threads_insert_own on public.chat_threads
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and (
      project_id is null
      or exists (
        select 1 from public.projects project
        where project.id = chat_threads.project_id
          and project.user_id = auth.uid()
      )
    )
  );

drop policy if exists chat_threads_update_own on public.chat_threads;
create policy chat_threads_update_own on public.chat_threads
  for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      project_id is null
      or exists (
        select 1 from public.projects project
        where project.id = chat_threads.project_id
          and project.user_id = auth.uid()
      )
    )
  );

create table if not exists public.user_kaggle_connections (
  user_id uuid primary key references auth.users (id) on delete cascade,
  api_token_ciphertext text not null check (char_length(api_token_ciphertext) between 1 and 6000),
  token_hint text not null default '' check (char_length(token_hint) <= 8),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists user_kaggle_connections_set_updated_at on public.user_kaggle_connections;
create trigger user_kaggle_connections_set_updated_at
  before update on public.user_kaggle_connections
  for each row execute function public.set_updated_at();

alter table public.user_kaggle_connections enable row level security;

drop policy if exists user_kaggle_connections_select_own on public.user_kaggle_connections;
create policy user_kaggle_connections_select_own on public.user_kaggle_connections
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists user_kaggle_connections_insert_own on public.user_kaggle_connections;
create policy user_kaggle_connections_insert_own on public.user_kaggle_connections
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists user_kaggle_connections_update_own on public.user_kaggle_connections;
create policy user_kaggle_connections_update_own on public.user_kaggle_connections
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists user_kaggle_connections_delete_own on public.user_kaggle_connections;
create policy user_kaggle_connections_delete_own on public.user_kaggle_connections
  for delete to authenticated using (auth.uid() = user_id);

grant select, insert, update, delete on public.user_kaggle_connections to authenticated;
revoke all on public.user_kaggle_connections from anon;

comment on table public.projects is
  'User-owned chat projects. Instructions are attached to threads in the project and included in assistant prompts.';
comment on table public.user_kaggle_connections is
  'Encrypted Kaggle API token used only by the Worker to read the account accelerator quota.';

-- OmniVault — Phase 1: profile creation, updated_at upkeep and user settings
--
-- The live project has the initial schema but three gaps this file closes:
--
--   1. `public.user_settings` does not exist, so `/api/settings` has no table.
--   2. No public table maintains `updated_at`: the column defaults to now() but
--      is never refreshed on update.
--   3. Nothing creates a `profiles` row at sign-in, so a signed-in user has no
--      profile row at all.
--
-- The live `profiles` table keeps `display_name`; the email address and the
-- account itself stay in `auth.users`. Every statement is guarded and safe to
-- re-run.

-- ---------------------------------------------------------------------------
-- 1. Preferences
-- ---------------------------------------------------------------------------

create table if not exists public.user_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  theme text not null default 'system'
    check (theme in ('system', 'light', 'dark')),
  locale text not null default 'en'
    check (char_length(locale) between 2 and 64),
  timezone text not null default 'UTC'
    check (char_length(timezone) between 2 and 64),
  default_upload_privacy text not null default 'private'
    check (default_upload_privacy in ('private', 'unlisted')),
  notify_on_upload boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.user_settings is
  'Per-user preferences. One row per profile, created together with the profile row.';

-- ---------------------------------------------------------------------------
-- 2. updated_at upkeep
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists user_settings_set_updated_at on public.user_settings;
create trigger user_settings_set_updated_at
  before update on public.user_settings
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Profile creation
--
-- Runs inside the database, on the trusted side of the boundary: the browser
-- never sends a user id. Repeated sign-ins refresh the provider-owned fields
-- only; a name or avatar the user edited is preserved.
-- ---------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    nullif(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'), ''),
    nullif(coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture'), '')
  )
  on conflict (id) do update
    set display_name = coalesce(public.profiles.display_name, excluded.display_name),
        avatar_url = coalesce(public.profiles.avatar_url, excluded.avatar_url);

  insert into public.user_settings (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert or update of email, raw_user_meta_data on auth.users
  for each row execute function public.handle_new_user();

-- Backfill users that signed in before this migration ran.
insert into public.profiles (id, display_name, avatar_url)
select
  u.id,
  nullif(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'), ''),
  nullif(coalesce(u.raw_user_meta_data ->> 'avatar_url', u.raw_user_meta_data ->> 'picture'), '')
from auth.users u
on conflict (id) do nothing;

insert into public.user_settings (user_id)
select p.id from public.profiles p
on conflict (user_id) do nothing;

-- ---------------------------------------------------------------------------
-- 4. Row Level Security for the new table
--
-- Same shape as the rest of the schema: own rows only, `authenticated` only.
-- ---------------------------------------------------------------------------

alter table public.user_settings enable row level security;

drop policy if exists user_settings_select_own on public.user_settings;
create policy user_settings_select_own on public.user_settings
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists user_settings_insert_own on public.user_settings;
create policy user_settings_insert_own on public.user_settings
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists user_settings_update_own on public.user_settings;
create policy user_settings_update_own on public.user_settings
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Trigger functions run as triggers, never as RPC. Supabase's default privileges
-- grant execute explicitly to anon/authenticated, so `from public` alone is not
-- enough: revoke those explicitly granted privileges as well.
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;

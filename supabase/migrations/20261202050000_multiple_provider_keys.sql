-- OmniVault — Phase 6: several model keys per account
--
-- A key used to be one row per account. Each account can now keep a list:
-- every key gets its own id, and at most one is active (the one replies use).
-- Guarded, so the file is safe to re-run.

alter table public.user_ai_keys
  add column if not exists id uuid;

update public.user_ai_keys
  set id = gen_random_uuid()
  where id is null;

alter table public.user_ai_keys
  alter column id set default gen_random_uuid();

alter table public.user_ai_keys
  alter column id set not null;

-- Swap the single-row primary key for one per key. The old key was on user_id.
do $$
begin
  if exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_ai_keys'::regclass
      and contype = 'p'
      and pg_get_constraintdef(oid) like '%(user_id)%'
  ) then
    alter table public.user_ai_keys drop constraint user_ai_keys_pkey;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_ai_keys'::regclass
      and contype = 'p'
  ) then
    alter table public.user_ai_keys add primary key (id);
  end if;
end
$$;

alter table public.user_ai_keys
  add column if not exists is_active boolean not null default false;

-- One active key per account.
create unique index if not exists user_ai_keys_one_active_idx
  on public.user_ai_keys (user_id)
  where is_active;

create index if not exists user_ai_keys_user_updated_idx
  on public.user_ai_keys (user_id, updated_at desc);

-- ---------------------------------------------------------------------------
-- Storage connections: one row per connected storage, used as assistant memory.
-- The table already exists; this only records which service is which.
-- ---------------------------------------------------------------------------

comment on table public.storage_connections is
  'A storage service the user connected. status starts as pending until its OAuth handshake is implemented.';

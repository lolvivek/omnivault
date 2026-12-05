-- OmniVault — Phase 2: chat threads, messages and attachments
--
-- The assistant conversation is user-owned data like everything else in this
-- schema: one row per user, own-row RLS, no `anon` access. Attachment bytes live
-- in the private Storage bucket `chat-attachments`; only the object path is kept
-- in the database, and the bucket is scoped to the caller's user id.
--
-- Every statement is guarded, so the file is safe to re-run.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

create table if not exists public.chat_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null default 'New chat'
    check (char_length(title) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.chat_threads is
  'One conversation with the assistant. updated_at is bumped by its messages so the rail sorts by activity.';

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  thread_id uuid not null references public.chat_threads (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '',
  model text,
  created_at timestamptz not null default now()
);

comment on table public.chat_messages is
  'A single turn. role is the speaker; model records which model produced an assistant turn.';

create table if not exists public.chat_attachments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  message_id uuid not null references public.chat_messages (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  storage_path text not null,
  created_at timestamptz not null default now()
);

comment on table public.chat_attachments is
  'Metadata for a file the user attached to a message. The bytes stay in the private chat-attachments bucket.';

-- ---------------------------------------------------------------------------
-- 2. Indexes
-- ---------------------------------------------------------------------------

create index if not exists chat_threads_user_updated_idx
  on public.chat_threads (user_id, updated_at desc);

create index if not exists chat_messages_thread_created_idx
  on public.chat_messages (thread_id, created_at);

create index if not exists chat_messages_user_idx
  on public.chat_messages (user_id);

create index if not exists chat_attachments_message_idx
  on public.chat_attachments (message_id);

create index if not exists chat_attachments_user_idx
  on public.chat_attachments (user_id);

-- ---------------------------------------------------------------------------
-- 3. updated_at upkeep and activity ordering
-- ---------------------------------------------------------------------------

drop trigger if exists chat_threads_set_updated_at on public.chat_threads;
create trigger chat_threads_set_updated_at
  before update on public.chat_threads
  for each row execute function public.set_updated_at();

drop trigger if exists chat_threads_touch_on_message on public.chat_threads;
drop function if exists public.touch_chat_thread();
create function public.touch_chat_thread()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  update public.chat_threads
    set updated_at = now()
    where id = new.thread_id
      and user_id = new.user_id;
  return new;
end;
$$;

create trigger chat_threads_touch_on_message
  after insert on public.chat_messages
  for each row execute function public.touch_chat_thread();

revoke all on function public.touch_chat_thread() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Row Level Security
--
-- Same shape as the rest of the schema: `authenticated` only, own rows only,
-- and insert checks prove ownership of the referenced thread or message.
-- ---------------------------------------------------------------------------

alter table public.chat_threads enable row level security;

drop policy if exists chat_threads_select_own on public.chat_threads;
create policy chat_threads_select_own on public.chat_threads
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists chat_threads_insert_own on public.chat_threads;
create policy chat_threads_insert_own on public.chat_threads
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists chat_threads_update_own on public.chat_threads;
create policy chat_threads_update_own on public.chat_threads
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists chat_threads_delete_own on public.chat_threads;
create policy chat_threads_delete_own on public.chat_threads
  for delete to authenticated
  using (auth.uid() = user_id);

alter table public.chat_messages enable row level security;

drop policy if exists chat_messages_select_own on public.chat_messages;
create policy chat_messages_select_own on public.chat_messages
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists chat_messages_insert_own on public.chat_messages;
create policy chat_messages_insert_own on public.chat_messages
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.chat_threads thread
      where thread.id = chat_messages.thread_id
        and thread.user_id = auth.uid()
    )
  );

drop policy if exists chat_messages_delete_own on public.chat_messages;
create policy chat_messages_delete_own on public.chat_messages
  for delete to authenticated
  using (auth.uid() = user_id);

alter table public.chat_attachments enable row level security;

drop policy if exists chat_attachments_select_own on public.chat_attachments;
create policy chat_attachments_select_own on public.chat_attachments
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists chat_attachments_insert_own on public.chat_attachments;
create policy chat_attachments_insert_own on public.chat_attachments
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.chat_messages message
      where message.id = chat_attachments.message_id
        and message.user_id = auth.uid()
    )
  );

drop policy if exists chat_attachments_delete_own on public.chat_attachments;
create policy chat_attachments_delete_own on public.chat_attachments
  for delete to authenticated
  using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- 5. Storage bucket
--
-- Private. An object may only be read or written by the account whose id is the
-- first folder of its path: `<user_id>/<upload id>/<file name>`.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit)
values ('chat-attachments', 'chat-attachments', false, 5242880)
on conflict (id) do nothing;

drop policy if exists chat_attachments_objects_select on storage.objects;
create policy chat_attachments_objects_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists chat_attachments_objects_insert on storage.objects;
create policy chat_attachments_objects_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists chat_attachments_objects_delete on storage.objects;
create policy chat_attachments_objects_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'chat-attachments'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Agent mode, durable task state, structured memory and in-app notifications.
--
-- Every table here is user-owned: RLS is on, the only policies are own-row, and
-- `anon` has no privilege at all. The Worker calls PostgREST with the caller's
-- access token, so these policies are the real boundary.

-- ---------------------------------------------------------------------------
-- Structured memory (alongside the existing file snapshots in vault_memories)
-- ---------------------------------------------------------------------------

create table if not exists public.assistant_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  category text not null default 'fact' check (
    category in ('preference', 'person', 'project', 'goal', 'instruction', 'conversation', 'fact', 'workflow')
  ),
  title text not null check (char_length(title) between 1 and 160),
  body text not null check (char_length(body) between 1 and 4000),
  source text not null default 'manual' check (source in ('manual', 'conversation', 'tool')),
  source_thread_id uuid references public.chat_threads (id) on delete set null,
  project_id uuid references public.projects (id) on delete set null,
  importance smallint not null default 3 check (importance between 1 and 5),
  expires_at timestamptz,
  -- One account cannot store the same fact twice; re-saving refreshes it instead.
  content_hash text generated always as (md5(lower(title || ' ' || body))) stored,
  search tsvector generated always as (to_tsvector('english', title || ' ' || body)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists assistant_memories_user_hash_idx
  on public.assistant_memories (user_id, content_hash);

create index if not exists assistant_memories_user_updated_idx
  on public.assistant_memories (user_id, updated_at desc);

create index if not exists assistant_memories_search_idx
  on public.assistant_memories using gin (search);

create index if not exists assistant_memories_category_idx
  on public.assistant_memories (user_id, category);

alter table public.assistant_memories enable row level security;

drop policy if exists memories_select_own_structured on public.assistant_memories;
create policy memories_select_own_structured on public.assistant_memories
  for select to authenticated using (user_id = auth.uid());

drop policy if exists memories_insert_own_structured on public.assistant_memories;
create policy memories_insert_own_structured on public.assistant_memories
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists memories_update_own_structured on public.assistant_memories;
create policy memories_update_own_structured on public.assistant_memories
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists memories_delete_own_structured on public.assistant_memories;
create policy memories_delete_own_structured on public.assistant_memories
  for delete to authenticated using (user_id = auth.uid());

revoke all on public.assistant_memories from anon;
grant select, insert, update, delete on public.assistant_memories to authenticated;

drop trigger if exists assistant_memories_set_updated_at on public.assistant_memories;
create trigger assistant_memories_set_updated_at
  before update on public.assistant_memories
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Agent tasks: the durable state of a multi-step job
-- ---------------------------------------------------------------------------

create table if not exists public.agent_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  thread_id uuid references public.chat_threads (id) on delete set null,
  project_id uuid references public.projects (id) on delete set null,
  title text not null check (char_length(title) between 1 and 160),
  objective text not null check (char_length(objective) between 1 and 4000),
  mode text not null default 'agent' check (mode in ('agent', 'autonomous')),
  status text not null default 'queued' check (
    status in ('queued', 'running', 'awaiting_approval', 'paused', 'completed', 'failed', 'cancelled')
  ),
  permission_level smallint not null default 1 check (permission_level between 0 and 3),
  progress smallint not null default 0 check (progress between 0 and 100),
  current_step text,
  result text,
  error text,
  model text,
  step_count smallint not null default 0,
  plan jsonb not null default '[]'::jsonb,
  -- The tool call waiting for an approval decision, so a resumed task knows it.
  pending_call jsonb,
  cancel_requested boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create index if not exists agent_tasks_user_created_idx
  on public.agent_tasks (user_id, created_at desc);

create index if not exists agent_tasks_user_status_idx
  on public.agent_tasks (user_id, status);

alter table public.agent_tasks enable row level security;

drop policy if exists tasks_select_own on public.agent_tasks;
create policy tasks_select_own on public.agent_tasks
  for select to authenticated using (user_id = auth.uid());

drop policy if exists tasks_insert_own on public.agent_tasks;
create policy tasks_insert_own on public.agent_tasks
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists tasks_update_own on public.agent_tasks;
create policy tasks_update_own on public.agent_tasks
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists tasks_delete_own on public.agent_tasks;
create policy tasks_delete_own on public.agent_tasks
  for delete to authenticated using (user_id = auth.uid());

revoke all on public.agent_tasks from anon;
grant select, insert, update, delete on public.agent_tasks to authenticated;

drop trigger if exists agent_tasks_set_updated_at on public.agent_tasks;
create trigger agent_tasks_set_updated_at
  before update on public.agent_tasks
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Task events: the execution log, one append-only row per step
-- ---------------------------------------------------------------------------

create table if not exists public.agent_task_events (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.agent_tasks (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  seq integer not null check (seq >= 1),
  kind text not null check (
    kind in ('log', 'tool', 'tool_result', 'approval_request', 'approval_decision', 'status', 'result', 'error')
  ),
  message text not null check (char_length(message) between 1 and 4000),
  payload jsonb,
  created_at timestamptz not null default now()
);

create unique index if not exists agent_task_events_task_seq_idx
  on public.agent_task_events (task_id, seq);

create index if not exists agent_task_events_user_created_idx
  on public.agent_task_events (user_id, created_at desc);

alter table public.agent_task_events enable row level security;

drop policy if exists task_events_select_own on public.agent_task_events;
create policy task_events_select_own on public.agent_task_events
  for select to authenticated using (user_id = auth.uid());

drop policy if exists task_events_insert_own on public.agent_task_events;
create policy task_events_insert_own on public.agent_task_events
  for insert to authenticated with check (
    user_id = auth.uid()
    and exists (select 1 from public.agent_tasks t where t.id = task_id and t.user_id = auth.uid())
  );

drop policy if exists task_events_delete_own on public.agent_task_events;
create policy task_events_delete_own on public.agent_task_events
  for delete to authenticated using (user_id = auth.uid());

revoke all on public.agent_task_events from anon;
grant select, insert, delete on public.agent_task_events to authenticated;

-- ---------------------------------------------------------------------------
-- In-app notifications
-- ---------------------------------------------------------------------------

create table if not exists public.notification_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (
    kind in ('task_completed', 'task_failed', 'approval_required', 'code_run', 'file_created', 'mcp_lost', 'system')
  ),
  title text not null check (char_length(title) between 1 and 160),
  body text check (body is null or char_length(body) <= 2000),
  task_id uuid references public.agent_tasks (id) on delete set null,
  link text check (link is null or char_length(link) <= 300),
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists notification_events_user_created_idx
  on public.notification_events (user_id, created_at desc);

create index if not exists notification_events_unread_idx
  on public.notification_events (user_id, read_at);

alter table public.notification_events enable row level security;

drop policy if exists notifications_select_own on public.notification_events;
create policy notifications_select_own on public.notification_events
  for select to authenticated using (user_id = auth.uid());

drop policy if exists notifications_insert_own on public.notification_events;
create policy notifications_insert_own on public.notification_events
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists notifications_update_own on public.notification_events;
create policy notifications_update_own on public.notification_events
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists notifications_delete_own on public.notification_events;
create policy notifications_delete_own on public.notification_events
  for delete to authenticated using (user_id = auth.uid());

revoke all on public.notification_events from anon;
grant select, insert, update, delete on public.notification_events to authenticated;

-- ---------------------------------------------------------------------------
-- One switch on the existing settings row: pause memory collection
-- ---------------------------------------------------------------------------

alter table public.user_settings
  add column if not exists memory_paused boolean not null default false;

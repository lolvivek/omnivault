-- OmniVault — Claude and Gemini as first-class providers.
--
-- Phase 3 pinned the provider list to three built-ins (freebuff, openai,
-- openrouter); Phase 4 added the custom endpoint. Claude (Anthropic) and Gemini
-- (Google) are catalog entries now, so this column has to accept them or a key
-- the API accepts is rejected by the database.
--
-- The API still validates every value against shared/providers.ts, so the
-- constraint and the catalog must be changed together.

alter table public.user_ai_keys
  drop constraint if exists user_ai_keys_provider_check;

alter table public.user_ai_keys
  add constraint user_ai_keys_provider_check
  check (provider in ('freebuff', 'openai', 'anthropic', 'google', 'openrouter', 'custom'));

comment on column public.user_ai_keys.provider is
  'Which provider the key belongs to. anthropic is called through the Messages API; google, openai, freebuff, openrouter and custom through chat completions.';

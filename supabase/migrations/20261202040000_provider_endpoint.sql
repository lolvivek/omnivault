-- OmniVault — Phase 4: any OpenAI-compatible endpoint
--
-- A key no longer has to belong to one of the built-in providers: the custom
-- provider stores its own base URL. Built-in providers store theirs too, so a
-- reply does not depend on the catalog staying identical.
--
-- Guarded, so the file is safe to re-run.

alter table public.user_ai_keys
  add column if not exists base_url text;

alter table public.user_ai_keys
  drop constraint if exists user_ai_keys_provider_check;

alter table public.user_ai_keys
  add constraint user_ai_keys_provider_check
  check (provider in ('freebuff', 'openai', 'openrouter', 'custom'));

alter table public.user_ai_keys
  drop constraint if exists user_ai_keys_base_url_check;

alter table public.user_ai_keys
  add constraint user_ai_keys_base_url_check
  check (base_url is null or char_length(base_url) between 1 and 300);

comment on column public.user_ai_keys.base_url is
  'Base URL for this key. Empty/own URL for the custom provider; the catalog URL for the built-in ones.';

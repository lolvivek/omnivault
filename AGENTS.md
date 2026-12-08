# Working in OmniVault

OmniVault is a Vite/React single page app plus one Web-standard API handler
(`worker/app.ts`) that runs three ways: inside the Vite dev server, as a Vercel
edge function (`api/[...path].ts`), and as a bundled Worker
(`bun run build:worker`). Supabase provides auth, Postgres with Row Level
Security, and storage. No service-role key exists anywhere in this project: every
query carries the caller's own access token so RLS decides what is visible.

Read this before changing routing, providers, environment variables, or copy.
Each rule below names the check that fails when it is broken, so a mistake shows
up as a failing command instead of a production incident.

## Commands

```bash
bun run dev            # SPA and the real API on 127.0.0.1:5173
bun run typecheck      # tsc --noEmit
bun run lint           # eslint
bun run test           # vitest (worker and shared)
bun run build          # typecheck plus vite build
bun run build:worker   # esbuild bundle of worker/index.ts
bun run format         # prettier --write .
```

`bunx` is not on PATH here. Run a package binary directly, for example
`bun node_modules/vitest/vitest.mjs run <files>`. If `bun` is missing, use
`"$FREEBUFF_BUN"`.

## Rules and what enforces them

| Rule                                                                                                                                                             | Enforced by                                                                                                           | What you see when it is broken                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A new API path goes in the `ROUTES` table in `worker/app.ts`, once. That table decides both whether a path exists and which handler runs.                        | `worker/route-table.test.ts` compares the table with every `/api/...` literal the client modules request.             | Test failure listing the path and the client file.                                    |
| A model provider added to `shared/providers.ts` needs a migration that widens `user_ai_keys_provider_check`.                                                     | `shared/providers.test.ts` reads the newest CHECK constraint out of `supabase/migrations`.                            | Test failure naming the migration to add or the catalog entry to remove.              |
| A server environment variable is added to `ApiEnv` and `API_ENV_KEYS` in `worker/app.ts`. `readApiEnv` is the only reader, and both entry points call it.        | The typecheck: `API_ENV_KEYS_ARE_COMPLETE` refuses to compile.                                                        | `Type 'true' is not assignable to type '["Add this key to API_ENV_KEYS", "<NAME>"]'`. |
| Text files are LF in the repository and in the working tree.                                                                                                     | `.gitattributes` with `* text=auto eol=lf`.                                                                           | `git ls-files --eol` shows `w/crlf`, and `format:check` fails on files nobody edited. |
| A successful HTTP status is not a reply. A chat completion must be `text/event-stream` and must produce at least one delta before an assistant message is saved. | `worker/app.test.ts` with `providerMode: 'page'` and `'empty'`.                                                       | Test failure, plus an `error` event instead of a saved empty message.                 |
| A database failure reports its SQLSTATE and a sentence built from it, never "the database rejected the request".                                                 | `describePostgrestFailure` in `worker/services/supabase-rest.ts`, covered by `worker/services/supabase-rest.test.ts`. | Test failure on the mapped message.                                                   |
| A feature that reads a table reports `schemaReady: false` when the migration is missing, so the page can name the migration.                                     | `isMissingSchemaError` and the `schemaReady` field on the storage and notification routes.                            | The page shows the migration instruction instead of an empty list.                    |
| Pages and routes never receive a service-role key.                                                                                                               | `/api/health` reports `serviceRoleKeyUsed`, and `worker/storage/routes.test.ts` checks it.                            | Test failure, or the health payload changes.                                          |

## Where the pieces are

- `worker/app.ts`: the `ROUTES` table, request handling, chat streaming, and
  the routes that predate the `worker/routes/` modules.
- `worker/routes/`: task, memory, notification, and storage handlers.
- `worker/storage/`: the Drive, Dropbox, and OneDrive providers behind one
  interface. Provider-specific quirks stay in a provider module.
- `shared/`: types and catalogs used by both the browser and the worker. A list
  used on both sides belongs here, not copied into each side.
- `supabase/migrations/`: applied in filename order. A page that needs a new
  table fails loudly until its migration runs.
- `src/lib/api.ts`, `src/lib/chat.ts`, `src/lib/storage-engine.ts`: the client
  request layer. The route contract test reads these three files.

## Copy

Interface text names what happened and reports the number. No dash connectors
in prose, no bold label that restates its own value, and no generic error
message where the cause is known.

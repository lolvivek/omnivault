# OmniVault

**One workspace for all your cloud storage — and an assistant that can work across it.**

OmniVault connects the cloud storage you already have. Sign in, connect Google Drive, Dropbox and
OneDrive with a single click each, then browse, search, rename, move, copy and transfer every file
from one explorer. There is no storage to buy and no second copy of your files: OmniVault manages
them where they already live, in your own accounts.

The same account is also an AI workspace — your assistant, the model keys you connect, the memory
it may read, and the GPU hours you already own. Everything is stored in your own Supabase project,
so your conversations and file metadata stay yours.

![OmniVault](https://img.shields.io/badge/version-0.3.0-black) ![Runtime](https://img.shields.io/badge/runtime-Bun%201.3%2B-black) ![Storage](https://img.shields.io/badge/storage-Drive%20%C2%B7%20Dropbox%20%C2%B7%20OneDrive-black)

---

## How to use it

1. **Sign in with Google.** One account for the whole workspace.
2. **Open Storage, then Connect a provider.** Choose Google Drive, Dropbox or OneDrive, approve
   access on the provider's own screen, and you are returned to OmniVault. There is no API key to
   paste and nothing to configure.
3. **Browse.** Pick an account to walk its folders, or **All accounts** to search the synced
   metadata across every connection. Each row keeps its provider badge, because these are several
   independent accounts, not one filesystem.
4. **Manage files in place.** Rename, delete, create a folder, upload, download and search — the
   change lands in the provider itself.
5. **Move between clouds.** Select a file, choose **Transfer**, pick the destination account, and
   choose Copy or Move. The copy is read back and verified at the destination before a move deletes
   anything; if verification fails, the original is kept.
6. **Press Sync** on an account to refresh its index after you change files elsewhere.
7. **Open Workspace** for the assistant — chat, agent tasks, structured memory and projects.

Quota is shown per account. When a provider does not report a quota, OmniVault says so instead of
showing zero.

---

## What you can do

- **One explorer across Drive, Dropbox and OneDrive.** Connect each account once, browse it
  directly, or search every connected account at the same time.
- **Verified transfers between providers.** Copy or move a file from one cloud to another; the
  destination copy is compared with the source before the original is touched.
- **Quota at a glance.** Used and available space per account, with unreported quotas stated as such.
- **Chat with any model you own.** Freebuff, OpenAI, Claude, Gemini, OpenRouter, or any
  OpenAI-compatible endpoint. Add several keys and switch the one in use at any time.
- **Voice.** Hold the mic to speak a message, or hold and swipe up for a hands-free voice
  conversation that reads replies aloud.
- **Attachments.** Send up to three images (5 MB each) or text files (200 KB each) with a message,
  by picker, drag-and-drop or paste.
- **Memory.** Paste a Google Docs, Google Drive or Dropbox link shared as "anyone with the link".
  OmniVault reads it once and keeps it available to later replies. Remove it whenever you want.
- **Projects.** Group chats under a workspace with reusable instructions that every reply in it
  follows.
- **Skills.** Install built-in guidance packs (research, software, writing, planning) per account.
- **Kaggle GPU quota.** Connect a Kaggle API token to see your weekly GPU hours without leaving the
  chat.
- **Themes and motion.** Light, dark or follow the system; every animation respects your
  reduced-motion setting.

---

## Before you start

You need four things, all free to begin with:

| What                 | Why                                            | Where                                              |
| -------------------- | ---------------------------------------------- | -------------------------------------------------- |
| **Bun 1.3+**         | Installs and runs the app                      | <https://bun.sh>                                   |
| **Supabase account** | Your own database, sign-in and file storage    | <https://supabase.com/dashboard>                   |
| **Google Cloud**     | The OAuth client behind "Continue with Google" | <https://console.cloud.google.com>                 |
| **A model API key**  | The one thing that actually generates replies  | e.g. Freebuff → Account → Developer API, or OpenAI |

A model key is optional at install time: the app opens and everything else works, and you add the key
inside the app whenever you like.

---

## Install

### 1. Download the app

```bash
git clone https://github.com/lolvivek/omnivault.git
cd omnivault
```

No Git? Open the repository page, choose **Code → Download ZIP**, and unzip it.

### 2. Install dependencies

```bash
bun install
```

### 3. Create your Supabase project

1. <https://supabase.com/dashboard> → **New project**.
2. Pick an organisation, a name (`omnivault` is fine), a database password and the region closest to
   you.
3. Wait for provisioning to finish.

### 4. Create the database tables

Open your project → **SQL Editor** → **New query**, then paste and run each file from
`supabase/migrations/` **in filename order**:

1. `20261127060142_omnivault_initial_schema.sql`
2. `20261127060224_omnivault_rls_integrity_and_indexes.sql`
3. `20261202000000_phase1_profile_creation_and_settings.sql`
4. `20261202010000_phase2_chat.sql`
5. `20261202030000_phase3_provider_keys.sql`
6. `20261202040000_provider_endpoint.sql`
7. `20261202050000_multiple_provider_keys.sql`
8. `20261202060000_vault_memories.sql`
9. `20261202070000_projects_integrations.sql`
10. `20261204000000_more_model_providers.sql`

Every file is safe to run twice, so a mistake is easy to fix: run it again.

### 5. Create the Google sign-in client

1. <https://console.cloud.google.com> → create or pick a project.
2. **APIs & Services → OAuth consent screen** → _External_, app name `OmniVault`, your email. While
   the app is in _Testing_, add your own Google account under **Test users**.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**.
4. Application type: **Web application**.
5. **Authorized redirect URIs** — add exactly one:

   ```
   https://<your-project-ref>.supabase.co/auth/v1/callback
   ```

   `<your-project-ref>` is the subdomain in your Supabase project URL. This is Supabase's callback,
   **not** the address you open the app at.

6. Create it, then copy the **Client ID** and **Client secret**.

### 6. Turn on Google in Supabase

Supabase dashboard → **Authentication → Sign In / Providers → Google** → enable, paste the Client ID
and Client secret, save.

Then **Authentication → URL Configuration**:

- **Site URL**: `http://127.0.0.1:5173`
- **Redirect URLs**: add `http://127.0.0.1:5173` and `http://localhost:5173`

If you later open the app on another address, add that address there too.

### 7. Add your settings file

Create a file named `.env` in the project folder (it is already ignored by Git) and fill in the
values from Supabase → **Project Settings → API**:

```ini
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your anon or publishable key>
AI_KEY_ENCRYPTION_SECRET=<a long random string>
```

`AI_KEY_ENCRYPTION_SECRET` is the password that protects any model key you save inside the app. Make
it long and random, and keep it: if you change it later, the keys saved in the app can no longer be
read and have to be added again. One way to make one:

```bash
openssl rand -hex 32
```

Optional, only if you want OmniVault to ship with a shared model instead of your own key:

```ini
OPENAI_API_KEY=<your model key>
OPENAI_BASE_URL=https://freebuff.com/api/v1/paid
CHAT_MODEL=gpt-4o-mini
```

The two `VITE_` values are public by design — the browser needs them. `AI_KEY_ENCRYPTION_SECRET` and
`OPENAI_API_KEY` are not, and are never sent to the browser.

### 8. Start it

```bash
bun run dev
```

Open **<http://127.0.0.1:5173>**, choose **Continue with Google**, and you land on your chats.

---

## Connect a model

Replies need a model, and you add it in the app — no server configuration needed.

1. Open **Settings** (the gear beside your name).
2. **Model provider → Connect an account**.
3. Pick your provider, paste the key from that provider's own console, and save. The link on each row
   goes straight to the page that issues the key.
4. The first key you add becomes the one in use. Add more and press **Use** to switch. **Delete**
   removes a key you no longer want.

Only the last four characters of a key are ever shown again. Keys are encrypted before they are
stored, and the encryption happens on your machine — the key itself never reaches the page you are
looking at.

There is no "Log in with Claude" or "Log in with ChatGPT" button, on purpose: those providers do not
allow a third-party app to sign you in with your subscription. Each provider is connected with a key
from your own account.

## Connect Kaggle

1. <https://www.kaggle.com/settings/account> → **API → Create New Token**.
2. In OmniVault, **Settings → Connectors → Kaggle**, paste the API token.
3. The chat header then shows your remaining weekly GPU hours.

The token is encrypted like a model key, and only its last four characters are kept readable.

---

## Using it day to day

| Task              | How                                                                                |
| ----------------- | ---------------------------------------------------------------------------------- |
| New chat          | The three-bar menu at the top left → **New chat**                                  |
| Find a chat       | The same menu holds search and your full history                                   |
| Speak a message   | Hold the mic button, talk, release                                                 |
| Voice mode        | Hold the mic and swipe up, then release — replies are read aloud until you press ⌨ |
| Attach files      | The clip beside the message box, or drag and drop, or paste                        |
| Switch model      | The model picker under the message box                                             |
| Jump anywhere     | <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>K</kbd>                                        |
| Change appearance | **Settings → Theme** (light, dark or system)                                       |

Anything you cannot find is almost always in **Settings** or the three-bar chat menu.

---

## Commands

| Command                | What it does                                        |
| ---------------------- | --------------------------------------------------- |
| `bun run dev`          | Start the app on <http://127.0.0.1:5173>            |
| `bun run build`        | Production build of the app into `dist/`            |
| `bun run build:worker` | Production bundle of the local API into `dist-api/` |
| `bun run typecheck`    | Type-check without building                         |
| `bun run lint`         | Lint                                                |
| `bun run format`       | Format the code                                     |
| `bun run test`         | Run the test suite                                  |

---

## Troubleshooting

| What you see                                                   | What to do                                                                                                                                                                    |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A "setup required" screen instead of sign-in                   | `.env` is missing or still holds example values. Check `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, then restart `bun run dev`.                                          |
| "Continue with Google" shows a redirect error                  | The address you opened is not listed under Supabase → **Authentication → URL Configuration**. Add it to **Redirect URLs**.                                                    |
| Sign-in succeeds but the page goes blank or returns to sign-in | The Google redirect URI is not exactly `https://<your-project-ref>.supabase.co/auth/v1/callback`. Fix it in Google Cloud, and make sure the same client is saved in Supabase. |
| "The assistant is not configured yet" / no model connected     | Add a key under **Settings → Model provider**.                                                                                                                                |
| Saving a key fails                                             | `AI_KEY_ENCRYPTION_SECRET` is missing from `.env`, or `bun run dev` has not been restarted since you added it.                                                                |
| A saved key stops working after you edited `.env`              | `AI_KEY_ENCRYPTION_SECRET` changed. Delete the key in the app and add it again.                                                                                               |
| Kaggle says it rejected the token                              | Create a new token on Kaggle and connect it again; old tokens expire.                                                                                                         |
| Google Drive link is not accepted                              | Only **Google Docs** documents and single Drive files work. Set sharing to "anyone with the link".                                                                            |
| Claude or Gemini key is refused by the database                | Run the last migration (`20261204000000_more_model_providers.sql`) — it allows those providers.                                                                               |
| The page never loads                                           | Port 5173 is busy. Stop whatever uses it, or run `bun run dev -- --port 5174` and add that address to Supabase's redirect URLs.                                               |

---

## What lives where

```
src/                    The app: screens, components, styling
shared/                 Types shared by the app and the API, and the model provider list
supabase/migrations/    Database setup — run these in filename order
worker/                 The local API the app calls
scripts/                Build helper
```

---

## Your data

- **Your project, your data.** Conversations, attachments, memory files and settings are stored in
  the Supabase project you created, not in anyone else's.
- **Your key stays yours.** A model key you save is encrypted before it is written, only its last four
  characters are shown again, and it is used only to call the provider you chose.
- **Only you can read your rows.** Every table is scoped to the signed-in account at the database
  level, not just in the interface, so one account cannot read another's chats.
- **No analytics, no tracking, no third-party scripts.** The only outside services are the ones you
  configure: Google for sign-in, and the model provider whose key you added.
- **Offline and localhost.** Until you deploy it somewhere, everything runs on your machine.

---

## Version

`0.3.0` — see `shared/version.ts`.

---

## Unified storage

OmniVault browses and manages files in the cloud accounts you already have.

- Connect Google Drive, Dropbox or OneDrive from **Storage → Connect**.
- Your files stay in those accounts. OmniVault stores an encrypted OAuth token, the account
  identity and compact metadata — it does not become a copy of your drive.
- Browse one account at a time, or use **All accounts** to search the synced metadata index
  across every connection. Every row keeps its provider badge: this is a view over several
  accounts, not one physical filesystem.
- Rename, delete, create folders, upload, download and search within a provider.
- Copy or move a file between two connections. The copy is read back from the destination and
  compared with the source before a move deletes anything. If verification fails, the original is
  kept and the transfer is marked failed.
- Quota is shown per account. A provider that does not report quota says so; it is never shown as
  zero.

### What is stored where

| In your Supabase project                                       | In the provider                    |
| -------------------------------------------------------------- | ---------------------------------- |
| Encrypted provider token (AES-GCM, `AI_KEY_ENCRYPTION_SECRET`) | File bytes                         |
| Account email/name, provider, connection status                | Original file ids and permissions  |
| Sync cursor, quota figures                                     | The authoritative folder structure |
| File name, size, type, parent, modified time                   | Sharing and permissions            |
| Transfer history                                               | —                                  |

### Migrations

Run the files in `supabase/migrations/` in filename order. The storage tables live in
`20261206000000_storage_engine.sql`. Until it is applied the Storage page says the tables are
missing rather than showing an empty account list as fact.

### Owner setup (once, not per user)

1. Set `APP_ORIGIN` to the exact origin of the deployment (`http://127.0.0.1:5173` locally).
2. Register one OAuth app per provider, with `<APP_ORIGIN>/storage-callback` as the redirect URI.
3. Add each client id / secret pair to the server environment — see `.env.example`.

A provider with no credentials shows a disabled button, not a broken redirect. The exact callback
address is also printed on the Storage page, so it can be copied into each provider's console.

### Not implemented (stated plainly)

- **Starred / Shared** views: the three providers do not expose comparable flags, so no such tab
  is offered.
- **Background sync**: sync runs when you press **Sync** on an account. There is no cron or queue
  in this deployment, and the page says so.
- **Files over 32 MiB** cannot move through the API, and folders are not transferred recursively.
- **Real provider integration tests**: every provider test uses scripted HTTP responses, because
  no OAuth app credentials exist in this repository. Connecting a real account is the owner's step.

## Deploying to Vercel

`api/[...path].ts` is a Vercel Edge Function that mounts the existing handler from
`worker/app.ts` at `/api/*`. `vercel.json` sets the build command, the SPA fallback and
`Cache-Control: no-store` on API responses.

Before this file existed the deployment served `dist/` only: every `/api/*` request answered
Vercel's `404 NOT_FOUND`, so the SPA loaded but nothing behind it worked.

Add every server variable from `.env.example` in Vercel → Settings → Environment Variables, then
redeploy. `GET /api/health` is the check: it reports whether Supabase, the platform model key and
the key-encryption secret are configured, and confirms that no service-role key is in use.

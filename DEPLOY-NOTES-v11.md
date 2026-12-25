# School OS SaaS — Deploy Notes (v11)

Sanitized deploy notes for the v11 review zip. **This file contains NO
secret values** — only variable names, what they do, and how to set
them. Never paste a real secret into this file, a chat message, or the
review zip. Generate every value on the server itself (see below).

## Where settings live

On Hostinger shared hosting, set environment variables in the Node.js
app's environment-variable panel (hPanel → Advanced → Node.js → your
app → Environment variables), then restart the app. Locally, copy
`.env.example` to `.env.local` and fill it in. `.env.local` is never
committed and never goes in the review zip.

Generate a fresh random value with:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Run that command once per variable — never reuse one value for two
variables.

## SETUP_TOKEN (new in v9, M14)

- **What it is:** the first-admin setup token. `POST /api/admin/setup`
  requires this token in its `token` field before the first
  super-admin account can be created on a fresh install.
- **Where to set it:** `SETUP_TOKEN` environment variable on the
  server, before first setup.
- **What breaks without it:** admin setup is DENIED (secure default).
  A fresh install cannot create its first super-admin at all — the
  setup page reports that setup is not configured. Existing installs
  (super-admin already created) are unaffected.
- **Rotation:** changing it only affects future setup calls; it does
  not lock out the existing super-admin. After the first super-admin
  exists, setup is closed and the token is no longer used — keep it
  set anyway so a disaster-recovery reinstall can run setup again.

## BACKUP_SIGNING_KEY (new in v9, M11)

- **What it is:** the HMAC key that signs every school backup dump
  (HMAC-SHA256 over the dump payload). Restore rejects an edited or
  unsigned dump.
- **Where to set it:** `BACKUP_SIGNING_KEY` environment variable on
  the server. It MUST differ from `SESSION_SECRET`.
- **What breaks without it:** nothing breaks — dumps fall back to
  being signed with a key derived from `SESSION_SECRET` (the pre-v9
  behaviour), and dumps signed that way keep verifying after the
  separate key is set. But the fallback means one leaked secret would
  cover both sessions and backup signing, so set the separate key.
- **Keep a copy OFF the server:** if this key is lost, old signed
  backups can no longer be verified (unless they were signed under
  the `SESSION_SECRET` fallback) and restores of those dumps will be
  rejected. Store the key in the school's password manager, not in a
  file on the server.
- **Rotation:** setting the key for the first time does not orphan
  existing backups — dumps signed under the old `SESSION_SECRET`
  fallback still verify. Rotating to a *different* new key orphans
  dumps signed under the previous key; re-download a fresh backup
  after rotating.

## Other settings the deploy needs (already in `.env.example`)

- `DATABASE_URL` — Postgres connection string for the live database.
- `SESSION_SECRET` — long random string; signs session cookies.
  Losing it logs everyone out; never reuse its value for
  `BACKUP_SIGNING_KEY`.
- `DRIVE_TOKEN_ENCRYPTION_KEY` — AES-256-GCM key for stored Google
  Drive tokens. MUST differ from `SESSION_SECRET`; losing it means
  every Drive connection must be re-connected.
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` — Google Cloud OAuth
  client for Drive backups. Without them the app still works: Drive
  shows "not configured" and every backup downloads as a local file.
- `SCHOOL_PUBLIC_URL` — base URL for tenant login links. Default is
  `https://school.autoverses.com`; set it only if the public login
  host differs.

## Backups (M9 — still partly open)

There is **no automatic backup on this hosting** — the plan has no
cron/workers, so no scheduled backup can run on the server. The app
records the last-backup date whenever a backup is downloaded or sent
to Drive, and the Settings → Backup section warns the principal when
the last backup is more than 7 days old (or none exists yet). The
manual backup is one click from that same section. Until the app
moves to a VPS or an external scheduler, a human must press that
button at least weekly — and must keep a copy of the downloaded file
OFF the server, because a backup stored only on the server dies with
the server.

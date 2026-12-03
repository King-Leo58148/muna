# Muna Systems & Free-Tier Configuration Guide

This guide covers everything required to configure, deploy, and operate Muna reliably before onboarding real mentors and mentees—prioritizing zero-cost / free-tier options.

---

## 1. Architecture & Runtime Overview

Muna runs as a single Node.js + Express process (`server/index.js`) serving both the `/api/*` backend and the compiled Vite frontend (`dist/`):

- **Database**: SQLite (`better-sqlite3`, WAL mode) storing workspaces, users, questions, assessments, attempts, security events, audit logs, and sessions (`muna.sid`).
- **Camera recordings**: Chunked WebM segments (up to 600 MB per attempt), kept in S3-compatible object storage when `RECORDINGS_S3_*` is set, otherwise on disk inside `RECORDINGS_PATH`.
- **Face-presence proctoring**: Self-hosted MediaPipe WASM runtime copied into `public/mediapipe/wasm` during `npm run build` (`scripts/copy-mediapipe.js`). Runs in the learner's browser with zero external API calls.
- **Background sweep**: Every 30 seconds, `sweepOverdueAttempts` finalizes timed-out attempts from the latest autosaved draft.

> **Vercel/Netlify note**: these host only the frontend. All `/api/*` routes return 404 there, so sign-up, login and exams do not work until the backend runs on a server with a persistent disk (see section 7) and `/api` is proxied to it.

> **Important hosting constraint**: Because Muna uses SQLite and local disk storage for recordings, run **one application instance** attached to a **persistent disk/volume**. Serverless platforms or ephemeral free containers (which wipe local disk on sleep/redeploy) will lose database rows and recordings unless backed by persistent storage.

---

## 1a. Free hosting on Vercel + Turso (no card)

`api/index.js` runs the whole API as a Vercel function, with the database on [Turso](https://turso.tech) (free, sign in with GitHub, no card). Pages and `/api` stay on the same `*.vercel.app` address, so cookies and Google/GitHub sign-in work.

1. In Turso: create a database, then copy its URL (`libsql://…`) and create a token.
2. In Vercel → Project → Settings → Environment Variables, add:
   - `SESSION_SECRET` (32+ random characters), `SETUP_CODE` (private)
   - `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`
   - Optional: `SMTP_URL`, `SMTP_FROM` (real verification emails; until set, the verification link is shown on screen), `GOOGLE_CLIENT_ID`/`SECRET`, `GITHUB_CLIENT_ID`/`SECRET`
3. Redeploy, open `/api/health`, then `/#/dashboard` to create the first admin.
4. OAuth callbacks: `https://<project>.vercel.app/api/auth/oauth/<google|github>/callback`.

### Camera recordings on Vercel (Cloudflare R2, free)

Vercel has no permanent disk, so camera recordings are kept in object storage. Until it is set up, mentors cannot tick "Record the camera" (face-presence checks still work).

1. Create a free Cloudflare account, open **R2 Object Storage**, and create a bucket, e.g. `muna-recordings` (10 GB free, no download fees). The bucket stays **private**; only Muna reads it.
2. In R2, choose **Manage API tokens → Create API token** with **Object Read & Write** on that bucket. Copy the Access Key ID, Secret Access Key, and the S3 endpoint (`https://<account-id>.r2.cloudflarestorage.com`).
3. In Vercel → Settings → Environment Variables, add:

| Variable | Value |
| :--- | :--- |
| `RECORDINGS_S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
| `RECORDINGS_S3_BUCKET` | `muna-recordings` |
| `RECORDINGS_S3_ACCESS_KEY_ID` | the token's Access Key ID |
| `RECORDINGS_S3_SECRET_ACCESS_KEY` | the token's Secret Access Key |
| `RECORDINGS_S3_REGION` | optional; `auto` for R2 (the default), the bucket's region elsewhere |

4. Redeploy. Recordings now upload in 10-second pieces during the exam; mentors open an answer review or a flag and press **Load video**, then can play or **Download video** (`.webm`).

Any S3-compatible storage works the same way (Supabase Storage, Backblaze B2, MinIO, Amazon S3). A self-hosted server uses these settings too when set; otherwise it keeps recordings on disk in `RECORDINGS_PATH`.

AI question generation on Vercel uses free hosted AI instead of Ollama. Add **one or more** of these (no card needed). With several keys, Muna tries them in this order and automatically moves on when one hits its free limit or is down:

| Variable | Get a free key at | Default model | Notes |
| :--- | :--- | :--- | :--- |
| `GROQ_API_KEY` | console.groq.com/keys | `openai/gpt-oss-120b` (backups: `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`) | Recommended: fast, generous free tier |
| `CEREBRAS_API_KEY` | cloud.cerebras.ai | `gpt-oss-120b` (backup: `llama3.1-8b`) | Very fast, large daily token allowance |
| `GEMINI_API_KEY` | aistudio.google.com/apikey | `gemini-2.5-flash` (backup: `gemini-2.5-flash-lite`) | Google account |
| `OPENROUTER_API_KEY` | openrouter.ai/keys | `openai/gpt-oss-120b:free` (backup: `meta-llama/llama-3.3-70b-instruct:free`) | Free `:free` models, ~50 requests/day |
| `MISTRAL_API_KEY` | console.mistral.ai/api-keys | `mistral-small-latest` | Free "Experiment" plan (phone check) |
| `GITHUB_MODELS_TOKEN` | github.com/settings/personal-access-tokens (fine-grained, **Models: read**) | `openai/gpt-4.1-mini` | Same family as Copilot, lower daily limits |

Change a provider's model with `<NAME>_MODEL` (`GROQ_MODEL`, `CEREBRAS_MODEL`, `GEMINI_MODEL`, `OPENROUTER_MODEL`, `MISTRAL_MODEL`, `GITHUB_MODELS_MODEL`). Providers retire models often: if the chosen model is gone, Muna automatically tries the provider's backup models, then the next provider. Free limits change often; check each provider's site.

`AI_MODEL` overrides the model; `AI_API_KEY` + `AI_BASE_URL` work with any other OpenAI-compatible service.

---

## 2. Core Environment Variables (Required)

Run `npm run setup` locally to generate a `.env` with strong random values, or set these in your host's environment settings:

| Variable | Required | Value / Notes |
| :--- | :--- | :--- |
| `NODE_ENV` | Production | Set to `production`. Enables strict Helmet CSP, `Secure` session cookies, HTTPS redirect behind proxies, and disables demo seed data. |
| `SESSION_SECRET` | Always | Random string, **at least 32 characters**. Used to sign `muna.sid` cookies. Never commit or reuse the example placeholder. |
| `SETUP_CODE` | Always | Private one-time token used on `/#/dashboard` to create the bootstrap admin account (`admin_account`). Keep secret. |
| `HOST` | Production | `0.0.0.0` when running behind a reverse proxy or inside a container (`127.0.0.1` for local dev). |
| `PORT` | Optional | Default `3001` (or your hosting platform's injected `PORT`). |
| `TRUST_PROXY_HOPS` | Behind proxy | Set to `1` when behind Nginx, Caddy, Cloudflare, Render, Railway, or Fly.io so HTTPS redirects, `Secure` cookies, and rate limiting see the real client IP. |
| `DATABASE_PATH` | Production | Path on a **persistent volume**, e.g. `/var/data/muna/muna.sqlite` (must not be `:memory:` in production). |
| `RECORDINGS_PATH` | Optional | Defaults to `<dirname(DATABASE_PATH)>/recordings`. Put on the same persistent volume if camera recording is used. |
| `RECORDINGS_S3_ENDPOINT`, `RECORDINGS_S3_BUCKET`, `RECORDINGS_S3_ACCESS_KEY_ID`, `RECORDINGS_S3_SECRET_ACCESS_KEY` (+ optional `RECORDINGS_S3_REGION`) | Optional (required for recordings on Vercel) | Keep camera recordings in S3-compatible storage such as Cloudflare R2 instead of on disk. Set all four or none. |

---

## 3. Production Email Verification (Required in Production)

In development (`NODE_ENV !== 'production'`), Muna shows a clickable verification link right in the UI.  
In production (`NODE_ENV=production`), `server/index.js` **refuses to start** unless all three email variables are set:

```env
APP_ORIGIN=https://your-domain.com
SMTP_URL=smtps://username:password@smtp.provider.com:465
SMTP_FROM="Muna <verify@your-domain.com>"
```

### Rules enforced by `server/lib/verificationEmail.js`
- `APP_ORIGIN` **must** be an `https://` origin with no path (`https://muna.yourdomain.com`).
- `SMTP_URL` **must** use `smtps://` (port `465`, implicit TLS) or `smtp://` (port `587`, STARTTLS).
- URL-encode special characters in SMTP usernames/passwords (for example `@` -> `%40`, `+` -> `%2B`).

### Free-Tier SMTP Options
1. **Brevo (formerly Sendinblue)** — Free tier: **300 emails/day** (no credit card required).
   - Enable SMTP in Brevo -> **SMTP & API**, create an SMTP key, and use:
     `SMTP_URL=smtp://<brevo-login>:<url-encoded-smtp-key>@smtp-relay.brevo.com:587`
2. **Resend** — Free tier: **100 emails/day (3,000/month)**.
   - Create an API key and use:
     `SMTP_URL=smtps://resend:<your-api-key>@smtp.resend.com:465`
   - Requires verifying a sending domain (or using their onboarding sender for testing).
3. **Gmail + App Password** (small cohorts / pilot only)
   - Turn on 2-Step Verification on the Google account -> create an **App Password**, then:
     `SMTP_URL=smtps://<your-gmail>%40gmail.com:<16-char-app-password>@smtp.gmail.com:465`
   - Subject to Google's daily consumer limits; switch to Brevo/Resend before larger rollouts.

---

## 4. Google OAuth Single Sign-On (Free, Optional)

Muna's Google login button on `/login` and `/signup` appears automatically once both credentials are configured (`server/lib/oauth.js`):

```env
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
OAUTH_REDIRECT_ORIGIN=https://your-domain.com
```

### Setup Steps (Google Cloud Console — Free)
1. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create a project.
2. Go to **Google Auth Platform / APIs & Services -> OAuth consent screen**:
   - Choose **External**, fill in App name (`Muna`), support email, and developer contact email.
   - Add scopes: `openid`, `email`, `profile`.
   - Under **Audience / Publishing status**, publish the app (or add testers if keeping it in Testing mode).
3. Go to **Clients / Credentials -> Create Credentials -> OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized JavaScript origins**:
     - Production: `https://your-domain.com`
     - Local dev: `http://127.0.0.1:5173` (or `http://localhost:5173`)
   - **Authorized redirect URIs**:
     - Production: `https://your-domain.com/api/auth/oauth/google/callback`
     - Local dev: `http://127.0.0.1:5173/api/auth/oauth/google/callback`
4. Copy the Client ID and Client Secret into `.env`, then restart the server.

> **Tip**: Muna uses PKCE (`S256`) and binds the OAuth state cookie (`muna.oauth`) to the browser. Make sure `OAUTH_REDIRECT_ORIGIN` matches the exact scheme + host + port users visit in their browser.

---

## 5. GitHub OAuth Single Sign-On (Free, Optional)

```env
GITHUB_CLIENT_ID=your-github-client-id
GITHUB_CLIENT_SECRET=your-github-client-secret
```

### Setup Steps (GitHub — Free)
1. Go to GitHub **Settings -> Developer settings -> OAuth Apps -> New OAuth App**.
2. Set **Homepage URL** to `https://your-domain.com` (or `http://127.0.0.1:5173` locally).
3. Set **Authorization callback URL** to `<APP_ORIGIN>/api/auth/oauth/github/callback`.
4. Copy Client ID and Client Secret into `.env` and restart.

---

## 6. AI Question Generation (Free hosted API or self-hosted Ollama, Optional)

If any AI key from section 1a (`GROQ_API_KEY`, `CEREBRAS_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `MISTRAL_API_KEY`, `GITHUB_MODELS_TOKEN`) is set, Muna uses that hosted service; otherwise it falls back to Ollama below.

Muna's AI question drafting (`server/lib/questionGenerator.js`) connects to **Ollama**, running open-source models locally on your server with **zero API token cost**. Only the mentor's requested topic, difficulty, count, question types, and optional prompt notes are sent—never learner data.

No environment variables are needed: Muna finds Ollama at `http://127.0.0.1:11434` and uses an installed model automatically.

### Setup Steps
1. On the server, run once: `sh scripts/setup-ai.sh` (installs Ollama and pulls `qwen2.5:1.5b`, about 1 GB, CPU-only, needs about 2 GB free RAM).
2. With Docker, `compose.yaml` already runs Ollama and pulls the model on first start.
3. Optional: `OLLAMA_MODEL` pins a specific model, `OLLAMA_URL` points to another host, and `OLLAMA_DISABLED=1` hides the feature.

> If you skip this section, Muna runs normally; manual question creation and JSON bulk import remain available, and the AI generator tells the mentor exactly what to install.

---

## 7. Free / Low-Cost Hosting Options That Support SQLite + Disk

Because Muna needs a persistent filesystem for SQLite and recordings:

1. **Oracle Cloud Always Free VPS** ($0/month) — Ubuntu VM + Caddy (automatic HTTPS) + Node 22 + systemd.
2. **Fly.io** (Pay-as-you-go with free allowance / small ~$2–5 volume) — Attach a persistent Fly Volume mounted at `/data` and set `DATABASE_PATH=/data/muna.sqlite`.
3. **Railway / Render Paid Starter** (~$5–7/month) — Needed for persistent disk/volumes (avoid ephemeral free web dynos for SQLite).

### Example Reverse Proxy (Caddy — Automatic Free HTTPS)
```caddyfile
your-domain.com {
    reverse_proxy 127.0.0.1:3001
}
```
With Caddy forwarding to `127.0.0.1:3001`, set `HOST=127.0.0.1`, `PORT=3001`, `TRUST_PROXY_HOPS=1`, and `APP_ORIGIN=https://your-domain.com`.

---

## 8. Pre-Onboarding Launch Checklist

Run these steps before inviting real mentors and mentees:

1. **Install & build**:
   ```bash
   npm ci
   npm run build
   ```
   Confirm `dist/index.html` and `public/mediapipe/wasm/` exist.
2. **Verify quality gates**:
   ```bash
   npm run lint
   npm test
   ```
3. **Start in production**:
   ```bash
   NODE_ENV=production npm start
   ```
4. **Smoke-test health & pages**:
   - `GET /api/health` returns `{"ok":true}`.
   - Open `/` (landing page), `/faq`, `/privacy`, `/login`, and `/signup`.
5. **Bootstrap first admin & test real signup**:
   - Open `/#/dashboard` and create the first admin using `SETUP_CODE`.
   - Create a test mentor via `/signup`, verify the real email arrives via SMTP, click the verification link, and confirm `/o/<slug>` loads the workspace onboarding checklist.
   - If Google OAuth is configured, test **"Continue with Google"** on `/login`.
6. **Backups**:
   - Schedule daily backups of `DATABASE_PATH` (using `sqlite3 <db> ".backup '<backup-path>'"` rather than raw `cp` while WAL is active) and `RECORDINGS_PATH`.

---

## 9. Common Issues & Fixes

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| Server exits on boot: `Set APP_ORIGIN, SMTP_URL, and SMTP_FROM...` | `NODE_ENV=production` without email config | Set all three variables in `.env` / host environment. |
| `"Continue with Google"` does not appear on `/login` | Missing `GOOGLE_CLIENT_ID` or `GOOGLE_CLIENT_SECRET` | Set both env vars and restart the server. |
| Google login redirects to `/login#oauth_error=...` (`redirect_uri_mismatch`) | Browser URL doesn't match Google Console callback URI | Set `OAUTH_REDIRECT_ORIGIN` to exact public origin and register `<origin>/api/auth/oauth/google/callback`. |
| Login loop / CSRF error behind proxy | Missing `TRUST_PROXY_HOPS` or non-HTTPS origin | Set `TRUST_PROXY_HOPS=1` and serve over HTTPS in production. |
| Forgot admin password | Admin locked out | Stop server, run `npm run reset-admin` with the same `DATABASE_PATH`, restart, and re-run setup at `/#/dashboard` using `SETUP_CODE`. |

# MUNA 🧠

A mentor-led assessment platform with interactive question types and secure exam delivery.

> **Muna**: make assessment creation expressive and easy for mentors, while making exam rules explicit, enforceable on the server, and honest about the limits of browser-only lockdown.

## What it does

- **Mentors** create an organisation workspace, invite mentees, build interactive assessments, and grade submissions.
- **Mentees** join via invitation, see assigned assessments, and complete them under configurable rules.
- **Question types**: multiple choice, multi-select, true/false, short answer, long-form theory, and freehand drawing (first-class, not just an upload).
- **Attempt rules**: 3 attempts by default, configurable time limits, availability windows, randomisation, and server-enforced attempt counting.
- **Secure mode**: layered standard web controls (focus-loss detection, autosave, server-side grading) plus an optional Safe Exam Browser (SEB) mode for high-stakes exams.
- **Integrity enforcement on the server**: question content is only released inside a started attempt; every submission must belong to a started, timed attempt; sequential assessments reveal one question at a time and lock earlier answers; clients cannot fake an early time-out; all learner writes are CSRF-protected.
- **Integrity signals for mentors**: paste attempts, duplicate tabs and use of an attempt from a second sign-in session are logged and flagged. Strict web and SEB modes also block copy, paste and right-click.

## Local development

1. Use Node.js 22.12 or later and install dependencies with `npm ci`.
2. Run `npm run setup` to generate a local session secret and one-time setup code.
3. Run `npm run dev` and open the frontend URL printed by Vite. Visit `/#/dashboard` to create the first admin using the setup code in `.env`.

The frontend uses React and Vite. The Express server handles login, verification, invitations, and assessment workflows. SQLite stores application data and sessions at `data/muna.sqlite` by default. Local mentor signup exposes a development verification link.

Run `npm run lint`, `npm test`, and `npm run build` to check a release.

## Optional features (all free)

- **Google / GitHub sign-in:** set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and/or `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, and register `<origin>/api/auth/oauth/<google|github>/callback` with the provider. Buttons appear automatically.
- **AI question generation:** on the server, run `sh scripts/setup-ai.sh` once. It installs [Ollama](https://ollama.com) and a small model (`qwen2.5:1.5b`, about 1 GB, runs on CPU with 2 GB+ free RAM). Muna finds it automatically. `OLLAMA_MODEL` pins a different model; `OLLAMA_DISABLED=1` hides the feature. Free, open-source, and runs on your own machine. Mentors review every draft before it is saved. Mentees never use it.
- **Camera proctoring:** recordings are stored under `RECORDINGS_PATH` (default: a `recordings` folder next to the database; keep it on a backed-up volume), or in Cloudflare R2 / any S3-compatible storage when `RECORDINGS_S3_*` is set (required on Vercel; see `docs/systems-config.md`). Face detection runs in the learner's browser with self-hosted MediaPipe; nothing is sent to third parties.

Exam lockdown (strict web mode or camera-required exams) covers the screen, counts strikes on the server (default 3, then auto-submit), supports start and exit passwords, keeps answers on the device while offline, and syncs them when the connection returns.

## Production

1. Use Node.js 22.12 or later. Install dependencies and build with `npm ci` and `npm run build`.
2. Set `NODE_ENV=production`, a random `SESSION_SECRET` of at least 32 characters, and a private `SETUP_CODE`.
3. Set `DATABASE_PATH` to a file on a backed-up persistent volume and run one application instance against it. Fresh production databases start without demo records.
4. Set `APP_ORIGIN` to the public HTTPS origin and configure `SMTP_URL` and `SMTP_FROM` for email verification. Use `smtps://` for implicit TLS or `smtp://` for STARTTLS. URL-encode special characters in SMTP credentials.
5. Start with `npm start`. Terminate HTTPS at a trusted reverse proxy. Set `HOST=0.0.0.0` if the proxy needs network access to the app and set `TRUST_PROXY_HOPS` to the exact number of trusted hops. Configure the proxy to preserve the public host and protocol and sanitize forwarded headers.
6. Check `/api/health`, create the first admin at `/#/dashboard`, and confirm that a test mentor can sign up, receive the verification email, and open their workspace.

If the admin forgets their password, stop the server and run `npm run reset-admin` with the same `DATABASE_PATH`. Restart the server and use the setup form with `SETUP_CODE` to create a replacement account.

## Roadmap

| Phase | Focus                                                   |
| :---- | :------------------------------------------------------ |
| 0     | Foundation: auth, organisations, tenant isolation      |
| 1     | Core assessment: builder, MCQ, theory, attempts, timer |
| 2     | Rich interaction: drawing canvas, rubrics, reports     |
| 3     | Secure web mode: focus-loss policy, autosave, audit    |
| 4     | SEB pilot                                               |
| 5     | Scale & polish                                          |

## Docs

The full product definition lives in [`docs/PRD.md`](docs/PRD.md): requirements, architecture, threat model and phased delivery.

## Security honesty 🤝

No web-only solution can guarantee cheating is impossible. Muna uses precise language: _secure assessment mode_, not _cheat-proof_. Focus-loss events are recorded and reviewed by mentors, never silently judged.

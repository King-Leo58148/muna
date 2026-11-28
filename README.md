# MUNA 🧠

A mentor-led assessment platform with interactive question types and secure exam delivery.

> **Muna**: make assessment creation expressive and easy for mentors, while making exam rules explicit, enforceable on the server, and honest about the limits of browser-only lockdown.

## What it does

- **Mentors** create an organisation workspace, invite mentees, build interactive assessments, and grade submissions.
- **Mentees** join via invitation, see assigned assessments, and complete them under configurable rules.
- **Question types**: multiple choice, multi-select, true/false, short answer, long-form theory, and freehand drawing (first-class, not just an upload).
- **Attempt rules**: 3 attempts by default, configurable time limits, availability windows, randomisation, and server-enforced attempt counting.
- **Secure mode**: layered standard web controls (focus-loss detection, autosave, server-side grading) plus an optional Safe Exam Browser (SEB) mode for high-stakes exams.

## Tech stack

| Layer    | Choice                                                       |
| :------- | :----------------------------------------------------------- |
| Frontend | React 19 + Vite (JavaScript)                                 |
| Backend  | Express REST API with server-enforced authorization          |
| Database | SQLite (better-sqlite3); schema designed for PostgreSQL       |
| Identity | Self-hosted sessions, bcrypt passwords, email verification    |
| Storage  | Local filesystem; object storage is a later phase             |

## Getting started

```bash
npm install
npm run setup    # creates .env with SESSION_SECRET and a one-time SETUP_CODE
npm run dev      # starts the API and Vite dev server together
npm run build    # production build
npm run lint     # lint the codebase
```

Routes:

- `/signup` — create an account and organisation (mentor) or join with an invitation (mentee)
- `/login` — sign in and open your workspace
- `/verify-email` — confirm an email address
- `/o/<slug>` — organisation workspace (the legacy `#/dashboard` entry still opens it)
- `#/learner/<mentee-id>` — learner assessment entry point

## First admin account

`npm run setup` writes `.env` containing a random `SESSION_SECRET` and a one-time `SETUP_CODE`. Keep `SETUP_CODE` private.

On the first visit after `npm run dev`, the setup form asks for name, email, password (at least 10 characters), password confirmation, and the `SETUP_CODE` from `.env`. The form is available only until the first admin account is created.

## Email delivery

Verification and invitation emails are sent over SMTP. Configure these in `.env`:

```
APP_BASE_URL=https://your-domain.example
SMTP_HOST=smtp.resend.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=resend
SMTP_PASS=your-api-key
MAIL_FROM="Muna <no-reply@your-domain.example>"
```

Any SMTP provider works (Resend, Postmark, SES, Gmail). When `SMTP_HOST` is unset, the server logs the verification/invitation link to the console instead of sending — so local development works without credentials. In production, email configuration is required at startup.

## Database and behaviour

The SQLite database is created at `data/muna.sqlite`. `.env` and `data/` are ignored by Git. A fresh database is seeded with sample data — 4 questions, 5 submissions, 3 integrity signals, and 5 mentees — so the workspace is not empty on first run. Delete `data/muna.sqlite` to start clean. Use the Mentees view to create students and assign assessments, and open the learner workflow at `#/learner/<mentee-id>`. Learner attempts are stored in SQLite and cannot exceed the assessment's 1–3 attempt limit.

## Production

Build with `npm run build`, then run `npm start` with `NODE_ENV=production` and deployment-managed `SESSION_SECRET` and `SETUP_CODE` values. Serve the app over HTTPS. If behind a reverse proxy, set `HOST=0.0.0.0`, configure `TRUST_PROXY_HOPS` to the exact trusted proxy count, and ensure the proxy preserves the external host and protocol while sanitizing forwarded headers. Admin credentials are stored in SQLite with a bcrypt-hashed password. The backend rate-limits sign-in and setup, and uses HttpOnly/SameSite cookies, CSRF validation, and server-side authorization on workspace APIs.

If the admin forgets their password, stop the server and run `npm run reset-admin` (with the same `DATABASE_PATH` configuration). The command deletes the admin account; restart the server and use the setup form with `SETUP_CODE` to create a replacement account.

## Tests

Run backend tests with `npm test`.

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

- [`docs/PRD.md`](docs/PRD.md) — full product definition: requirements, architecture, threat model and phased delivery.
- [`docs/phase-0-auth.md`](docs/phase-0-auth.md) — Phase 0 auth slice as implemented.

## Security honesty 🤝

No web-only solution can guarantee cheating is impossible. Muna uses precise language: _secure assessment mode_, not _cheat-proof_. Focus-loss events are recorded and reviewed by mentors, never silently judged.

# Phase 0 — Auth Slice (mapped to PRD)

Scope: identity, organisation model, tenant isolation, and the mentor sign-up/sign-in flow. This is the auth portion of PRD Phase 0 (section 14). Adjacent Phase 0 items (TypeScript, routing, design system) are noted but out of scope here.

## 1. Gap: before vs after

| PRD requires | Before | After |
| :--- | :--- | :--- |
| Multi-role accounts (owner/admin/mentor/mentee) | One env-based admin | Users + memberships with scoped roles |
| Mentor sign-up + email verification (FR-01) | `/signup` stub | `/signup` → verify → workspace |
| Organisation creation on sign-up (FR-01) | No `organisations` table | Org + owner membership created atomically |
| Invitation-based mentee join (FR-02, FR-03) | Demo-only local state | Hashed, expiring, usage-limited invitations |
| Tenant isolation (FR-10) | No org scoping | Every query scoped; covered by `multi-org-auth` tests |

## 2. Data model (new tables)

- **users** — `id`, `email` (unique, lowercased), `password_hash`, `name`, `email_verified_at`, timestamps.
- **organisations** — `id`, `slug` (unique), `name`, timestamps.
- **memberships** — `id`, `user_id`, `organisation_id`, `role` (`owner`/`admin`/`mentor`/`mentee`), `status` (`active`/`suspended`), timestamps. Unique on `(user_id, organisation_id)`.
- **invitations** — `id`, `organisation_id`, `role`, `email` (nullable), `token_hash`, `created_by`, `expires_at`, `max_uses`, `uses`, `revoked`, timestamps.
- **email_verification_tokens** — `token_hash`, `user_id`, `expires_at`.

Every tenant-owned record carries `organisation_id` (PRD §12). Sessions already use the SQLite store.

## 3. API surface

**Auth**
- `POST /api/auth/signup` — mentor: creates user + org + owner membership atomically.
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET /api/auth/csrf` — extend existing.
- `POST /api/auth/verify-email`, `POST /api/auth/resend-verification`.

**Organisations**
- `GET /api/organisations` — list the user's memberships.
- `POST /api/organisations` — create an additional org (owner membership).

**Invitations** (PRD §5)
- `POST /api/organisations/:id/invitations`, `GET .../invitations`, `DELETE .../invitations/:id`.
- `POST /api/invitations/:token/accept` — validate token, expiry, uses, existing membership, org status; create membership idempotently.

**Members**
- `GET /api/organisations/:id/members`, `PATCH .../members/:userId` (role/status).

## 4. Frontend flows

- `/signup` — mentor: name, email, password, org name → creates account + org.
- `/login` — real auth (replace stub).
- `/verify-email` — token page.
- `/o/:slug` — org-scoped workspace (replaces the single-admin `#/dashboard`).
- Invitation accept flow — preview org + inviter, then accept.

## 5. Security (PRD §5, §8)

- Invitation tokens: `randomBytes(32)`, stored **hashed**, single-use when email-specific, rate-limited.
- Email verification required before org is usable (FR-01).
- Verification and invitation emails are delivered over SMTP (`server/lib/mailer.js`). Links use `APP_BASE_URL`; when SMTP is unconfigured the link is logged to the console (dev), and production refuses to start without email configured.
- CSRF, session security, rate limiting — already present; extend to signup/invite.
- MFA for admins — defer ("where possible" in PRD).

## 6. Tenant isolation (FR-10)

- Middleware resolves the current org (slug/header) and verifies membership + role on every request.
- All data queries scoped by `organisation_id`; never trust a client-supplied org id.
- Automated tests prove one org cannot read/mutate another's data.

## 7. Migration path (as implemented)

- The single env-based admin (`ADMIN_EMAIL`/`ADMIN_PASSWORD`) was replaced by a first-run setup flow:
  `npm run setup` writes `SESSION_SECRET` and a one-time `SETUP_CODE`; the first visit creates the admin account through `POST /api/auth/setup`, which is disabled after the first account exists.
- `npm run reset-admin` deletes the admin account so the setup flow can run again.
- The dashboard moved to org-scoped `/o/:slug` (legacy `#/dashboard` still works).
- Additional accounts are created through `/signup`; mentees join via invitations.

## 8. Build order

1. Tables + migrations (users, organisations, memberships).
2. Signup + login + email verification (FR-01).
3. Org-scoped middleware + tenant isolation tests (FR-10).
4. Invitations + mentee join (FR-02, FR-03).
5. Migrate dashboard to `/o/:slug`; retire single-admin login.

## 9. Decisions (with recommendations)

| Decision | Resolution |
| :--- | :--- |
| TypeScript now or later | Later — stayed on JS for this slice |
| SQLite vs PostgreSQL | SQLite, with the schema layer isolated for a PG migration |
| Email delivery | **SMTP via nodemailer** (`server/lib/mailer.js`). Verification and invitation emails send when `SMTP_HOST` + `MAIL_FROM` are set; otherwise the link is logged in development. Production requires SMTP. A provider API (Resend/Postmark) can be added behind the same mailer interface if SMTP is not preferred |
| Managed auth vs self-hosted | **Self-hosted sessions won.** A parallel Supabase client was removed as dead code |
| MFA for admins | Deferred |

## 10. Acceptance criteria (PRD exit condition)

> "A mentor can sign up and create an isolated organisation; automated authorization tests pass."

- A mentor signs up, verifies email, and owns a new org with a unique slug.
- A second org cannot read or mutate the first org's data (automated test).
- Invitations are rejected when expired, revoked, exhausted, or malformed (FR-02).
- Duplicate invitation acceptance is idempotent (FR-03).

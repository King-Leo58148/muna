# How Muna works

Muna is an online exam platform for mentors and mentees. Mentors write questions (by hand or with AI), build
exams with a start and end time, and decide when mentees see their marks. Mentees sign up with an invite code,
get a unique mentee ID, and take their exams in the browser.

Live site: **https://muna-pi.vercel.app**

---

## 1. The people

| Role | What they can do |
| :--- | :--- |
| **Owner / Admin** | Everything: questions, exams, mentees, invitations, members, reports. Created once with the setup code. |
| **Mentor** | Write questions, build and publish exams, review answers and integrity flags, release and email marks. |
| **Mentee** | Sign up with an invite code, see assigned exams, take them, see marks when the mentor allows it. |

Every mentee gets a **unique ID** such as `M-3F9A2C1B`. It is shown on their exam page ("Your mentee ID") and next
to their name in the mentor's dashboard.

---

## 2. Tonight's flow, step by step

### Mentor
1. Open `https://muna-pi.vercel.app/#/dashboard`. The first time, create the admin account with the **setup code**
   (kept in `.vercel/muna-secrets.env`, which is never committed).
2. **Question Bank**: add questions by hand, import them, or use **Generate questions** (AI, see section 4).
3. **Invitations**: choose **Reusable code**, role **Mentee**, set **People who can join** to the class size (up to 100 per code; make a second code for bigger classes),
   then share the **link** with students. (An *Email invite* is single-use and for one person only.)
4. **Assessments → New**:
   - pick questions;
   - leave **All mentees** ticked, so students who join *later* with the code also get the exam;
   - set **Start time** (exam opens) and **End time** (exam closes);
   - choose **When mentees see their marks** (section 5);
   - **Create draft**, check it, then **Publish**.

### Mentee
1. Open the invite link, sign up (name, email, password).
2. Verify the email. Until email sending is set up, the verification link appears on screen right after sign-up.
3. The exam page shows their mentee ID and the exam. Before the start time it says "Opens …" and unlocks by
   itself at the start time (no reload needed). After the end time it closes.

---

## 3. Exams: timing and rules

- **Start / end time** (`available_from` / `available_until`): attempts can only start inside this window. The server
  rejects an end time that is before the start time.
- **Time limit**: optional minutes per attempt. Overdue attempts are submitted automatically from the last autosave.
- **Attempts**: 1–3 per mentee; mentors can grant audited extra attempts.
- **Security**: optional full-screen, camera + face-presence checks (run in the student's browser), start/exit
  passwords, a strike limit, and Safe Exam Browser mode.
- **All mentees**: stored as `assign_all` on the exam. When a mentee is created (invite accepted, added by hand, or
  role changed to Mentee) they are automatically assigned every "all mentees" exam in that workspace.

---

## 4. AI questions (free)

Question Bank → **Generate questions** has two modes:

- **From a topic**: type a topic, e.g. "Photosynthesis for Grade 8".
- **From a file**: upload **PDF, Word (.docx), PowerPoint (.pptx) or text**. The AI writes questions *only* from that
  material.

Then choose question types, how many (1–20), and difficulty: **Easy, Medium, Hard or Mix**. The AI returns drafts;
the mentor ticks the ones to keep and they are added to the question bank.

How the file is handled (`src/lib/extractText.js`): the text is pulled out **in the mentor's browser** (PDFs with
`pdfjs-dist`, Word/PowerPoint with the browser's built-in unzip). Only the text is sent, trimmed to about 12,000
characters so it fits free AI limits and Vercel's 30-second limit. Scanned PDFs (pictures of pages) have no text
and are refused with a clear message.

Which AI is used (`server/lib/questionGenerator.js`): free hosted services, tried in this order, moving on
automatically when one is busy or over its free limit:

| Variable | Free key from |
| :--- | :--- |
| `GROQ_API_KEY` (recommended) | console.groq.com/keys |
| `CEREBRAS_API_KEY` | cloud.cerebras.ai |
| `GEMINI_API_KEY` | aistudio.google.com/apikey |
| `OPENROUTER_API_KEY` | openrouter.ai/keys |
| `MISTRAL_API_KEY` | console.mistral.ai/api-keys |
| `GITHUB_MODELS_TOKEN` | github.com/settings/personal-access-tokens (Models: read) |

With no key set, the Generate button explains that AI is not set up yet.

---

## 5. Marks: when mentees see them, and email

In the exam form, **When mentees see their marks**:

| Option | Meaning |
| :--- | :--- |
| Right after they submit | Mentees see marks and feedback immediately. |
| After the end time | Marks appear once the exam's end time has passed. |
| Only when I release them | Hidden until the mentor clicks **Release results** on the exam. |

**Email marks**: after releasing, the mentor is asked whether to email everyone; there is also an **Email marks**
button on the exam. Each mentee who submitted gets their **best** score (marks and %), a note if written answers
are still being marked, and a link to their answers. Emails go out in small batches so a whole class fits in one
request. The server refuses to email marks that mentees are not allowed to see yet.

Email needs a free SMTP account (see section 7). Without one, the button says email is not set up.

---

## 6. Sign-in with Google / GitHub (optional)

The buttons appear only when these are set: `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` and/or
`GITHUB_CLIENT_ID` + `GITHUB_CLIENT_SECRET`. Email + password sign-up works without them.

- **GitHub**: github.com/settings/developers → **New OAuth App**
  - Homepage URL: `https://muna-pi.vercel.app`
  - Callback URL: `https://muna-pi.vercel.app/api/auth/oauth/github/callback`
- **Google**: console.cloud.google.com → APIs & Services → **Credentials** → Create **OAuth client ID** (Web application)
  - Authorised JavaScript origin: `https://muna-pi.vercel.app`
  - Authorised redirect URI: `https://muna-pi.vercel.app/api/auth/oauth/google/callback`
  - The OAuth consent screen must be set to **External** and **In production** (or add testers), or other people
    cannot sign in.

---

## 7. Hosting (all free, no card)

| Part | Service | Notes |
| :--- | :--- | :--- |
| Website + API | **Vercel** (`api/index.js` runs the Express API as one function) | 30 s per request |
| Database | **Turso** (SQLite in the cloud), database `muna` | each request syncs the latest writes |
| AI | Groq / Gemini / … (section 4) | free daily limits |
| Email | Gmail SMTP with an App Password (~500/day) or Brevo free (300/day) | optional |
| Camera recordings | **Cloudflare R2** (10 GB free), via `RECORDINGS_S3_*` | optional; see systems-config.md |

Vercel has no permanent disk, so camera recordings need R2 (or other S3-compatible storage). Without it, the "Record the camera" option is refused when saving an assessment; face-presence checks still run.

### Deploying or updating

```bash
# one-time logins (open in the browser)
~/.turso/turso auth login
npx vercel login

# deploy (safe to re-run; reuses the database and secrets)
GROQ_API_KEY=gsk_... \
SMTP_URL='smtps://you%40gmail.com:APP_PASSWORD@smtp.gmail.com:465' \
SMTP_FROM='Muna <you@gmail.com>' \
bash scripts/deploy-vercel.sh
```

The script creates the Turso database if needed, stores secrets in `.vercel/muna-secrets.env` (git-ignored),
sets Vercel environment variables, deploys, and checks `/api/health`. Every network step retries a few times, so a
flaky connection does not stop it. Gmail App Passwords need 2-step verification on the Google account; write the
`@` in the email as `%40` inside `SMTP_URL`.

OAuth keys are added in Vercel → Project → Settings → Environment Variables, then redeploy.

---

## 8. Where things live in the code

| Area | Files |
| :--- | :--- |
| Server setup | `server/app.js`, `server/index.js` (local), `api/index.js` (Vercel) |
| Database | `server/db/schema.js`, `server/db/migrations.js`, `server/db/mappers.js` |
| Accounts, invites | `server/routes/auth.js`, `server/routes/invitations.js`, `server/routes/oauth.js` |
| Exams | `server/routes/assessments.js`, `server/lib/assessmentDelivery.js`, `server/routes/learner*.js` |
| AI | `server/routes/questions.js`, `server/lib/questionGenerator.js`, `src/lib/extractText.js` |
| Email | `server/lib/mailer.js` |
| Mentor dashboard | `src/dashboard/` |
| Mentee exam page | `src/LearnerAssessment.jsx`, `src/learner/` |
| Tests | `server/tests/` (`node --test server/tests/*.test.js`) |

---

## 9. Troubleshooting

| Problem | Fix |
| :--- | :--- |
| "This invitation has reached its maximum number of uses" | Create another Reusable code (each allows up to 100 people). |
| A student cannot see the exam | Check it is **Published**, "All mentees" is ticked (or they are selected), and the start time has passed. |
| "Sign in to see your assessments" | The student must log in, and verify their email. |
| AI says it is not set up | Add `GROQ_API_KEY` and redeploy. |
| "All free AI services are busy" | Wait a minute or ask for fewer questions. |
| "Email is not set up yet" | Add `SMTP_URL` and `SMTP_FROM` and redeploy. |
| Google/GitHub buttons missing | Add the OAuth client IDs and secrets (section 6). |
| Site shows "server is not configured" | A required Vercel variable is missing; re-run `scripts/deploy-vercel.sh`. |

import Brand from '../components/ui/Brand'

const LAST_UPDATED = '28 November 2026'
const CONTACT_EMAIL = 'privacy@muna.example.com'

const SUMMARY_CARDS = [
  {
    label: 'Session cookie',
    value: '1 essential cookie (muna.sid), zero ad trackers',
  },
  {
    label: 'Camera proctoring',
    value: 'Off by default; face checks run locally in your browser',
  },
  {
    label: 'AI question drafting',
    value: 'Mentor prompts only — never learner data or answers',
  },
]

const SECTIONS = [
  {
    id: 'about',
    title: '1. About this policy',
    paragraphs: [
      'Muna is a mentor-led assessment platform built around isolated organisation workspaces. This policy explains what personal information Muna collects, why we collect it, how optional exam security features work, who can see your data, and the choices you have.',
      'It applies to workspace owners, administrators, mentors, mentees, and visitors to our web application.',
    ],
  },
  {
    id: 'collect',
    title: '2. Information we collect',
    paragraphs: ['We collect only the information needed to run workspaces, deliver assessments, and support fair human review:'],
    list: [
      'Account and authentication details: your name, email address, email verification status, and organisation memberships. When you sign up with a password, it is stored only as a bcrypt hash, never in plain text. If you sign in with Google or GitHub SSO, we store your verified email and provider subject identifier instead of a password.',
      'Mentee and invitation records: the name, email address, and role entered by an administrator or mentor when creating an invitation or adding a mentee.',
      'Assessment responses and grading data: your submitted and autosaved answers (including freehand vector drawings), timestamps, scores, rubric evaluations, and mentor feedback.',
      'Exam security and integrity signals: during an assessment, Muna may record browser lifecycle and integrity events—such as entering or exiting full screen, switching tabs or losing window focus, clipboard copy/paste or context-menu actions, duplicate tabs, second sign-in sessions, connection interruptions, and early proctor exits—together with server timestamps.',
      'Optional camera proctoring and recordings: when a mentor enables camera proctoring on a specific assessment, Muna uses your webcam locally in your browser to check face presence and covered-lens state and logs resulting integrity events (for example, face missing, multiple faces, or camera stopped). Video and audio chunks (WebM) are recorded and uploaded to the server only if camera recording is explicitly enabled for that assessment.',
      'Audit and review logs: records of administrative and review actions inside an organisation, such as review decisions, extra-attempt grants, member role changes, and CSV result exports.',
    ],
  },
  {
    id: 'use',
    title: '3. How we use your information',
    list: [
      'To create accounts, verify email addresses, authenticate sessions, and enforce organisation boundaries.',
      'To deliver assessments, enforce server-authoritative timers and attempt limits, autosave progress, and release scores and feedback according to mentor settings.',
      'To enable mentors to grade theory and drawing responses and maintain auditable review histories.',
      'To surface integrity events and optional exam recordings for human mentor review—security signals are never used as silent, unreviewable judgements.',
      'To protect against abuse through rate limiting, CSRF verification, and server-side Safe Exam Browser validation.',
    ],
  },
  {
    id: 'sharing',
    title: '4. Who can see your information',
    paragraphs: [
      'Organisations in Muna are tenant-isolated. Only authorised owners, administrators, and mentors in your organisation can view your submissions, scores, integrity timelines, audit entries, and any recorded exam video.',
      'We do not sell your personal information, share it with data brokers, or use it for advertising.',
    ],
  },
  {
    id: 'storage',
    title: '5. Cookies and browser storage',
    paragraphs: [
      'Muna uses one essential session cookie (muna.sid) to keep you signed in across requests. It is HttpOnly, uses strict same-site protection (SameSite=Strict), and is marked Secure in production. We do not use advertising or analytics tracking cookies.',
      'To protect your exam work if your internet connection drops, Muna temporarily stores in-progress answer drafts and unsent integrity event queues in your browser’s localStorage (under muna-draft: and muna-events: keys), and buffers pending recording chunks in IndexedDB (muna-proctoring) until they upload cleanly.',
    ],
  },
  {
    id: 'third-party',
    title: '6. Third-party and optional services',
    list: [
      'Self-hosted assets: fonts and face-detection models are bundled and served directly from Muna without third-party font or vision requests.',
      'Single Sign-On (Google or GitHub): if enabled by your deployment and chosen by you at login or signup, authentication redirects through Google or GitHub using PKCE to verify your identity and email address.',
      'AI question generation (mentor authoring only): Muna drafts questions with either a self-hosted Ollama model or a hosted AI service chosen by the site operator (Groq, Google Gemini, or GitHub Models); only the mentor’s chosen topic, difficulty, question count, question types, and prompt notes are sent. Learner personal information, answers, and recordings are never sent to AI models.',
      'Safe Exam Browser (SEB): when a mentor requires SEB for an assessment, you use the SEB client to load the exam and Muna verifies SEB request headers on the server.',
      'Email delivery (SMTP): in production, verification links are sent via the deployment’s configured SMTP mail provider.',
    ],
  },
  {
    id: 'retention',
    title: '7. How long we keep your information',
    paragraphs: [
      'Account profiles, assessment submissions, integrity logs, audit logs, and any exam recordings are stored in your deployment’s database and recording storage for as long as your organisation uses Muna, and are removed or anonymised when the organisation workspace is closed or upon a verified deletion request, unless applicable law requires longer retention.',
      'Session records expire automatically (8 hours by default), and local browser drafts are cleared once an attempt is finalised and synced.',
    ],
  },
  {
    id: 'security',
    title: '8. How we protect your information',
    list: [
      'Passwords are hashed with bcrypt before storage, and verification/invitation tokens are hashed before persistence.',
      'Authentication and invitation routes are rate-limited to protect against brute-force attempts.',
      'State-changing requests require CSRF tokens paired with protected session cookies.',
      'Access controls and tenant isolation are enforced on the server, and answer keys are never sent to the browser while attempts remain.',
      'Face-presence detection runs locally on your device using a self-hosted MediaPipe model rather than streaming frames to an external vision service.',
    ],
    paragraphs: [
      'No software system can guarantee absolute security, so we design Muna around layered server controls and transparent disclosure of browser-level limits.',
    ],
  },
  {
    id: 'rights',
    title: '9. Your rights',
    paragraphs: [
      'You may request access to the personal information held about you, ask to correct inaccurate details, or request deletion of your account and assessment records where permitted.',
      'If you are in Ghana, you also have rights under the Data Protection Act, 2012 (Act 843), including the right to lodge a complaint with the Data Protection Commission.',
      `To exercise your rights, contact your organisation administrator or email ${CONTACT_EMAIL}.`,
    ],
  },
  {
    id: 'children',
    title: '10. Children and young learners',
    paragraphs: [
      'Mentees may include learners under 18. Organisations that invite young learners are responsible for obtaining any consent required from parents, guardians, or schools before adding them to a Muna workspace.',
    ],
  },
  {
    id: 'changes',
    title: '11. Changes to this policy',
    paragraphs: [
      'When we update this policy to reflect new capabilities or legal requirements, we update the date at the top of this page. For material changes, organisations and users will also be notified in the app or by email.',
    ],
  },
  {
    id: 'contact',
    title: '12. Contact us',
    paragraphs: [`Questions or privacy requests? Contact your organisation administrator or email ${CONTACT_EMAIL}.`],
  },
]

export default function PrivacyPolicy() {
  return (
    <div className="legal-page">
      <header className="legal-header">
        <div className="legal-header-inner">
          <Brand />
          <div className="legal-header-actions">
            <a className="nav-link" href="/faq">FAQ</a>
            <a className="btn btn-outline" href="/">Back to home</a>
          </div>
        </div>
      </header>

      <main className="legal-content">
        <p className="section-badge">Legal</p>
        <h1>Privacy Policy</h1>
        <p className="legal-updated">Last updated: {LAST_UPDATED}</p>

        <div className="legal-summary-grid" aria-label="Privacy highlights">
          {SUMMARY_CARDS.map((card) => (
            <div key={card.label} className="legal-summary-card">
              <span>{card.label}</span>
              <strong>{card.value}</strong>
            </div>
          ))}
        </div>

        <nav className="legal-toc" aria-label="Policy sections">
          {SECTIONS.map(({ id, title }) => (
            <a key={id} href={`#${id}`}>{title}</a>
          ))}
        </nav>

        {SECTIONS.map(({ id, title, paragraphs = [], list = [] }) => (
          <section key={id} id={id} className="legal-section">
            <h2>{title}</h2>
            {paragraphs.map((text) => (
              <p key={text}>{text}</p>
            ))}
            {list.length > 0 && (
              <ul>
                {list.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </main>
    </div>
  )
}

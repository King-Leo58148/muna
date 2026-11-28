import { useState } from 'react'
import Brand from '../components/ui/Brand'

const FAQ_CATEGORIES = [
  {
    id: 'getting-started',
    label: 'Getting started',
    description: 'Workspaces, roles, sign-in options, and joining an assessment.',
    items: [
      {
        q: 'What is Muna?',
        a: 'Muna is a mentor-led assessment platform. Mentors create isolated organisation workspaces, build interactive assessments, invite mentees, and grade submissions. Mentees join by invitation and complete assessments under clear, server-enforced rules.',
      },
      {
        q: 'Who can use Muna?',
        a: 'Workspaces have Owner, Admin, Mentor, and Mentee roles. Owners, Admins, and Mentors manage questions, assessments, invitations, grading, and integrity reviews. Mentees join a workspace to take their assigned assessments and view released feedback.',
      },
      {
        q: 'How do I join as a mentee?',
        a: 'Ask your mentor for an invitation link or code. You can open the invite link directly, click "Join with code" in the navigation bar, or enter the code on the signup page to join your organisation and see assigned assessments.',
      },
      {
        q: 'Can I sign in with Google or GitHub?',
        a: 'Yes, when enabled by your Muna deployment. Single sign-on uses OAuth with PKCE and requires a verified email from the provider. You can also sign up and log in with email and password.',
      },
    ],
  },
  {
    id: 'assessments',
    label: 'Taking assessments',
    description: 'Question formats, attempt limits, timers, and offline recovery.',
    items: [
      {
        q: 'What kinds of questions can an assessment include?',
        a: 'Multiple choice, multi-select (with optional partial credit), true/false, short answer, long-form theory with rubric grading, and freehand vector drawing. Drawing is a native question type with strokes saved directly, not just a file upload.',
      },
      {
        q: 'How many attempts do I get?',
        a: 'Assessments allow up to 3 attempts by default (mentors can configure between 1 and 3). The server counts every started attempt, so refreshing cannot reset them. If you need another try, a mentor can grant an extra attempt, which is recorded in the audit log.',
      },
      {
        q: 'What happens if my internet drops mid-exam?',
        a: 'Your answers are saved both to the server and locally in your browser. If your connection drops, Muna keeps your draft and queues integrity events (and camera recording chunks, if enabled) to sync when you reconnect. Because the timer runs on the server, reconnect as soon as you can to continue.',
      },
      {
        q: 'When will I see my score and feedback?',
        a: 'That depends on the feedback policy your mentor chose: immediately after submission, after the assessment deadline passes, or once your mentor finishes manual review and releases results.',
      },
    ],
  },
  {
    id: 'security',
    label: 'Security & proctoring',
    description: 'Standard mode, strict lockdown, camera monitoring, and Safe Exam Browser.',
    items: [
      {
        q: 'Is Muna "cheat-proof"?',
        a: 'No, and we never claim it is. No web-only tool can guarantee that. Muna uses layered server rules, clear browser signals, and human mentor review rather than silent automated verdicts. For high-stakes exams, mentors can require Safe Exam Browser.',
      },
      {
        q: 'What is the difference between Standard, Strict Web, and SEB modes?',
        a: 'Standard Web mode logs visibility and clipboard events for mentor review without locking you out. Strict Web mode opens a full-screen exam shell, blocks copy/paste and context menus, enforces a violation strike limit, and can require start and exit passwords. Safe Exam Browser (SEB) mode requires the SEB desktop client and rejects ordinary browsers.',
      },
      {
        q: 'What happens if I switch tabs or exit fullscreen during an exam?',
        a: 'Muna records focus-loss, fullscreen-exit, duplicate-tab, and second-session events with server timestamps so your mentor can review them. In Strict Web mode, leaving the exam window or reaching the strike limit can automatically submit and end the attempt.',
      },
      {
        q: 'How does optional camera proctoring work?',
        a: 'Only assessments where your mentor turns on camera proctoring ask for webcam access. Face-presence and covered-lens checks run locally in your browser using a self-hosted detector—raw video frames are only recorded and uploaded if your mentor explicitly enabled camera recording for that assessment.',
      },
      {
        q: 'What is Safe Exam Browser (SEB)?',
        a: 'SEB is a free locked-down browser that restricts other apps during high-stakes exams. When an assessment requires SEB, Muna generates a verified exam configuration and validates the SEB request headers on the server.',
      },
    ],
  },
  {
    id: 'privacy-data',
    label: 'Accounts & privacy',
    description: 'Data access, AI drafting, security protections, and your rights.',
    items: [
      {
        q: 'Who can see my answers and recordings?',
        a: 'Only authorised mentors and administrators within your organisation can view your submissions, scores, integrity timelines, and any recorded exam video. Organisations are strictly isolated from one another.',
        link: { href: '/privacy', label: 'Read our Privacy Policy' },
      },
      {
        q: 'Are my answers or personal details sent to AI tools?',
        a: 'No. Muna’s optional AI question generator is a mentor-side authoring tool that only receives the topic, question count, question types, difficulty, and optional prompt notes entered by the mentor—never learner identities, answers, or recordings.',
      },
      {
        q: 'How is my account protected?',
        a: 'Passwords are stored only as bcrypt hashes, authentication and invitation endpoints are rate-limited, sessions use HttpOnly SameSite=Strict cookies with CSRF protection, and answer keys are never sent to the browser while attempts remain.',
      },
    ],
  },
]

export default function FaqPage() {
  const [activeCategory, setActiveCategory] = useState('all')

  const visibleCategories = activeCategory === 'all'
    ? FAQ_CATEGORIES
    : FAQ_CATEGORIES.filter((category) => category.id === activeCategory)

  return (
    <div className="legal-page">
      <header className="legal-header">
        <div className="legal-header-inner">
          <Brand />
          <div className="legal-header-actions">
            <a className="nav-link" href="/privacy">Privacy Policy</a>
            <a className="btn btn-outline" href="/">Back to home</a>
          </div>
        </div>
      </header>

      <main className="faq-page-content">
        <header className="faq-page-header">
          <p className="section-badge">Help &amp; FAQ</p>
          <h1>Frequently asked questions</h1>
          <p className="faq-page-intro">
            Clear answers about workspaces, assessment rules, offline recovery, proctoring modes, and how Muna handles your data.
          </p>

          <div className="faq-tabs" role="tablist" aria-label="FAQ categories">
            <button
              type="button"
              role="tab"
              aria-selected={activeCategory === 'all'}
              className={`faq-tab${activeCategory === 'all' ? ' active' : ''}`}
              onClick={() => setActiveCategory('all')}
            >
              All topics
            </button>
            {FAQ_CATEGORIES.map((category) => (
              <button
                key={category.id}
                type="button"
                role="tab"
                aria-selected={activeCategory === category.id}
                className={`faq-tab${activeCategory === category.id ? ' active' : ''}`}
                onClick={() => setActiveCategory(category.id)}
              >
                {category.label}
              </button>
            ))}
          </div>
        </header>

        <div className="faq-groups">
          {visibleCategories.map((category) => (
            <section key={category.id} className="faq-group" aria-labelledby={`faq-cat-${category.id}`}>
              <div className="faq-group-header">
                <h2 id={`faq-cat-${category.id}`}>{category.label}</h2>
                <p>{category.description}</p>
              </div>
              <div className="faq-list">
                {category.items.map(({ q, a, link }) => (
                  <details key={q} className="faq-item">
                    <summary>{q}</summary>
                    <p>
                      {a}
                      {link && (
                        <>
                          {' '}
                          <a className="faq-inline-link" href={link.href}>{link.label}</a>.
                        </>
                      )}
                    </p>
                  </details>
                ))}
              </div>
            </section>
          ))}
        </div>

        <aside className="faq-footer-card" aria-label="More resources">
          <div>
            <h2>Looking for data handling details?</h2>
            <p>Read the full Privacy Policy for details on cookies, local browser storage, camera proctoring, and retention.</p>
          </div>
          <div className="faq-footer-actions">
            <a className="btn btn-primary" href="/privacy">Privacy Policy</a>
            <a className="btn btn-outline" href="/">Back to home</a>
          </div>
        </aside>
      </main>
    </div>
  )
}

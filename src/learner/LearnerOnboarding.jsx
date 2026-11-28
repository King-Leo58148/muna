import { useState } from 'react'

const STORAGE_KEY = 'muna-learner-onboarding-dismissed'

function readDismissed() {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function writeDismissed(value) {
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, '1')
    else window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Ignore storage failures.
  }
}

const GUIDE_ITEMS = [
  {
    num: '01',
    title: 'Check the briefing first',
    copy: 'Starting an exam uses 1 attempt and starts the server timer immediately. Refreshing resumes your active attempt.',
  },
  {
    num: '02',
    title: 'Protected if Wi-Fi drops',
    copy: 'Answers autosave to the server and locally on your device, so brief connection drops won’t erase your work.',
  },
  {
    num: '03',
    title: 'Follow exam security rules',
    copy: 'Strict mode tracks tab switches and fullscreen exits toward a strike limit. If camera mode is enabled, allow webcam access first.',
  },
  {
    num: '04',
    title: 'Scores & mentor feedback',
    copy: 'Depending on your assessment settings, results appear right after submission, after the deadline, or once graded by your mentor.',
  },
]

export default function LearnerOnboarding() {
  const [dismissed, setDismissed] = useState(readDismissed)

  const toggle = (next) => {
    writeDismissed(next)
    setDismissed(next)
  }

  if (dismissed) {
    return (
      <div className="learner-guide-collapsed">
        <span>First time taking a Muna assessment?</span>
        <button type="button" className="text-button" onClick={() => toggle(false)}>
          Show exam guide
        </button>
      </div>
    )
  }

  return (
    <section className="learner-guide-card" aria-labelledby="learner-guide-title">
      <div className="learner-guide-head">
        <div>
          <span className="learner-guide-kicker">New here? Quick exam guide</span>
          <h2 id="learner-guide-title">How Muna assessments work</h2>
        </div>
        <button type="button" className="text-button" onClick={() => toggle(true)}>
          Hide guide
        </button>
      </div>

      <div className="learner-guide-grid">
        {GUIDE_ITEMS.map((item) => (
          <div key={item.num} className="learner-guide-item">
            <span className="learner-guide-num">{item.num}</span>
            <div>
              <strong>{item.title}</strong>
              <p>{item.copy}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

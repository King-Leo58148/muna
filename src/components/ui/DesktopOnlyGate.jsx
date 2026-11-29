function PcRequiredGraphic() {
  return (
    <div className="pc-gate-scene" aria-hidden="true">
      <span className="pc-gate-ring pc-gate-ring-1" />
      <span className="pc-gate-ring pc-gate-ring-2" />

      <div className="pc-gate-laptop">
        <div className="pc-gate-screen">
          <div className="pc-gate-topbar">
            <span />
            <span />
            <span />
          </div>
          <div className="pc-gate-lines">
            <i className="line-accent" />
            <i className="line-mid" />
            <i className="line-short" />
          </div>
        </div>
        <div className="pc-gate-base" />
      </div>

      <div className="pc-gate-phone-badge">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="6" y="2" width="12" height="20" rx="2" />
          <path d="m4 4 16 16" />
        </svg>
      </div>
    </div>
  )
}

/**
 * Animated PC-only notice shown on mobile viewports.
 * In `banner` mode (learner phone view), it warns that tests cannot be taken on phones while letting marks render below.
 * In `screen` mode (mentor dashboard on mobile), it replaces the workspace with a full-card gate.
 */
export default function DesktopOnlyGate({
  mode = 'screen',
  badge = 'Desktop required',
  title,
  description,
  actions = null,
}) {
  if (mode === 'banner') {
    return (
      <section className="pc-gate-banner" aria-labelledby="pc-gate-title">
        <PcRequiredGraphic />
        <div className="pc-gate-copy">
          <span className="pc-gate-badge">{badge}</span>
          <h2 id="pc-gate-title">{title}</h2>
          <p>{description}</p>
        </div>
      </section>
    )
  }

  return (
    <main className="admin-auth-screen pc-gate-screen-wrap">
      <section className="admin-auth-card pc-gate-card" aria-labelledby="pc-gate-title">
        <PcRequiredGraphic />
        <span className="pc-gate-badge">{badge}</span>
        <h1 id="pc-gate-title">{title}</h1>
        <p className="pc-gate-desc">{description}</p>
        {actions && <div className="pc-gate-actions">{actions}</div>}
      </section>
    </main>
  )
}

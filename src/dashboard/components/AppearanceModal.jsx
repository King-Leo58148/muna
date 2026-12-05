import Icon from '../DashboardIcon'

const THEMES = [
  { id: 'light', label: 'Light', caption: 'Crisp daylight workspace' },
  { id: 'dark', label: 'Dark', caption: 'Low-glare grading mode' },
  { id: 'contrast', label: 'High contrast', caption: 'Sharper borders & text' },
]

const ACCENTS = [
  { id: 'violet', label: 'Violet', color: '#5543cc' },
  { id: 'ocean', label: 'Ocean', color: '#0f5c8c' },
  { id: 'emerald', label: 'Emerald', color: '#1b6b4b' },
  { id: 'amber', label: 'Amber', color: '#b45309' },
]

export default function AppearanceModal({ prefs, onUpdate, onReset, onClose }) {
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <section className="modal-card appearance-modal" role="dialog" aria-modal="true" aria-labelledby="appearance-title">
        <div className="modal-heading">
          <div>
            <p className="eyebrow">PREFERENCES</p>
            <h2 id="appearance-title">Customize appearance</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close appearance settings">
            <Icon name="close" />
          </button>
        </div>

        <div className="appearance-groups">
          <div className="appearance-group">
            <span className="appearance-label">Theme</span>
            <div className="appearance-choice-grid">
              {THEMES.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  aria-pressed={prefs.theme === theme.id}
                  className={`appearance-choice${prefs.theme === theme.id ? ' selected' : ''}`}
                  onClick={() => onUpdate('theme', theme.id)}
                >
                  <strong>{theme.label}</strong>
                  <small>{theme.caption}</small>
                </button>
              ))}
            </div>
          </div>

          <div className="appearance-group">
            <span className="appearance-label">Accent colour</span>
            <div className="appearance-swatch-row">
              {ACCENTS.map((accent) => (
                <button
                  key={accent.id}
                  type="button"
                  aria-pressed={prefs.accent === accent.id}
                  className={`appearance-swatch${prefs.accent === accent.id ? ' selected' : ''}`}
                  onClick={() => onUpdate('accent', accent.id)}
                >
                  <span className="swatch-dot" style={{ background: accent.color }} aria-hidden="true" />
                  <span>{accent.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="appearance-row-split">
            <div className="appearance-group">
              <span className="appearance-label">Layout density</span>
              <div className="appearance-segmented">
                <button
                  type="button"
                  aria-pressed={prefs.density === 'comfortable'}
                  className={prefs.density === 'comfortable' ? 'active' : ''}
                  onClick={() => onUpdate('density', 'comfortable')}
                >
                  Comfortable
                </button>
                <button
                  type="button"
                  aria-pressed={prefs.density === 'compact'}
                  className={prefs.density === 'compact' ? 'active' : ''}
                  onClick={() => onUpdate('density', 'compact')}
                >
                  Compact
                </button>
              </div>
            </div>

            <div className="appearance-group">
              <span className="appearance-label">Text size</span>
              <div className="appearance-segmented">
                <button
                  type="button"
                  aria-pressed={prefs.fontScale === 'default'}
                  className={prefs.fontScale === 'default' ? 'active' : ''}
                  onClick={() => onUpdate('fontScale', 'default')}
                >
                  Default
                </button>
                <button
                  type="button"
                  aria-pressed={prefs.fontScale === 'large'}
                  className={prefs.fontScale === 'large' ? 'active' : ''}
                  onClick={() => onUpdate('fontScale', 'large')}
                >
                  Large
                </button>
              </div>
            </div>
          </div>

          <label className="appearance-toggle">
            <span>
              <strong>Reduce animations</strong>
              <small>Disable slide and hover motion across dashboard views</small>
            </span>
            <input
              type="checkbox"
              checked={prefs.reducedMotion}
              onChange={(event) => onUpdate('reducedMotion', event.target.checked)}
            />
          </label>
        </div>

        <div className="modal-actions">
          <button type="button" className="button button-secondary" onClick={onReset}>
            Reset defaults
          </button>
          <button type="button" className="button button-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </section>
    </div>
  )
}

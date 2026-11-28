import Icon from '../DashboardIcon'
import StatCard from '../components/StatCard'
import AnswerTable from '../components/AnswerTable'
import WorkspaceOnboarding from '../components/WorkspaceOnboarding'

// Receives the `dashboard` context bag from AdminDashboard.jsx.
export default function Overview({ dashboard }) {
  const { answers, summary, pendingAnswers, unresolvedFlags, navigate, openQuestionModal, openTour, selectAnswer, admin } = dashboard
  // Round the scale up to a multiple of 4 so every quarter gridline label is an exact integer.
  const chartMax = Math.max(4, Math.ceil(Math.max(0, ...summary.weeklyActivity.map((item) => item.count)) / 4) * 4)
  const today = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date())
  const firstName = (admin?.name || 'Admin').trim().split(/\s+/)[0]
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'

  return (
    <>
      <div className="welcome-row">
        <div><p className="eyebrow">{today.toUpperCase()}</p><h1>{greeting}, {firstName} <span>✦</span></h1><p className="subheading">Here&apos;s what&apos;s happening with your assessments today.</p></div>
        <div className="welcome-actions">
          <button type="button" className="button button-secondary" onClick={openTour}>Workspace tour</button>
          <button className="button button-primary" onClick={() => { navigate('Question bank'); openQuestionModal() }}><Icon name="plus" size={17} /> Create question</button>
        </div>
      </div>
      <WorkspaceOnboarding dashboard={dashboard} />
      <div className="stat-grid">
        <StatCard label="Total students" value={summary.totalStudents.toLocaleString()} change="Current roster" icon="users" tone="blue" />
        <StatCard label="Questions in bank" value={summary.totalQuestions.toLocaleString()} change="Saved questions" icon="book" tone="purple" />
        <StatCard label="Awaiting review" value={pendingAnswers.toString()} change="Needs your attention" icon="clock" tone="amber" />
        <StatCard label="Integrity flags" value={unresolvedFlags.toString()} change="Require careful review" icon="shield" tone="rose" />
      </div>
      <div className="overview-grid">
        <section className="panel activity-panel">
          <div className="panel-heading"><div><h2>Assessment activity</h2><p>Submissions over the past week</p></div><span className="chart-range">Last 7 days</span></div>
          <div className="chart" role="img" aria-label="Bar chart showing assessment activity across the week">
            <div className="chart-grid"><span>{chartMax}</span><span>{chartMax * 0.75}</span><span>{chartMax * 0.5}</span><span>{chartMax * 0.25}</span><span>0</span></div>
            <div className="chart-bars">{summary.weeklyActivity.map(({ day, count }) => <div className="chart-column" key={day}><div className="bar-track"><span className="bar" style={{ height: `${count === 0 ? 2 : Math.max(8, count / chartMax * 100)}%` }} /></div><span className="chart-day">{day}</span></div>)}</div>
          </div>
        </section>
        <section className="panel attention-panel">
          <div className="panel-heading"><div><h2>Needs your attention</h2><p>Items waiting for a review</p></div><span className="attention-count">{pendingAnswers + unresolvedFlags}</span></div>
          <button className="attention-item" onClick={() => navigate('Answer review')}><span className="attention-icon amber"><Icon name="file" /></span><span><strong>{pendingAnswers} answers to review</strong><small>Student submissions are waiting</small></span><span className="chevron">›</span></button>
          <button className="attention-item" onClick={() => navigate('Integrity flags')}><span className="attention-icon rose"><Icon name="shield" /></span><span><strong>{unresolvedFlags} integrity signals</strong><small>Review the context before deciding</small></span><span className="chevron">›</span></button>
          <div className="review-note"><Icon name="alert" size={16} /><span>Integrity signals are prompts for review, not proof of misconduct.</span></div>
        </section>
      </div>
      <section className="panel recent-panel">
        <div className="panel-heading"><div><h2>Recent submissions</h2><p>Latest student activity</p></div><button className="text-button" onClick={() => navigate('Answer review')}>View all <span>→</span></button></div>
        <AnswerTable answers={answers.slice(0, 4)} onSelect={selectAnswer} />
      </section>
    </>
  )
}

import { CheckCircle2, Clock, Lock } from '../icons'

export default function Hero() {
  return (
    <section id="features" className="hero-section">
      <div className="content-wrap hero-layout">
        <div className="hero-copy">
          <h1 className="hero-title">See what your learners <em>really know.</em></h1>
          <p className="hero-sub">
            Create assessments with drawing, written responses, and quick checks. Assign them from one workspace and review the work behind each answer.
          </p>
          <div className="hero-cta-group">
            <a className="btn btn-primary btn-lg" href="/signup">Create a workspace</a>
            <a className="btn btn-outline btn-lg" href="#studio">Try a question</a>
          </div>
        </div>
        <div className="hero-preview">
          <div className="hero-preview-heading">
            <span>Assessment preview</span>
            <span><Clock size={15} /> 25 minutes</span>
          </div>
          <div className="hero-preview-body">
            <p className="hero-preview-subject">Environmental science</p>
            <h2>What helps a city stay cooler?</h2>
            <ul className="hero-options">
              <li><span>A</span> Darker rooftops</li>
              <li className="hero-answer"><span>B</span> More shade trees <CheckCircle2 size={18} /></li>
              <li><span>C</span> Wider asphalt roads</li>
            </ul>
          </div>
          <div className="hero-preview-footer"><Lock size={15} /> Server-enforced attempt limits</div>
        </div>
      </div>
    </section>
  )
}

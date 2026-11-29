import Brand from './ui/Brand'

export default function Footer() {
  return (
    <footer className="footer">
      <div className="content-wrap">
        <div className="footer-top">
          <div className="footer-brand">
            <Brand />
            <p>
              A mentor-led assessment platform with interactive question types and secure exam delivery.
            </p>
          </div>

          <div className="footer-links">
            <div className="footer-col">
              <h3 className="footer-col-title">Platform</h3>
              <ul>
                <li><a href="#studio">Question Studio</a></li>
                <li><a href="#security">Security Model</a></li>
                <li><a href="#workspaces">Workspaces</a></li>
                <li><a href="/faq">FAQ</a></li>
              </ul>
            </div>

            <div className="footer-col">
              <h3 className="footer-col-title">Architecture</h3>
              <ul>
                <li><a href="https://github.com/nonydev27/muna" target="_blank" rel="noreferrer" aria-disabled="true">GitHub Repository</a></li>
                <li><a href="https://www.safeexambrowser.org" target="_blank" rel="noreferrer" aria-disabled="true">Safe Exam Browser</a></li>
              </ul>
            </div>

            <div className="footer-col">
              <h3 className="footer-col-title">Legal</h3>
              <ul>
                <li><a href="/privacy">Privacy Policy</a></li>
              </ul>
            </div>
          </div>
        </div>

        <div className="footer-bottom">
          <div>Muna · Mentor-led assessments</div>
        </div>
      </div>
    </footer>
  )
}

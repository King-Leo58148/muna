import { useState } from 'react'
import { ArrowRight } from '../icons'
import apiRequest from '../dashboard/services/adminApi'
import { normalizeInvitationCode } from '../lib/invitationCode'

export default function JoinBanner() {
  const [joinCode, setJoinCode] = useState('')
  const [checking, setChecking] = useState(false)
  const [joinStatus, setJoinStatus] = useState(null)

  const handleJoinSubmit = async (e) => {
    e.preventDefault()
    const token = normalizeInvitationCode(joinCode)
    if (!token) return
    setChecking(true)
    setJoinStatus(null)
    try {
      const { invitation } = await apiRequest(`/invitations/${encodeURIComponent(token)}`)
      setJoinStatus({
        valid: true,
        token,
        orgName: invitation.organisationName,
        role: invitation.role,
      })
    } catch (error) {
      setJoinStatus({
        valid: false,
        message: error.message || 'Invalid or expired invitation code. Please verify with your mentor.',
      })
    } finally {
      setChecking(false)
    }
  }

  return (
    <section className="cta-banner" aria-labelledby="join-banner-title">
      <div className="content-wrap">
        <div className="cta-box">
          <h2 id="join-banner-title">Ready to begin an assessment?</h2>
          <p>
            If your mentor provided a Workspace ID, invitation code, or link, enter it below to join your workspace and access assigned assessments.
          </p>

          <form onSubmit={handleJoinSubmit} className="code-input-form">
            <label htmlFor="join-code-input" className="sr-only">
              Workspace ID or invitation code
            </label>
            <input
              id="join-code-input"
              type="text"
              className="code-input"
              placeholder="Paste Workspace ID, invitation code, or link"
              value={joinCode}
              onChange={(e) => { setJoinCode(e.target.value); setJoinStatus(null) }}
              autoComplete="off"
            />
            <button type="submit" className="btn btn-white" disabled={checking}>
              {checking ? 'Checking…' : <>Verify Code <ArrowRight size={16} /></>}
            </button>
          </form>

          <div aria-live="polite">
            {joinStatus && (
              joinStatus.valid ? (
                <div style={{ background: 'rgba(255,255,255,0.15)', padding: '14px 20px', borderRadius: '8px', display: 'inline-flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '20px', fontSize: '14px' }}>
                  <span>✓ <strong>{joinStatus.orgName}</strong> found (joining as {joinStatus.role}).</span>
                  <a className="btn btn-white" href={`/invite/${encodeURIComponent(joinStatus.token)}`}>
                    Continue to join <ArrowRight size={15} />
                  </a>
                </div>
              ) : (
                <div style={{ background: 'rgba(220, 38, 38, 0.25)', padding: '12px 20px', borderRadius: '8px', display: 'inline-block', marginTop: '20px', fontSize: '14px' }}>
                  {joinStatus.message}
                </div>
              )
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

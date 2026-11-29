import { formatDateTime } from '../dashboard/format'
import ResultReview from './ResultReview'

/** Read-only marks and feedback view shown to mentees on mobile phones. */
export default function MobileMarksView({ assessments }) {
  if (!Array.isArray(assessments) || assessments.length === 0) {
    return (
      <div className="learner-empty-state">
        <h2>No assessments or marks yet</h2>
        <p>Once your mentor assigns assessments and you complete them on a PC, your marks will appear here.</p>
      </div>
    )
  }

  return (
    <section className="mobile-marks-section" aria-labelledby="mobile-marks-title">
      <div className="mobile-marks-head">
        <h2 id="mobile-marks-title">Your marks &amp; feedback</h2>
        <span>{assessments.length} {assessments.length === 1 ? 'assessment' : 'assessments'}</span>
      </div>

      <div className="mobile-marks-list">
        {assessments.map((assessment) => {
          const submission = assessment.latestSubmission
          const active = assessment.activeAttempt

          return (
            <article key={assessment.id} className="mobile-mark-card">
              <div className="mobile-mark-top">
                <div>
                  <h3>{assessment.title}</h3>
                  <small>
                    {assessment.attemptCount} of {assessment.maxAttempts} attempts used
                  </small>
                </div>
                {submission ? (
                  submission.resultsVisible ? (
                    <span className="mobile-score-pill">
                      {submission.score}
                    </span>
                  ) : (
                    <span className="mobile-score-pill pending">
                      Pending release
                    </span>
                  )
                ) : active ? (
                  <span className="mobile-score-pill active">
                    In progress (resume on PC)
                  </span>
                ) : (
                  <span className="mobile-score-pill idle">
                    Not taken yet
                  </span>
                )}
              </div>

              {submission && (
                <div className="mobile-mark-meta">
                  <span>Submitted {formatDateTime(submission.submittedAt)}</span>
                  {submission.needsManualGrading && (
                    <span> · Includes items awaiting mentor marking</span>
                  )}
                  {!submission.resultsVisible && (
                    <p className="mobile-mark-note">
                      Marks are hidden until released under your mentor&apos;s feedback policy.
                    </p>
                  )}
                </div>
              )}

              {!submission && active && (
                <p className="mobile-mark-note">
                  You have an active attempt on this assessment. Open Muna on a PC or laptop to continue it.
                </p>
              )}

              {submission?.resultsVisible && submission.review?.length > 0 && (
                <details className="mobile-mark-details">
                  <summary>View question breakdown</summary>
                  <ResultReview review={submission.review} />
                </details>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}

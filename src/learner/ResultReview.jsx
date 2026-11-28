const STATUS_COPY = {
  correct: 'Correct',
  partial: 'Partly correct',
  incorrect: 'Incorrect',
  pending: 'Awaiting mentor marking',
}

/** Per-question breakdown shown after submission: the learner's answer, points, and what was wrong. */
export default function ResultReview({ review }) {
  if (!Array.isArray(review) || review.length === 0) return null
  const wrong = review.filter((item) => item.status === 'incorrect' || item.status === 'partial').length
  return (
    <section className="result-review" aria-labelledby="result-review-title">
      <h3 id="result-review-title">
        Your answers{wrong > 0 ? ` · ${wrong} to review` : ' · all correct'}
      </h3>
      <ol>
        {review.map((item) => (
          <li key={item.questionId} className={`result-item result-${item.status}`}>
            <div className="result-item-head">
              <span className="result-status">{STATUS_COPY[item.status]}</span>
              <span className="result-points">{item.earnedPoints} / {item.maxPoints} pts</span>
            </div>
            <p className="result-prompt">{item.prompt}</p>
            <p className="result-answer"><span>Your answer:</span> {item.yourAnswer}</p>
            {item.correctAnswer && (
              <p className="result-correct"><span>Correct answer:</span> {item.correctAnswer}</p>
            )}
          </li>
        ))}
      </ol>
      {review.some((item) => (item.status === 'incorrect' || item.status === 'partial') && !item.correctAnswer && item.type !== 'theory') && (
        <p className="result-note">Correct answers are shown once you have used all your attempts.</p>
      )}
    </section>
  )
}

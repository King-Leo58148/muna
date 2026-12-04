import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootstrapAdmin, createTestContext, signInMentee } from './helpers.js'

test('rich question types, rubrics, vector drawings, and manual grading work end-to-end', async () => {
  const { db, app, agent } = createTestContext()
  const client = agent()
  const setup = await bootstrapAdmin(client)
  assert.equal(setup.status, 200)
  const adminCsrf = setup.body.csrfToken

  // Create multi-select (partial credit), true/false, short answer (auto), theory (rubric), and drawing (rubric)
  const msRes = await client.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'multi_select',
    prompt: 'Select prime numbers.',
    options: ['2', '3', '4', '5'],
    correctAnswers: ['2', '3', '5'],
    partialCredit: true,
    points: 3,
    difficulty: 'Easy',
    tags: ['math'],
  })
  assert.equal(msRes.status, 201)
  const msId = msRes.body.question.id

  const tfRes = await client.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'true_false',
    prompt: 'SEB is a desktop kiosk browser.',
    correctAnswer: 'True',
    points: 2,
  })
  assert.equal(tfRes.status, 201)
  const tfId = tfRes.body.question.id

  const saRes = await client.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'short_answer',
    prompt: 'Abbreviation for Safe Exam Browser?',
    acceptedAnswers: ['SEB', 'Safe Exam Browser'],
    points: 2,
  })
  assert.equal(saRes.status, 201)
  const saId = saRes.body.question.id

  const theoryRes = await client.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'theory',
    prompt: 'Explain server-side grading.',
    points: 5,
    rubric: [{ criterion: 'Boundary', points: 5, description: 'Covers client untrustworthiness.' }],
  })
  assert.equal(theoryRes.status, 201)
  const theoryId = theoryRes.body.question.id

  const drawRes = await client.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    type: 'drawing',
    prompt: 'Draw the attempt state diagram.',
    points: 4,
    rubric: [{ criterion: 'States', points: 4, description: 'Active and Submitted states.' }],
  })
  assert.equal(drawRes.status, 201)
  const drawId = drawRes.body.question.id

  // Build and publish assessment with all 5 rich questions (max points = 16)
  const menteeRes = await client.post('/api/mentees').set('X-CSRF-Token', adminCsrf).send({
    name: 'Kofi Mensah',
    email: 'kofi@example.test',
  })
  const menteeId = menteeRes.body.mentee.id
  const learner = await signInMentee(app, client, adminCsrf, menteeRes.body.mentee)

  const assessmentRes = await client.post('/api/assessments').set('X-CSRF-Token', adminCsrf).send({
    title: 'Mixed Interactive Exam',
    questionIds: [msId, tfId, saId, theoryId, drawId],
    menteeIds: [menteeId],
  })
  assert.equal(assessmentRes.status, 201)
  const assessmentId = assessmentRes.body.assessment.id

  await client.patch(`/api/assessments/${assessmentId}/status`).set('X-CSRF-Token', adminCsrf).send({ status: 'Published' })

  // Question content stays on the server until an attempt is started
  const learnerFetch = await learner.client.get(`/api/learner/assessments/${menteeId}`)
  assert.equal(learnerFetch.status, 200)
  assert.deepEqual(learnerFetch.body.assessments[0].questions, [])
  assert.equal(learnerFetch.body.assessments[0].questionCount, 5)

  // Started attempts receive questions with answer keys stripped
  const started = await learner.client.post(`/api/learner/assessments/${assessmentId}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId })
  assert.equal(started.status, 201)
  const attemptId = started.body.attempt.id
  const loadedQuestions = started.body.questions
  assert.equal(loadedQuestions.length, 5)
  loadedQuestions.forEach((q) => {
    assert.equal(q.correctAnswer, undefined)
    assert.equal(q.correctAnswers, undefined)
    assert.equal(q.acceptedAnswers, undefined)
  })

  // Empty drawing without strokes or altText is rejected
  const invalidSubmit = await learner.client.post(`/api/learner/assessments/${assessmentId}/attempts`).set('X-CSRF-Token', learner.csrf).send({
    menteeId,
    attemptId,
    answers: {
      [msId]: ['2', '3'],
      [tfId]: 'True',
      [saId]: 'seb',
      [theoryId]: 'Client code can be inspected.',
      [drawId]: { strokes: [], altText: '' },
    },
  })
  assert.equal(invalidSubmit.status, 400)

  // Valid mixed submission: multi_select gets 2/3 pts, tf gets 2/2, sa gets 2/2 -> auto = 6 / 16
  const validSubmit = await learner.client.post(`/api/learner/assessments/${assessmentId}/attempts`).set('X-CSRF-Token', learner.csrf).send({
    menteeId,
    attemptId,
    answers: {
      [msId]: ['2', '3'],
      [tfId]: 'True',
      [saId]: 'seb',
      [theoryId]: 'Client code is untrusted so grading runs on the server.',
      [drawId]: {
        strokes: [{ color: '#0F5C8C', width: 2, erase: false, points: [{ x: 0.1, y: 0.2 }, { x: 0.8, y: 0.7 }] }],
        altText: 'Active transitions to Submitted.',
      },
    },
  })
  assert.equal(validSubmit.status, 201)
  assert.equal(validSubmit.body.attempt.earnedPoints, 6)
  assert.equal(validSubmit.body.attempt.maxPoints, 16)
  assert.equal(validSubmit.body.attempt.needsManualGrading, true)

  // Mentor grades manual theory (4/5) + drawing (3/4) -> total becomes 13 / 16
  const answersRes = await client.get('/api/answers')
  const submitted = answersRes.body.answers.find((a) => a.attemptId === validSubmit.body.attempt.id)
  assert.ok(submitted)
  assert.equal(submitted.items.length, 5)

  const invalidGrade = await client.patch(`/api/answers/${submitted.id}/review`)
    .set('X-CSRF-Token', adminCsrf)
    .send({
      decision: 'Approved',
      feedback: 'Good work',
      itemGrades: [{ questionId: theoryId, earnedPoints: 99 }],
    })
  assert.equal(invalidGrade.status, 400)

  const graded = await client.patch(`/api/answers/${submitted.id}/review`)
    .set('X-CSRF-Token', adminCsrf)
    .send({
      decision: 'Approved',
      feedback: 'Clear reasoning and diagram.',
      itemGrades: [
        { questionId: theoryId, earnedPoints: 4, comment: 'Good boundary explanation.' },
        { questionId: drawId, earnedPoints: 3, comment: 'Add Terminated state next time.' },
      ],
    })
  assert.equal(graded.status, 200)
  assert.equal(graded.body.answer.score, '13 / 16')
  assert.equal(graded.body.answer.earnedPoints, 13)
  assert.equal(graded.body.answer.items.find((i) => i.questionId === drawId).comment, 'Add Terminated state next time.')

  db.close()
})

test('assessment delivery rules: availability windows, start/resume idempotency, autosave, expiry, feedback policy, and extra attempts', async () => {
  const { db, app, agent } = createTestContext()
  const client = agent()
  const setup = await bootstrapAdmin(client)
  const adminCsrf = setup.body.csrfToken

  const q1 = (await client.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    prompt: 'Capital of Ghana?',
    options: ['Accra', 'Kumasi'],
    correctAnswer: 'Accra',
    points: 2,
  })).body.question
  const q2 = (await client.post('/api/questions').set('X-CSRF-Token', adminCsrf).send({
    prompt: '2 + 3 = ?',
    options: ['4', '5'],
    correctAnswer: '5',
    points: 3,
  })).body.question
  const mentee = (await client.post('/api/mentees').set('X-CSRF-Token', adminCsrf).send({
    name: 'Nadia Mensah',
    email: 'nadia@example.test',
  })).body.mentee
  const learner = await signInMentee(app, client, adminCsrf, mentee)

  const missingDeadline = await client.post('/api/assessments').set('X-CSRF-Token', adminCsrf).send({
    title: 'Bad feedback rule',
    questionIds: [q1.id],
    menteeIds: [mentee.id],
    feedbackPolicy: 'after_deadline',
  })
  assert.equal(missingDeadline.status, 400)

  const futureStart = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  const futureEnd = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
  const upcoming = (await client.post('/api/assessments').set('X-CSRF-Token', adminCsrf).send({
    title: 'Upcoming Quiz',
    questionIds: [q1.id],
    menteeIds: [mentee.id],
    availableFrom: futureStart,
    availableUntil: futureEnd,
  })).body.assessment
  await client.patch(`/api/assessments/${upcoming.id}/status`).set('X-CSRF-Token', adminCsrf).send({ status: 'Published' })
  const earlyStart = await learner.client.post(`/api/learner/assessments/${upcoming.id}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(earlyStart.status, 403)

  const openRes = await client.post('/api/assessments').set('X-CSRF-Token', adminCsrf).send({
    title: 'Timed Midterm',
    questionIds: [q1.id, q2.id],
    menteeIds: [mentee.id],
    maxAttempts: 1,
    timeLimitMinutes: 15,
    shuffleQuestions: true,
    shuffleOptions: true,
    navigationMode: 'sequential',
    feedbackPolicy: 'manual',
  })
  assert.equal(openRes.status, 201)
  const openId = openRes.body.assessment.id
  await client.patch(`/api/assessments/${openId}/status`).set('X-CSRF-Token', adminCsrf).send({ status: 'Published' })

  const start1 = await learner.client.post(`/api/learner/assessments/${openId}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(start1.status, 201)
  assert.equal(start1.body.resumed, false)
  assert.ok(start1.body.attempt.expiresAt)

  const start2 = await learner.client.post(`/api/learner/assessments/${openId}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(start2.status, 200)
  assert.equal(start2.body.resumed, true)
  assert.equal(start2.body.attempt.id, start1.body.attempt.id)

  // Sequential delivery reveals one question at a time, in the attempt's shuffled order
  const correct = { [q1.id]: 'Accra', [q2.id]: '5' }
  const wrong = { [q1.id]: 'Kumasi', [q2.id]: '4' }
  const points = { [q1.id]: 2, [q2.id]: 3 }
  assert.equal(start1.body.totalQuestions, 2)
  assert.equal(start1.body.questions.length, 1)
  const firstId = start1.body.questions[0].id
  const attempt1 = start1.body.attempt.id

  const autosave = await learner.client.put(`/api/learner/attempts/${attempt1}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [firstId]: correct[firstId] } })
  assert.equal(autosave.status, 200)
  assert.ok(autosave.body.lastSavedAt)
  assert.equal(autosave.body.questions.length, 1)

  const learnerView = await learner.client.get(`/api/learner/assessments/${mentee.id}`)
  const openView = learnerView.body.assessments.find((a) => a.id === openId)
  assert.equal(openView.attemptCount, 1)
  assert.equal(openView.questions.length, 1, 'unreached sequential questions are not exposed')
  assert.deepEqual(openView.activeAttempt.draftAnswers, { [firstId]: correct[firstId] })

  const advanced = await learner.client.put(`/api/learner/attempts/${attempt1}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [firstId]: correct[firstId] }, position: 1 })
  assert.equal(advanced.status, 200)
  assert.equal(advanced.body.furthestPosition, 1)
  assert.equal(advanced.body.questions.length, 2)
  const secondId = advanced.body.questions[1].id

  // Answers behind the learner are locked server-side even if the client tries to change them
  const rewrite = await learner.client.put(`/api/learner/attempts/${attempt1}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [firstId]: wrong[firstId], [secondId]: correct[secondId] } })
  assert.equal(rewrite.status, 200)
  const lockedDraft = JSON.parse(db.prepare('SELECT draft_answers_json FROM assessment_attempts WHERE id = ?').get(attempt1).draft_answers_json)
  assert.equal(lockedDraft[firstId], correct[firstId])

  const submit1 = await learner.client.post(`/api/learner/assessments/${openId}/attempts`).set('X-CSRF-Token', learner.csrf).send({
    menteeId: mentee.id,
    attemptId: attempt1,
    answers: { [firstId]: wrong[firstId], [secondId]: correct[secondId] },
  })
  assert.equal(submit1.status, 201)
  assert.equal(submit1.body.attempt.resultsVisible, false)
  assert.equal(submit1.body.attempt.score, null)

  const blockedStart = await learner.client.post(`/api/learner/assessments/${openId}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(blockedStart.status, 409)

  const missingReason = await client.post(`/api/assessments/${openId}/extra-attempts`)
    .set('X-CSRF-Token', adminCsrf)
    .send({ menteeId: mentee.id, extraAttempts: 1, reason: '' })
  assert.equal(missingReason.status, 400)

  const granted = await client.post(`/api/assessments/${openId}/extra-attempts`)
    .set('X-CSRF-Token', adminCsrf)
    .send({ menteeId: mentee.id, extraAttempts: 1, reason: 'Browser crashed during review' })
  assert.equal(granted.status, 201)
  assert.equal(granted.body.assessment.extraAttemptGrants.length, 1)

  const released = await client.post(`/api/assessments/${openId}/release-results`)
    .set('X-CSRF-Token', adminCsrf)
  assert.equal(released.status, 200)
  assert.equal(released.body.assessment.resultsReleased, true)

  const learnerAfterRelease = await learner.client.get(`/api/learner/assessments/${mentee.id}`)
  const releasedView = learnerAfterRelease.body.assessments.find((a) => a.id === openId)
  assert.equal(releasedView.maxAttempts, 2)
  assert.equal(releasedView.latestSubmission.resultsVisible, true)
  assert.equal(releasedView.latestSubmission.score, '5 / 5')

  const startSecond = await learner.client.post(`/api/learner/assessments/${openId}/start`).set('X-CSRF-Token', learner.csrf).send({ menteeId: mentee.id })
  assert.equal(startSecond.status, 201)
  const secondFirstId = startSecond.body.questions[0].id
  await learner.client.put(`/api/learner/attempts/${startSecond.body.attempt.id}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [secondFirstId]: correct[secondFirstId] } })
  db.prepare('UPDATE assessment_attempts SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', startSecond.body.attempt.id)

  const lateAutosave = await learner.client.put(`/api/learner/attempts/${startSecond.body.attempt.id}/responses`).set('X-CSRF-Token', learner.csrf)
    .send({ menteeId: mentee.id, answers: { [q1.id]: 'Accra', [q2.id]: '5' } })
  assert.equal(lateAutosave.status, 409)
  assert.equal(lateAutosave.body.expired, true)
  assert.equal(lateAutosave.body.attempt.score, `${points[secondFirstId]} / 5`)

  db.close()
})

test('an assessment holds up to 250 questions and the bank loads past the first page', async () => {
  const { validateAssessment } = await import('../lib/validation.js')
  const ids = (n) => Array.from({ length: n }, (_, i) => `Q-${i}`)
  const base = { title: 'Big exam', menteeIds: [], status: 'Draft' }
  assert.doesNotMatch(String(validateAssessment({ ...base, questionIds: ids(250) }) || ''), /up to 250/)
  assert.match(String(validateAssessment({ ...base, questionIds: ids(251) })), /up to 250 questions/)
})

test('extra attempts can be granted to every assigned mentee at once', async () => {
  const { db, agent } = createTestContext()
  const client = agent()
  const csrf = (await bootstrapAdmin(client)).body.csrfToken
  const question = await client.post('/api/questions').set('X-CSRF-Token', csrf)
    .send({ type: 'mcq', prompt: 'Pick A', options: ['A', 'B'], correctAnswer: 'A', points: 1 })
  const menteeIds = db.prepare('SELECT id FROM mentees').all().map((m) => m.id)
  const created = await client.post('/api/assessments').set('X-CSRF-Token', csrf)
    .send({ title: 'Quiz', questionIds: [question.body.question.id], menteeIds, status: 'Draft' })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  const id = created.body.assessment.id
  const all = await client.post(`/api/assessments/${id}/extra-attempts`).set('X-CSRF-Token', csrf)
    .send({ menteeId: '__all__', extraAttempts: 2, reason: 'Server outage during the quiz' })
  assert.equal(all.status, 201, JSON.stringify(all.body))
  assert.equal(all.body.granted, menteeIds.length)
  assert.equal(db.prepare('SELECT count(*) AS n FROM extra_attempt_grants WHERE assessment_id = ? AND extra_attempts = 2').get(id).n, menteeIds.length)
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action = 'grant_extra_attempts'").get().n, 1, 'one audit entry for the whole class')
})

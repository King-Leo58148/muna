import { sendScheduleEmails } from './assessments.js'

/**
 * Daily reminder run (Vercel Cron calls this with "Authorization: Bearer $CRON_SECRET").
 * Emails mentees about every announced or published assessment that opens within the next 36 hours, once.
 */
export function registerReminderRoute(router, db, { onScheduleEmail, cronSecret }) {
  router.get('/cron/reminders', async (req, res, next) => {
    try {
      if (!cronSecret || req.get('authorization') !== `Bearer ${cronSecret}`) {
        res.status(401).json({ error: 'Unauthorized.' })
        return
      }
      const now = new Date()
      const soon = new Date(now.getTime() + 36 * 60 * 60 * 1000)
      const due = db.prepare(`
        SELECT * FROM assessments
        WHERE reminder_sent_at IS NULL AND available_from IS NOT NULL
          AND available_from > ? AND available_from <= ?
          AND (status = 'Published' OR (status = 'Draft' AND announced_at IS NOT NULL))
      `).all(now.toISOString(), soon.toISOString())
      let sent = 0
      let failed = 0
      for (const assessment of due) {
        const outcome = await sendScheduleEmails(db, assessment, assessment.organisation_id, onScheduleEmail, 'reminder')
        sent += outcome.sent
        failed += outcome.failed
        db.prepare('UPDATE assessments SET reminder_sent_at = ? WHERE id = ?').run(now.toISOString(), assessment.id)
      }
      res.json({ assessments: due.length, sent, failed })
    } catch (error) {
      next(error)
    }
  })
}

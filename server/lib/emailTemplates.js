// Branded HTML emails for Muna. Table layout + inline styles so they render in Gmail, Outlook and phone apps.

const BRAND = {
  night: '#221a3d',
  accent: '#5543cc',
  lime: '#c9f6a8',
  ink: '#211b36',
  muted: '#655d76',
  field: '#f8f7fc',
  rule: '#e5dff0',
  font: "'Plus Jakarta Sans', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character])
}

function origin(appBaseUrl) {
  return String(appBaseUrl || '').trim().replace(/\/+$/, '')
}

/**
 * Wrap email content in the Muna layout.
 * `blocks` are trusted HTML strings built with escapeHtml; `button` is { label, href }.
 */
export function renderEmail({ appBaseUrl, preheader = '', heading, blocks = [], button, footnote = '' }) {
  const base = origin(appBaseUrl)
  // The Muna logo (brain over an M). Listed on its own line so it stacks above the
  // wordmark when the email client strips the second image, and sized so a
  // blocked-image placeholder keeps the header readable.
  const logo = base
    ? `<img src="${escapeHtml(base)}/apple-touch-icon.png" width="48" height="48" alt="Muna logo" style="display:block;border:0;border-radius:12px;margin:0 0 10px">`
    : ''
  const wordmark = `<div style="font-family:${BRAND.font};font-size:22px;font-weight:800;letter-spacing:-0.3px;color:#ffffff">Muna</div>`
  const header = (logo + wordmark) || `<div style="font-family:${BRAND.font};font-size:22px;font-weight:800;color:#ffffff">Muna</div>`
  const buttonHtml = button ? `
          <tr><td style="padding:8px 0 4px">
            <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
              <td style="border-radius:10px;background:${BRAND.accent}">
                <a href="${escapeHtml(button.href)}" style="display:inline-block;padding:14px 28px;font-family:${BRAND.font};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px">${escapeHtml(button.label)}</a>
              </td>
            </tr></table>
          </td></tr>
          <tr><td style="padding:16px 0 0;font-family:${BRAND.font};font-size:12px;line-height:1.6;color:${BRAND.muted}">
            Button not working? Copy this link into your browser:<br>
            <a href="${escapeHtml(button.href)}" style="color:${BRAND.accent};word-break:break-all">${escapeHtml(button.href)}</a>
          </td></tr>` : ''

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(heading)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.field}">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${BRAND.field}">
    <tr><td align="center" style="padding:32px 16px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px">
        <tr><td style="background:${BRAND.night};border-radius:16px 16px 0 0;padding:22px 28px">
          ${header}
        </td></tr>
        <tr><td style="height:4px;background:${BRAND.lime};font-size:0;line-height:0">&nbsp;</td></tr>
        <tr><td style="background:#ffffff;border:1px solid ${BRAND.rule};border-top:0;border-radius:0 0 16px 16px;padding:32px 28px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
            <tr><td style="font-family:${BRAND.font};font-size:24px;line-height:1.3;font-weight:800;color:${BRAND.ink};padding-bottom:16px">${escapeHtml(heading)}</td></tr>
            ${blocks.map((block) => `<tr><td style="font-family:${BRAND.font};font-size:16px;line-height:1.6;color:${BRAND.ink};padding-bottom:16px">${block}</td></tr>`).join('\n            ')}
            ${buttonHtml}
          </table>
        </td></tr>
        <tr><td style="padding:20px 28px;font-family:${BRAND.font};font-size:12px;line-height:1.6;color:${BRAND.muted};text-align:center">
          ${footnote ? `${escapeHtml(footnote)}<br>` : ''}Sent by Muna, online assessments for mentors and mentees.${base ? `<br><a href="${escapeHtml(base)}" style="color:${BRAND.muted}">${escapeHtml(base.replace(/^https?:\/\//, ''))}</a>` : ''}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`
}

export function verificationEmail({ appBaseUrl, name, link }) {
  return {
    subject: 'Verify your email for Muna',
    text: [
      `Hi ${name || 'there'},`,
      '',
      'Welcome to Muna! Confirm your email address to finish setting up your account:',
      link,
      '',
      'This link expires in 24 hours. If you did not create a Muna account, you can ignore this email.',
    ].join('\n'),
    html: renderEmail({
      appBaseUrl,
      preheader: 'One click to finish setting up your Muna account.',
      heading: 'Confirm your email',
      blocks: [
        `Hi ${escapeHtml(name || 'there')},`,
        'Welcome to Muna! Confirm your email address to finish setting up your account and see your assessments.',
      ],
      button: { label: 'Confirm my email', href: link },
      footnote: 'This link expires in 24 hours. If you did not create a Muna account, you can ignore this email.',
    }),
  }
}

export function passwordResetEmail({ appBaseUrl, name, link }) {
  return {
    subject: 'Reset your Muna password',
    text: [
      `Hi ${name || 'there'},`,
      '',
      'We received a request to reset your Muna password. Choose a new one here:',
      link,
      '',
      'This link expires in 1 hour. If you did not ask for this, you can ignore this email; your password stays the same.',
    ].join('\n'),
    html: renderEmail({
      appBaseUrl,
      preheader: 'Choose a new password for your Muna account.',
      heading: 'Reset your password',
      blocks: [
        `Hi ${escapeHtml(name || 'there')},`,
        'We received a request to reset your Muna password. Click the button below to choose a new one.',
      ],
      button: { label: 'Choose a new password', href: link },
      footnote: 'This link expires in 1 hour. If you did not ask for this, you can ignore this email; your password stays the same.',
    }),
  }
}

export function invitationEmail({ appBaseUrl, role, organisationName, inviterName, link }) {
  const org = organisationName || 'a Muna workspace'
  const inviter = inviterName ? `${inviterName} invited you` : 'You have been invited'
  const roleText = role || 'Member'
  return {
    subject: `You're invited to ${org} on Muna`,
    text: [
      `${inviter} to join ${org} as a ${roleText}.`,
      '',
      'Accept the invitation:',
      link,
      '',
      'If you were not expecting this invitation, you can ignore this email.',
    ].join('\n'),
    html: renderEmail({
      appBaseUrl,
      preheader: `${inviter} to join ${org} on Muna.`,
      heading: `Join ${org}`,
      blocks: [
        `${escapeHtml(inviter)} to join <strong>${escapeHtml(org)}</strong> on Muna as a <strong>${escapeHtml(roleText)}</strong>.`,
        'Create your account (or sign in) to get started. It only takes a minute.',
      ],
      button: { label: 'Accept invitation', href: link },
      footnote: 'If you were not expecting this invitation, you can ignore this email.',
    }),
  }
}

export function resultEmail({ appBaseUrl, name, assessmentTitle, organisationName, earned, max, pending, link }) {
  const percent = max > 0 ? Math.round((earned / max) * 100) : 0
  const scoreLine = `${earned} / ${max} marks (${percent}%)`
  const where = organisationName ? ` in ${organisationName}` : ''
  const pendingLine = pending ? 'Some written answers are still being marked, so this score may go up.' : ''
  const scoreCard = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${BRAND.field};border:1px solid ${BRAND.rule};border-radius:12px">
                <tr><td style="padding:20px 22px;font-family:${BRAND.font}">
                  <div style="font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${BRAND.muted}">Your score</div>
                  <div style="font-size:36px;font-weight:800;color:${BRAND.accent};line-height:1.2;padding-top:4px">${percent}%</div>
                  <div style="font-size:15px;color:${BRAND.ink}">${escapeHtml(`${earned} of ${max} marks`)}</div>
                </td></tr>
              </table>`
  return {
    subject: `Your result: ${assessmentTitle}`,
    text: [
      `Hi ${name || 'there'},`,
      '',
      `Your result for "${assessmentTitle}"${where} is ready.`,
      `Score: ${scoreLine}`,
      pendingLine,
      '',
      'See your answers and feedback:',
      link,
    ].join('\n'),
    html: renderEmail({
      appBaseUrl,
      preheader: `You scored ${percent}% on ${assessmentTitle}.`,
      heading: 'Your result is ready',
      blocks: [
        `Hi ${escapeHtml(name || 'there')},`,
        `Your result for <strong>${escapeHtml(assessmentTitle)}</strong>${escapeHtml(where)} is ready.`,
        scoreCard,
        ...(pendingLine ? [`<span style="color:${BRAND.muted}">${escapeHtml(pendingLine)}</span>`] : []),
      ],
      button: { label: 'See my answers', href: link },
    }),
  }
}

function formatWhen(iso, timeZone) {
  if (!iso) return ''
  try {
    return new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone }).format(new Date(iso))
  } catch {
    return iso
  }
}

/** "An exam has been set" (kind 'announce') or "Your exam is coming up" (kind 'reminder'). */
export function scheduleEmail({ appBaseUrl, kind, name, assessmentTitle, course, organisationName, availableFrom, availableUntil, timeLimitMinutes, link, timeZone = 'Africa/Accra' }) {
  const reminder = kind === 'reminder'
  const opens = formatWhen(availableFrom, timeZone)
  const closes = formatWhen(availableUntil, timeZone)
  const label = course ? `${course}: ${assessmentTitle}` : assessmentTitle
  const where = organisationName ? ` in ${organisationName}` : ''
  const details = [
    opens ? `Opens: ${opens}` : 'Opens: your mentor will publish it soon',
    closes ? `Closes: ${closes}` : '',
    timeLimitMinutes ? `Time limit: ${timeLimitMinutes} minutes` : '',
  ].filter(Boolean)
  const intro = reminder
    ? `This is a reminder that "${label}"${where} is coming up.`
    : `Your mentor has set "${label}"${where}.`
  const card = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${BRAND.field};border:1px solid ${BRAND.rule};border-radius:12px">
                <tr><td style="padding:18px 22px;font-family:${BRAND.font};font-size:15px;line-height:1.7;color:${BRAND.ink}">
                  <div style="font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${BRAND.muted}">${escapeHtml(course || 'Assessment')}</div>
                  <div style="font-size:20px;font-weight:800;color:${BRAND.accent};padding:2px 0 8px">${escapeHtml(assessmentTitle)}</div>
                  ${details.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}
                </td></tr>
              </table>`
  return {
    subject: reminder ? `Reminder: ${label} is coming up` : `New assessment set: ${label}`,
    text: [`Hi ${name || 'there'},`, '', intro, '', ...details, '', 'Open your assessments:', link].join('\n'),
    html: renderEmail({
      appBaseUrl,
      preheader: opens ? `${label} opens ${opens}.` : `${label} has been set.`,
      heading: reminder ? 'Your assessment is coming up' : 'A new assessment has been set',
      blocks: [
        `Hi ${escapeHtml(name || 'there')},`,
        escapeHtml(intro),
        card,
        'Make sure you can sit it on a PC or laptop with a stable connection.',
      ],
      button: { label: 'View my assessments', href: link },
      footnote: 'You are receiving this because your mentor assigned you this assessment on Muna.',
    }),
  }
}

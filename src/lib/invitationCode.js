/** Accept either a raw invitation code or a full pasted `/invite/<token>` link. */
export function normalizeInvitationCode(value) {
  const trimmed = String(value || '').trim()
  const match = trimmed.match(/\/invite\/([^/?#\s]+)/)
  if (!match) return trimmed
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

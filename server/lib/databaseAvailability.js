export const DATABASE_RETRY_SECONDS = 30
export const DATABASE_UNAVAILABLE_MESSAGE = 'Muna’s database is temporarily unavailable. Please try again later.'

export function isDatabaseAccessBlocked(error) {
  return /Operation was blocked|SQL read operations are forbidden|SQL write operations are forbidden/i.test(error?.message || '')
}

import { useCallback, useState } from 'react'

export const DEFAULT_APPEARANCE = {
  theme: 'light',       // 'light' | 'dark' | 'contrast'
  accent: 'violet',     // 'violet' | 'ocean' | 'emerald' | 'amber'
  density: 'comfortable', // 'comfortable' | 'compact'
  fontScale: 'default', // 'default' | 'large'
  reducedMotion: false,
}

function storageKey(userId) {
  return `muna-dashboard-appearance:${userId || 'default'}`
}

function readPrefs(userId) {
  try {
    const raw = window.localStorage.getItem(storageKey(userId))
    if (!raw) return DEFAULT_APPEARANCE
    const parsed = JSON.parse(raw)
    return {
      theme: ['light', 'dark', 'contrast'].includes(parsed.theme) ? parsed.theme : DEFAULT_APPEARANCE.theme,
      accent: ['violet', 'ocean', 'emerald', 'amber'].includes(parsed.accent) ? parsed.accent : DEFAULT_APPEARANCE.accent,
      density: ['comfortable', 'compact'].includes(parsed.density) ? parsed.density : DEFAULT_APPEARANCE.density,
      fontScale: ['default', 'large'].includes(parsed.fontScale) ? parsed.fontScale : DEFAULT_APPEARANCE.fontScale,
      reducedMotion: Boolean(parsed.reducedMotion),
    }
  } catch {
    return DEFAULT_APPEARANCE
  }
}

function writePrefs(userId, prefs) {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(prefs))
  } catch {
    // Ignore storage unavailability (private browsing / quota).
  }
}

/** Persist and manage per-user dashboard appearance preferences. */
export function useDashboardAppearance(userId) {
  const [state, setState] = useState(() => ({
    userId: userId || 'default',
    prefs: readPrefs(userId),
  }))

  const activeUserId = userId || 'default'
  const prefs = state.userId === activeUserId ? state.prefs : readPrefs(activeUserId)

  const updatePref = useCallback((key, value) => {
    setState((current) => {
      const base = current.userId === activeUserId ? current.prefs : readPrefs(activeUserId)
      const next = { ...base, [key]: value }
      writePrefs(activeUserId, next)
      return { userId: activeUserId, prefs: next }
    })
  }, [activeUserId])

  const resetPrefs = useCallback(() => {
    writePrefs(activeUserId, DEFAULT_APPEARANCE)
    setState({ userId: activeUserId, prefs: DEFAULT_APPEARANCE })
  }, [activeUserId])

  return { prefs, updatePref, resetPrefs }
}

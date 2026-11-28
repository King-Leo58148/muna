export const SECURITY_EVENT_LABELS = {
  fullscreen_entered: 'Entered full-screen',
  fullscreen_exited: 'Exited full-screen',
  visibility_hidden: 'Page hidden (tab/app switch or minimized)',
  visibility_visible: 'Returned to assessment page',
  window_blur: 'Window lost focus',
  window_focus: 'Window regained focus',
  clipboard_copy: 'Copy or cut attempted',
  clipboard_paste: 'Paste attempted',
  context_menu: 'Right-click menu attempted',
  multiple_tabs: 'Assessment open in another tab',
  session_mismatch: 'Attempt used from a second sign-in session',
}

export function securityEventLabel(eventType) {
  return SECURITY_EVENT_LABELS[eventType] || eventType
}

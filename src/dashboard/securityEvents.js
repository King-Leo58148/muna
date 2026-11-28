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
  face_missing: 'Left the camera view (or camera covered)',
  multiple_faces: 'More than one person on camera',
  camera_stopped: 'Camera turned off',
  connection_lost: 'Internet connection lost',
  connection_restored: 'Internet connection restored',
  proctor_exit: 'Left the exam with the exit password',
  violation_strike: 'Strike counted',
}

export function securityEventLabel(eventType) {
  return SECURITY_EVENT_LABELS[eventType] || eventType
}

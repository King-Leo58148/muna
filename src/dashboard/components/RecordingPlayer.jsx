import { useEffect, useState } from 'react'
import apiRequest from '../services/adminApi'

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** Plays an attempt's proctoring recording. Each part is one camera session (a reload starts a new part). */
export default function RecordingPlayer({ attemptId }) {
  const [meta, setMeta] = useState(null)

  useEffect(() => {
    if (!attemptId) return undefined
    let active = true
    apiRequest(`/attempts/${encodeURIComponent(attemptId)}/recording/meta`)
      .then((payload) => { if (active) setMeta(payload) })
      .catch(() => { if (active) setMeta({ available: false }) })
    return () => { active = false }
  }, [attemptId])

  if (!meta?.available) return null
  return (
    <div className="history-list recording-player">
      <strong>Camera recording ({formatSize(meta.bytes)})</strong>
      {meta.segments.map(({ segment }, index) => (
        <figure key={segment}>
          {meta.segments.length > 1 && <figcaption>Part {index + 1}</figcaption>}
          <video
            controls
            preload="metadata"
            src={`/api/attempts/${encodeURIComponent(attemptId)}/recording?segment=${segment}`}
          />
        </figure>
      ))}
    </div>
  )
}

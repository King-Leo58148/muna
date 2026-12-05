import { useEffect, useRef, useState } from 'react'
import apiRequest from '../services/adminApi'

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * Download one recording part in batches (each reply stays under the hosting limit) and join them into a
 * playable WebM. `onProgress(bytesSoFar)` reports progress.
 */
async function loadPart(attemptId, segment, onProgress) {
  const parts = []
  let loaded = 0
  let start = 0
  while (start !== null) {
    const response = await fetch(
      `/api/attempts/${encodeURIComponent(attemptId)}/recording?segment=${segment}&start=${start}`,
      { credentials: 'same-origin' },
    )
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}))
      throw new Error(payload.error || 'The recording could not be loaded.')
    }
    const blob = await response.blob()
    parts.push(blob)
    loaded += blob.size
    onProgress(loaded)
    const next = response.headers.get('X-Recording-Next')
    start = next === null ? null : Number(next)
  }
  return new Blob(parts, { type: 'video/webm' })
}

function RecordingPart({ attemptId, segment, label }) {
  const [state, setState] = useState({ status: 'idle', loaded: 0, url: '', error: '' })
  const urlRef = useRef('')

  useEffect(() => () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current)
  }, [])

  async function load() {
    setState({ status: 'loading', loaded: 0, url: '', error: '' })
    try {
      const blob = await loadPart(attemptId, segment, (loaded) => setState((current) => ({ ...current, loaded })))
      urlRef.current = URL.createObjectURL(blob)
      setState({ status: 'ready', loaded: blob.size, url: urlRef.current, error: '' })
    } catch (error) {
      setState({ status: 'error', loaded: 0, url: '', error: error.message })
    }
  }

  return (
    <figure>
      {label && <figcaption>{label}</figcaption>}
      {state.status === 'ready' ? (
        <>
          <video controls preload="metadata" src={state.url} />
          <a className="button button-secondary recording-download" href={state.url} download={`muna-${attemptId}-part${segment + 1}.webm`}>
            Download video
          </a>
        </>
      ) : (
        <div className="recording-load">
          <button type="button" className="button button-secondary" onClick={load} disabled={state.status === 'loading'}>
            {state.status === 'loading' ? `Loading… ${formatSize(state.loaded)}` : state.status === 'error' ? 'Try again' : 'Load video'}
          </button>
          {state.error && <span className="recording-error" role="alert">{state.error}</span>}
        </div>
      )}
    </figure>
  )
}

/** Plays an attempt's proctoring recording. Each part is one camera session (a reload starts a new part). */
export default function RecordingPlayer({ attemptId }) {
  const [meta, setMeta] = useState(null)

  useEffect(() => {
    if (!attemptId) return undefined
    let active = true
    apiRequest(`/attempts/${encodeURIComponent(attemptId)}/recording/meta`)
      .then((payload) => { if (active) setMeta(payload) })
      .catch((error) => { if (active) setMeta({ available: false, error: error.message }) })
    return () => { active = false }
  }, [attemptId])

  if (meta?.error) {
    return (
      <div className="history-list recording-player">
        <strong>Camera recording</strong>
        <span className="recording-error" role="alert">{meta.error}</span>
      </div>
    )
  }
  if (!meta?.available) return null
  return (
    <div className="history-list recording-player">
      <strong>Camera recording ({formatSize(meta.bytes)})</strong>
      {meta.segments.map(({ segment }, index) => (
        <RecordingPart
          key={segment}
          attemptId={attemptId}
          segment={segment}
          label={meta.segments.length > 1 ? `Part ${index + 1}` : ''}
        />
      ))}
    </div>
  )
}

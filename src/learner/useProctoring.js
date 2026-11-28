import { useCallback, useEffect, useRef, useState } from 'react'

const DETECT_INTERVAL_MS = 700
/** A face must be missing this long before it counts, so a glance down at notes or a sneeze is not a strike. */
const FACE_MISSING_MS = 4000
const MULTIPLE_FACES_MS = 3000
/** Average brightness below this (0-255) means the lens is covered or the room is dark. */
const DARK_FRAME_LEVEL = 18
const RECORD_SLICE_MS = 10000

let detectorPromise = null

/** Load the self-hosted MediaPipe face detector once; resolves to null when the browser cannot run it. */
function loadFaceDetector() {
  if (!detectorPromise) {
    detectorPromise = import('@mediapipe/tasks-vision')
      .then(async ({ FaceDetector, FilesetResolver }) => {
        const fileset = await FilesetResolver.forVisionTasks('/mediapipe/wasm')
        return FaceDetector.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: '/mediapipe/blaze_face_short_range.tflite' },
          runningMode: 'VIDEO',
          minDetectionConfidence: 0.5,
        })
      })
      .catch(() => null)
  }
  return detectorPromise
}

function pickRecorderType() {
  if (typeof MediaRecorder === 'undefined') return null
  for (const type of ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp8', 'video/webm']) {
    if (MediaRecorder.isTypeSupported(type)) return type
  }
  return ''
}

/** Each recorder session (e.g. after a reload) gets its own segment so the files stay playable. */
function nextSegment(attemptId) {
  const key = `muna-rec-segment:${attemptId}`
  try {
    const next = (Number(window.localStorage.getItem(key)) || 0) + 1
    window.localStorage.setItem(key, String(next))
    return Math.min(next - 1, 99)
  } catch {
    return Math.floor(Math.random() * 90) + 5
  }
}

/**
 * Camera proctoring for an exam: keeps the camera on, watches for the learner leaving the frame,
 * and records low-bitrate video in chunks. `onViolation(eventType, detail)` reports integrity events;
 * `onChunk(seq, blob, attemptId)` receives recording chunks to upload or queue.
 */
export default function useProctoring({ attemptId, enabled, record, onViolation, onChunk }) {
  const [cameraState, setCameraState] = useState('off') // off | requesting | live | denied | error
  const [faceState, setFaceState] = useState('unknown') // unknown | ok | missing | multiple | covered | unavailable
  const streamRef = useRef(null)
  const videoRef = useRef(null)
  const onViolationRef = useRef(onViolation)
  const onChunkRef = useRef(onChunk)

  useEffect(() => {
    onViolationRef.current = onViolation
    onChunkRef.current = onChunk
  }, [onViolation, onChunk])

  /** Ask for the camera (call from a click so the permission prompt is allowed). */
  const startCamera = useCallback(async () => {
    if (streamRef.current?.active) return true
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState('error')
      return false
    }
    setCameraState('requesting')
    const video = { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 12, max: 15 }, facingMode: 'user' }
    try {
      let stream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video, audio: record })
      } catch (error) {
        if (!record) throw error
        // Recording still works video-only if the microphone is refused or missing.
        stream = await navigator.mediaDevices.getUserMedia({ video, audio: false })
      }
      streamRef.current = stream
      setCameraState('live')
      return true
    } catch (error) {
      setCameraState(error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? 'denied' : 'error')
      return false
    }
  }, [record])

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setCameraState('off')
  }, [])

  // Attach the stream to the preview element whenever either changes.
  useEffect(() => {
    if (videoRef.current && streamRef.current && videoRef.current.srcObject !== streamRef.current) {
      videoRef.current.srcObject = streamRef.current
      videoRef.current.play().catch(() => {})
    }
  })

  // Report the camera being switched off or unplugged.
  useEffect(() => {
    if (!enabled || cameraState !== 'live' || !streamRef.current) return undefined
    const track = streamRef.current.getVideoTracks()[0]
    if (!track) return undefined
    const onEnded = () => {
      setCameraState('error')
      onViolationRef.current?.('camera_stopped', 'The camera stopped during the exam')
    }
    track.addEventListener('ended', onEnded)
    return () => track.removeEventListener('ended', onEnded)
  }, [enabled, cameraState])

  // Face presence: MediaPipe when available, plus a covered-lens brightness check that needs no model.
  useEffect(() => {
    if (!enabled || cameraState !== 'live') return undefined
    let cancelled = false
    let detector = null
    let missingSince = 0
    let multipleSince = 0
    let missingReported = false
    let multipleReported = false
    const canvas = document.createElement('canvas')
    canvas.width = 32
    canvas.height = 24
    const context = canvas.getContext('2d', { willReadFrequently: true })

    loadFaceDetector().then((loaded) => {
      if (cancelled) return
      detector = loaded
      if (!loaded) setFaceState('unavailable')
    })

    const tick = () => {
      const video = videoRef.current
      if (!video || video.readyState < 2) return
      const now = performance.now()
      let faces = null
      let covered
      try {
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
        let total = 0
        for (let i = 0; i < pixels.length; i += 4) total += (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3
        covered = total / (pixels.length / 4) < DARK_FRAME_LEVEL
      } catch {
        covered = false
      }
      if (detector && !covered) {
        try {
          faces = detector.detectForVideo(video, now).detections.length
        } catch {
          faces = null
        }
      }
      const absent = covered || faces === 0
      if (absent) {
        missingSince ||= now
        setFaceState(covered ? 'covered' : 'missing')
        if (!missingReported && now - missingSince >= FACE_MISSING_MS) {
          missingReported = true
          onViolationRef.current?.('face_missing', covered ? 'Camera covered or too dark' : 'No face visible on camera')
        }
      } else {
        missingSince = 0
        missingReported = false
      }
      if (faces !== null && faces > 1) {
        multipleSince ||= now
        setFaceState('multiple')
        if (!multipleReported && now - multipleSince >= MULTIPLE_FACES_MS) {
          multipleReported = true
          onViolationRef.current?.('multiple_faces', `${faces} faces visible on camera`)
        }
      } else {
        multipleSince = 0
        multipleReported = false
      }
      if (!absent && faces !== null && faces <= 1) setFaceState('ok')
      if (!absent && faces === null) setFaceState(detector ? 'unknown' : 'unavailable')
    }
    const timer = window.setInterval(tick, DETECT_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [enabled, cameraState])

  // Chunked recording: small pieces upload as the exam goes, so a crash or lost connection loses little.
  useEffect(() => {
    if (!enabled || !record || cameraState !== 'live' || !attemptId || !streamRef.current) return undefined
    const mimeType = pickRecorderType()
    if (mimeType === null) return undefined
    let recorder
    try {
      recorder = new MediaRecorder(streamRef.current, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: 180_000,
        audioBitsPerSecond: 24_000,
      })
    } catch {
      return undefined
    }
    const segment = nextSegment(attemptId)
    let index = 0
    recorder.ondataavailable = (event) => {
      if (event.data?.size > 0 && index < 9999) {
        // Pass the attempt explicitly: the final chunk arrives after the exam UI has already closed.
        onChunkRef.current?.(segment * 10000 + index, event.data, attemptId)
        index += 1
      }
    }
    recorder.start(RECORD_SLICE_MS)
    return () => {
      if (recorder.state !== 'inactive') recorder.stop()
    }
  }, [enabled, record, cameraState, attemptId])

  return { cameraState, faceState, startCamera, stopCamera, videoRef }
}

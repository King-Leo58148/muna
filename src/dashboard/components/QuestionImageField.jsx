import { useState } from 'react'
import apiRequest, { requestCsrfToken } from '../services/adminApi'

const MAX_SIDE = 1800

/** Shrink big photos so uploads stay fast; diagrams keep their sharp edges as WebP. */
async function toDataUrl(file) {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const context = canvas.getContext('2d')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const webp = canvas.toDataURL('image/webp', 0.9)
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.9)
}

/** Attach one image (a circuit, map, graph…) to a question. Drop a file or pick one. */
export default function QuestionImageField({ imageId, onChange }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)

  async function upload(file) {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setError('Choose an image file (PNG, JPEG, WebP or GIF).')
      return
    }
    setBusy(true)
    setError('')
    try {
      const dataUrl = await toDataUrl(file)
      const { csrfToken } = await requestCsrfToken()
      const result = await apiRequest('/question-images', { method: 'POST', body: { dataUrl }, csrfToken })
      onChange(result.id)
    } catch (uploadError) {
      setError(uploadError.message || 'The image could not be uploaded.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="form-label question-image-field">
      <span>Image <span className="assessment-optional">(optional: a diagram, circuit or photo the question refers to)</span></span>
      {imageId ? (
        <div className="question-image-preview">
          <img src={`/api/question-images/${imageId}`} alt="Question attachment" />
          <button type="button" className="small-button" onClick={() => onChange(null)}>Remove image</button>
        </div>
      ) : (
        <label
          className={`question-image-drop${dragging ? ' is-dragging' : ''}`}
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => { event.preventDefault(); setDragging(false); upload(event.dataTransfer.files?.[0]) }}
        >
          <input type="file" accept="image/*" className="sr-only" onChange={(event) => { upload(event.target.files?.[0]); event.target.value = '' }} />
          {busy ? 'Uploading…' : 'Drop an image here or click to choose'}
        </label>
      )}
      {error && <small className="inline-message error-message" role="alert">{error}</small>}
    </div>
  )
}

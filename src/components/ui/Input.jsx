export default function Input({ id, label, hint, error, ...inputProps }) {
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ') || undefined
  return (
    <div className={`form-field${error ? ' form-field-invalid' : ''}`}>
      <label className="form-label" htmlFor={id}>{label}</label>
      <input
        className="form-input"
        id={id}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={describedBy}
        {...inputProps}
      />
      {error && <p className="form-error" id={`${id}-error`} role="alert">{error}</p>}
      {hint && <p className="form-hint" id={`${id}-hint`}>{hint}</p>}
    </div>
  )
}

export default function Brand({ className = '' }) {
  return (
    <a className={`muna-brand ${className}`} href="/" aria-label="Muna home">
      <img src="/favicon.svg" width="36" height="36" alt="" />
      <span>Muna</span>
    </a>
  )
}

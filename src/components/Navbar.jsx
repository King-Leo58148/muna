import Brand from './ui/Brand'
import { useEffect, useState } from 'react'
import { Menu, X } from '../icons'

export default function Navbar({ onOpenModal }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const closeMenu = () => setMenuOpen(false)
  const toggleMenu = () => setMenuOpen((open) => !open)

  useEffect(() => {
    if (!menuOpen) return undefined
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') closeMenu()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [menuOpen])

  return (
    <header className="navbar">
      <div className="content-wrap nav-content">
        <Brand />

        <nav className="nav-links" aria-label="Primary">
          <a href="#studio" className="nav-link">Question Studio</a>
          <a href="#security" className="nav-link">Exam security</a>
          <a href="#workspaces" className="nav-link">Workspaces</a>
          <a href="/faq" className="nav-link">FAQ</a>
          <a href="/faq" className="nav-link">FAQ</a>
          <a href="#/dashboard" className="nav-link">Dashboard</a>
        </nav>

        <div className="nav-actions">
          <a className="btn btn-outline" href="/login">Log in</a>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => onOpenModal('join')}
          >
            Join with code
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onOpenModal('mentor')}
          >
            Mentor portal
          </button>
          <button
            type="button"
            className="nav-menu-btn"
            aria-expanded={menuOpen}
            aria-controls="mobile-nav-menu"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={toggleMenu}
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </div>

      <div id="mobile-nav-menu" className="mobile-menu" hidden={!menuOpen}>
        <nav className="mobile-menu-links" aria-label="Primary mobile">
          <a href="#studio" onClick={closeMenu}>Question Studio</a>
          <a href="#security" onClick={closeMenu}>Exam security</a>
          <a href="#workspaces" onClick={closeMenu}>Workspaces</a>
          <a href="/faq" onClick={closeMenu}>FAQ</a>
          {/* <a href="/faq" onClick={closeMenu}>FAQ</a> */}
          <a href="#/dashboard" onClick={closeMenu}>Dashboard</a>
          <a href="/login" onClick={closeMenu}>Log in</a>
          <button type="button" onClick={() => { closeMenu(); onOpenModal('join') }}>Join with code</button>
          <button type="button" onClick={() => { closeMenu(); onOpenModal('mentor') }}>Mentor portal</button>
        </nav>
      </div>
    </header>
  )
}

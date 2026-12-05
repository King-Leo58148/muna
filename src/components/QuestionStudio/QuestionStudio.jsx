import { useRef, useState } from 'react'
import { PenTool, FileText, CheckCircle2, HelpCircle } from '../../icons'
import { useIsMobileViewport } from '../../lib/useIsMobileViewport'
import CanvasQuestion from './CanvasQuestion'
import TheoryQuestion from './TheoryQuestion'
import McqQuestion from './McqQuestion'
import ShortAnswerQuestion from './ShortAnswerQuestion'
import TrueFalseQuestion from './TrueFalseQuestion'

const TABS = [
  { id: 'canvas', label: 'Freehand Drawing', Icon: PenTool },
  { id: 'theory', label: 'Theory & Rubric', Icon: FileText },
  { id: 'mcq', label: 'Multi-Select & MCQ', Icon: CheckCircle2 },
  { id: 'short', label: 'Short Answer', Icon: HelpCircle },
  { id: 'tf', label: 'True / False', Icon: CheckCircle2 },
]

export default function QuestionStudio() {
  const isMobile = useIsMobileViewport()
  const [activeTab, setActiveTab] = useState('canvas')
  const tabRefs = useRef({})

  const visibleTabs = isMobile ? TABS.filter((tab) => tab.id !== 'canvas') : TABS
  const effectiveTab = isMobile && activeTab === 'canvas' ? 'mcq' : activeTab

  const activateTab = (id) => {
    setActiveTab(id)
    tabRefs.current[id]?.focus()
  }

  const handleTablistKeyDown = (e) => {
    const idx = visibleTabs.findIndex((t) => t.id === effectiveTab)
    let next = null
    if (e.key === 'ArrowRight') next = (idx + 1) % visibleTabs.length
    else if (e.key === 'ArrowLeft') next = (idx - 1 + visibleTabs.length) % visibleTabs.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = visibleTabs.length - 1
    if (next === null) return
    e.preventDefault()
    activateTab(visibleTabs[next].id)
  }

  return (
    <section id="studio" className="showcase-section" aria-labelledby="studio-title">
      <div className="content-wrap">
        <div className="section-header">
          <div className="section-badge">Live Interactive Preview</div>
          <h2 className="section-title" id="studio-title">The First-Class Question Studio</h2>
          <p className="section-desc">
            {isMobile
              ? 'Try interactive question types below. Full drawing and authoring run on PC.'
              : 'Test Muna\'s core response types below. Every response format is natively rendered, autosaved continuously, and tied to server-side rubrics.'}
          </p>
        </div>

        <div className="studio-card">
          {/* Studio Navigation Tabs */}
          <div
            className="studio-tabs"
            role="tablist"
            aria-label="Question type preview"
            onKeyDown={handleTablistKeyDown}
          >
            {visibleTabs.map(({ id, label, Icon }) => (
              <button
                key={id}
                ref={(el) => { tabRefs.current[id] = el }}
                type="button"
                role="tab"
                id={`tab-${id}`}
                aria-selected={effectiveTab === id}
                aria-controls={`panel-${id}`}
                tabIndex={effectiveTab === id ? 0 : -1}
                className={`studio-tab ${effectiveTab === id ? 'active' : ''}`}
                onClick={() => setActiveTab(id)}
              >
                <Icon size={16} /> {label}
              </button>
            ))}
          </div>

          {/* Studio Tab Content: panels stay mounted (hidden) so answers
              and drawings survive tab switches */}
          <div className="studio-panel">
            {!isMobile && (
              <div role="tabpanel" id="panel-canvas" aria-labelledby="tab-canvas" tabIndex={0} hidden={effectiveTab !== 'canvas'}>
                <CanvasQuestion />
              </div>
            )}
            <div role="tabpanel" id="panel-theory" aria-labelledby="tab-theory" tabIndex={0} hidden={effectiveTab !== 'theory'}>
              <TheoryQuestion />
            </div>
            <div role="tabpanel" id="panel-mcq" aria-labelledby="tab-mcq" tabIndex={0} hidden={effectiveTab !== 'mcq'}>
              <McqQuestion />
            </div>
            <div role="tabpanel" id="panel-short" aria-labelledby="tab-short" tabIndex={0} hidden={effectiveTab !== 'short'}>
              <ShortAnswerQuestion />
            </div>
            <div role="tabpanel" id="panel-tf" aria-labelledby="tab-tf" tabIndex={0} hidden={effectiveTab !== 'tf'}>
              <TrueFalseQuestion />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

// TypeScript | main.tsx | FleetScope static entry point
import { useState, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { Map, Database, Workflow } from 'lucide-react'
import { DispatcherView } from './components/DispatcherView'
import { MigrationLabView } from './components/MigrationLabView'
import { PostgisArchView } from './components/PostgisArchView'
import './style.css'
const pages = [
  ['map', 'Диспетчерская ГИС', Map],
  ['migration', 'Лаборатория миграции', Workflow],
  ['postgis', 'PostGIS и архитектура', Database],
] as const
const route = () =>
  Math.max(
    0,
    pages.findIndex(([id]) => location.hash === '#' + id),
  )
function App() {
  const [tab, setTab] = useState(route)
  const [started, start] = useState(tab === 0)
  useEffect(() => {
    function change() {
      const next = route()
      setTab(next)
      if (!next) start(true)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  return (
    <>
      <header>
        <a href="#map" className="brand" aria-label="FleetScope">
          <svg viewBox="0 0 36 36" fill="none" aria-hidden>
            <path
              d="M18 2 32 10v16L18 34 4 26V10z"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
            <path d="m10 23 8-15 8 15-8-4z" fill="currentColor" />
            <path d="m11 26 7-3 7 3" stroke="currentColor" strokeWidth="2.4" />
          </svg>
          <span>
            Fleet<b>Scope</b>
          </span>
        </a>
        <nav>
          {pages.map(([id, title, Icon], i) => (
            <a key={id} href={'#' + id} aria-current={i === tab ? 'page' : undefined}>
              <Icon />
              {title}
            </a>
          ))}
        </nav>
        <div className="mode">
          <span className="dot ok" />
          Локальный стенд
        </div>
      </header>
      {started && (
        <div hidden={tab !== 0}>
          <DispatcherView active={tab === 0} />
        </div>
      )}
      <div hidden={tab !== 1}>
        <MigrationLabView />
      </div>
      {tab === 2 && <PostgisArchView />}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)

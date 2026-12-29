// TypeScript | DispatcherView.tsx | FleetScope dispatcher
import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ChevronRight,
  Copy,
  Gauge,
  MapPin,
  Navigation,
  PauseCircle,
  Radio,
  Route,
  Search,
  ShieldAlert,
  Truck,
  Waypoints,
  Zap,
  LocateFixed,
  History,
  Play,
  CheckCircle2,
  X,
} from 'lucide-react'
import {
  Fleet,
  last,
  status,
  statuses,
  timeLabel,
  tone,
  zones,
  type Vehicle,
  type Notice,
  type Fault,
  type Snapshot,
} from '../core/fleet'
import { VectorMapCanvas } from './VectorMapCanvas'
import type { Vector } from './cartography'
const faults = [
  ['route', 'Съезд с маршрута (+2.4 км)', Route],
  ['jump', 'GPS-выброс (телепорт)', Zap],
  ['duplicate', 'Дубликат ×100 + старый пакет', Copy],
  ['bounce', 'Дребезг на границе геозоны', Waypoints],
] as const
function EventRow({ event: e }: { event: Notice }) {
  const Icon =
    e.tone === 'err'
      ? AlertTriangle
      : e.tone === 'warn'
        ? PauseCircle
        : e.tone === 'cyan'
          ? Navigation
          : CheckCircle2
  return (
    <>
      <span className={'eventIcon ' + e.tone}>
        <Icon />
      </span>
      <span className="grow">
        <span className="row">
          <b className="mono">{e.id}</b>
          <time>{timeLabel(e.time)}</time>
        </span>
        <strong className={e.tone}>{e.title}</strong>
        <small>{e.detail}</small>
      </span>
    </>
  )
}
function Telemetry({
  vehicle: v,
  history,
  index,
  seek,
}: {
  vehicle: Vehicle
  history: Snapshot[]
  index: number
  seek: (i: number) => void
}) {
  const s = history[index],
    p = s.packet,
    live = index === history.length - 1
  const pos = (i: number) => (i * 400) / (history.length - 1)
  const values = history.map((x, i) => pos(i) + ',' + (66 - x.packet.speed_kmh * 0.62)).join(' ')
  return (
    <section className="panel telemetry">
      <div className="row telemetryTitle">
        <h2>
          <Activity />
          Телеметрия <span className="mono cyan">{v.id}</span>
        </h2>
        <button className={live ? 'ok' : 'warn'} onClick={() => seek(history.length - 1)}>
          {live ? <Radio /> : <Play />}
          {live ? 'В эфире' : 'К эфиру'}
        </button>
      </div>
      <div className="telebody">
        <div className="readings">
          <div>
            <small>Скорость</small>
            <strong className="cyan">
              {Math.round(p.speed_kmh)} <em>км/ч</em>
            </strong>
          </div>
          <div>
            <small>Курс</small>
            <strong>
              {Math.round(p.heading) % 360}°{' '}
              <Navigation style={{ transform: 'rotate(' + (p.heading - 45) + 'deg)' }} />
            </strong>
          </div>
          <div>
            <small>Геозона · FSM</small>
            <b className={s.state === 'INSIDE' ? 'ok' : s.state === 'OUTSIDE' ? '' : 'warn'}>
              {s.state}
            </b>
          </div>
          <div>
            <small>{s.zone || 'Вне зон'} · HDOP</small>
            <b>{p.hdop.toFixed(1)}</b>
          </div>
        </div>
        <div className="chart">
          <div className="row">
            <small>
              <History />
              История скорости, км/ч
            </small>
            <time className="cyan">{timeLabel(p.event_time_utc)}</time>
          </div>
          <svg viewBox="0 0 400 70" preserveAspectRatio="none" role="img" aria-label="История скорости">
            <defs>
              <linearGradient id="fill" x2="0" y2="1">
                <stop stopColor="#22d3ee" stopOpacity=".36" />
                <stop offset="1" stopColor="#22d3ee" stopOpacity=".02" />
              </linearGradient>
            </defs>
            {[8, 37, 66].map((y) => (
              <path key={y} d={'M0 ' + y + ' H400'} stroke="#263747" strokeDasharray="4 4" />
            ))}
            <polygon points={'0,70 ' + values + ' 400,70'} fill="url(#fill)" />
            <polyline
              points={values}
              fill="none"
              stroke="#22d3ee"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
            <path d={'M' + pos(index) + ' 0v70'} stroke="#b4f6ff" strokeDasharray="3 3" />
          </svg>
          <input
            type="range"
            aria-label="Перемотка истории"
            min={0}
            max={history.length - 1}
            value={index}
            onChange={(e) => seek(+e.target.value)}
          />
          <div className="row">
            <time>{timeLabel(history[0].packet.event_time_utc)}</time>
            <time>{timeLabel(last(history).packet.event_time_utc)}</time>
          </div>
        </div>
      </div>
    </section>
  )
}
export function DispatcherView({ active }: { active: boolean }) {
  const [fleet] = useState(() => new Fleet())
  const [selected, setSelected] = useState(fleet.vehicles[0]),
    [focus, setFocus] = useState(0)
  const [speed, setSpeed] = useState(1),
    [query, setQuery] = useState(''),
    [filter, setFilter] = useState('Все')
  const [notice, setNotice] = useState<Notice>(),
    [vector, setVector] = useState<Vector>()
  const [playback, setPlayback] = useState<{ history: Snapshot[]; index: number }>()
  const clock = useRef(0),
    center = useRef<HTMLDivElement>(null)
  const [, refresh] = useState(0)
  useEffect(() => {
    if (!active || !speed) return
    let prev = performance.now(),
      frame = 0,
      lastUpdate = prev
    function advance(t: number) {
      clock.current += (Math.min(250, Math.max(0, t - prev)) * speed) / 1000
      prev = t
      let changed = false
      while (clock.current >= 10) {
        fleet.step()
        clock.current -= 10
        changed = true
      }
      if (changed || t - lastUpdate >= 500) {
        refresh(fleet.now + clock.current * 1000)
        lastUpdate = t
      }
      frame = requestAnimationFrame(advance)
    }
    frame = requestAnimationFrame(advance)
    return () => cancelAnimationFrame(frame)
  }, [speed, fleet, active])
  function select(v: Vehicle) {
    if (center.current && center.current.getBoundingClientRect().top < -150)
      center.current.scrollIntoView({ block: 'start' })
    setSelected(v)
    setFocus((x) => x + 1)
    setPlayback(undefined)
    setNotice(undefined)
    setVector(undefined)
  }
  function inject(kind: Fault) {
    const result = fleet.inject(selected, kind)
    setPlayback(undefined)
    setNotice(result.event)
    setVector(result.vector)
  }
  const vehicles = fleet.vehicles
  const list = vehicles.filter(
    (v) =>
      (filter === 'Все' || status(v) === filter) &&
      [v.id, v.road.from, v.road.to, v.road.road]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const counts = statuses.map((s) => vehicles.filter((v) => status(v) === s).length)
  const history = playback?.history ?? selected.history,
    index = playback?.index ?? history.length - 1
  const snapshot = playback?.history[index]
  const p = history[index].packet
  const metrics = [
    ['Всего ТС', vehicles.length, Truck, 'cyan'],
    ['В рейсе', counts[0], Navigation, 'ok'],
    ['Простой', counts[1], PauseCircle, 'warn'],
    ['Карантин', counts[2], ShieldAlert, 'err'],
    ['Геозоны', zones.length, MapPin, 'violet'],
  ] as const
  return (
    <main className="dispatcher">
      <div className="metrics panel">
        {metrics.map(([label, value, Icon, color]) => (
          <div key={label} className="metric">
            <span className={'tile ' + color}>
              <Icon />
            </span>
            <div>
              <small>{label}</small>
              <b className="mono">{value}</b>
            </div>
          </div>
        ))}
        <div className="metric sim">
          <span className={'tile ' + (speed ? 'ok' : 'warn')}>
            <Radio />
          </span>
          <div>
            <small>{speed ? 'Симуляция ×' + speed : 'Пауза'} · МСК</small>
            <b className="mono">{timeLabel(fleet.now + clock.current * 1000)}</b>
          </div>
        </div>
      </div>
      <div className="workspace">
        <aside className="panel fleet">
          <div className="panelHead row">
            <h2>
              <Truck />
              Автопарк
            </h2>
            <span className="count">
              {list.length} / {vehicles.length}
            </span>
          </div>
          <div className="search">
            <Search />
            <input
              type="search"
              aria-label="Поиск машин"
              placeholder="Номер, город или трасса"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="filters">
            {['Все', ...statuses].map((s) => (
              <button key={s} aria-pressed={filter === s} onClick={() => setFilter(s)}>
                {s}
              </button>
            ))}
          </div>
          <div className="cars" key={filter + query}>
            {list.map((v) => (
              <button key={v.id} className="car" aria-pressed={v === selected} onClick={() => select(v)}>
                <span className={'dot ' + tone(v)} aria-label={status(v)} title={status(v)} />
                <span className="grow">
                  <span className="row">
                    <b className="mono">{v.id}</b>
                    <span className={v.idle || v.alert ? tone(v) : ''}>
                      {v.alert
                        ? 'Карантин'
                        : v.idle
                          ? 'Простой'
                          : Math.round(last(v.history).packet.speed_kmh) + ' км/ч'}
                    </span>
                  </span>
                  <small>
                    {v.road.road} · {v.road.to}
                  </small>
                </span>
                <ChevronRight />
              </button>
            ))}
            {!list.length && <p className="empty">По запросу ничего не найдено</p>}
          </div>
          <button className="selectedFix" onClick={() => select(selected)}>
            <LocateFixed />
            <span>
              <b>
                {selected.id} · {history[index].state}
              </b>
              <small className="mono">
                {p.lat.toFixed(5)}° N · {p.lon.toFixed(5)}° E
              </small>
            </span>
          </button>
        </aside>
        <div ref={center} className="center">
          <VectorMapCanvas
            {...{ fleet, selected, focus, snapshot, vector, setSpeed, clock, select }}
            speed={active ? speed : 0}
          />
          <Telemetry
            vehicle={selected}
            history={history}
            index={index}
            seek={(i) => {
              setVector(undefined)
              setPlayback(
                i === history.length - 1
                  ? undefined
                  : { history: playback?.history ?? history.slice(), index: i },
              )
            }}
          />
        </div>
        <aside className="right">
          <section className="panel feed">
            <div className="panelHead row">
              <h2>
                <Activity />
                Лента событий
              </h2>
              <span className={speed ? 'live ok' : 'live warn'}>
                <i className="dot" />
                {speed ? 'LIVE' : 'ПАУЗА'}
              </span>
            </div>
            <div className="events">
              {fleet.events.map((e, i) => (
                <button
                  className="event"
                  key={e.time + e.id + e.title + i}
                  onClick={() => select(vehicles.find((v) => v.id === e.id)!)}
                >
                  <EventRow event={e} />
                </button>
              ))}
            </div>
          </section>
          <section className="panel faults">
            <div className="row">
              <h2>
                <Gauge />
                Инъекция сбоев
              </h2>
              <span className="cyan mono">{selected.id}</span>
            </div>
            {faults.map(([id, label, Icon]) => (
              <button key={id} onClick={() => inject(id)}>
                <Icon />
                {label}
                <ChevronRight />
              </button>
            ))}
            {notice && (
              <div role="status" className="event result">
                <div className="grow">
                  <div className="row">
                    <EventRow event={notice} />
                  </div>
                  {vector && (
                    <button
                      className="cyan"
                      onClick={() => {
                        setVector({ ...vector })
                        center.current?.scrollIntoView?.({ block: 'nearest' })
                      }}
                    >
                      <LocateFixed />
                      Показать на карте
                    </button>
                  )}
                </div>
                <button
                  title="Скрыть результат"
                  onClick={() => {
                    setNotice(undefined)
                    setVector(undefined)
                  }}
                >
                  <X />
                </button>
              </div>
            )}
          </section>
        </aside>
      </div>
    </main>
  )
}

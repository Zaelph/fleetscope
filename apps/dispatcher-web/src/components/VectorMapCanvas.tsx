// TypeScript | VectorMapCanvas.tsx | FleetScope interactive map
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Layers, Minus, Plus, Scan, LocateFixed, ChevronDown, Pause, Play, X } from 'lucide-react'
import { coords, last, renderPosition, type Fleet, type Vehicle, type Snapshot } from '../core/fleet'
import type { Point } from '../core/geo'
import {
  cameraView,
  drawBase,
  drawFleet,
  home,
  layerLabels,
  palette,
  type Hit,
  type Vector,
} from './cartography'

type Props = {
  fleet: Fleet
  selected: Vehicle
  focus: number
  snapshot?: Snapshot
  vector?: Vector
  speed: number
  setSpeed: (x: number) => void
  clock: RefObject<number>
  select: (v: Vehicle) => void
}
export function VectorMapCanvas(props: Props) {
  const { fleet, selected, speed, setSpeed, focus, snapshot, vector, select, clock } = props
  const [camera, setCamera] = useState(home),
    [layers, setLayers] = useState(layerLabels.map(() => true)),
    [open, setOpen] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null),
    base = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ x: number; y: number; center: Point; moved: boolean } | null>(null)
  const hits = useRef<Hit[]>([])
  const live = useRef(props)
  const focusCar = () =>
    setCamera({
      center: snapshot ? coords(snapshot.packet) : coords(last(selected.history).packet),
      zoom: 6,
    })
  useLayoutEffect(() => {
    live.current = props
  })
  useLayoutEffect(() => {
    if (vector) {
      setCamera({
        center: [(vector.point[0] + vector.closest[0]) / 2, (vector.point[1] + vector.closest[1]) / 2],
        zoom: 32,
      })
    } else if (snapshot || focus) focusCar()
  }, [focus, snapshot, vector])
  function zoomBy(factor: number, px?: number, py?: number) {
    const { clientWidth: w, clientHeight: h } = canvas.current!
    setCamera((old) => {
      const zoom = Math.max(0.65, Math.min(100, old.zoom * factor))
      if (px === undefined || py === undefined) return { ...old, zoom }
      const [y, x] = cameraView(w, h, old).geo(px, py)
      return {
        zoom,
        center: [
          y + ((old.center[0] - y) * old.zoom) / zoom,
          x + ((old.center[1] - x) * old.zoom) / zoom,
        ],
      }
    })
  }
  useEffect(() => {
    const el = canvas.current!
    function wheel(e: WheelEvent) {
      e.preventDefault()
      zoomBy(Math.exp(Math.max(-0.6, Math.min(0.6, -e.deltaY * 0.002))), e.offsetX, e.offsetY)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  useLayoutEffect(() => {
    const background = base.current!,
      el = canvas.current!
    const ctx = el.getContext('2d')!,
      under = background.getContext('2d')!
    let raf = 0,
      view: ReturnType<typeof cameraView>,
      prev = -Infinity
    function draw() {
      ctx.clearRect(0, 0, view.w, view.h)
      const { snapshot, vector } = live.current
      hits.current = drawFleet(ctx, view, {
        fleet,
        selected,
        seconds: clock.current,
        layers,
        zoom: camera.zoom,
        snapshot,
        vector,
      })
    }
    function resize() {
      const w = el.clientWidth,
        h = el.clientHeight,
        dpr = window.devicePixelRatio || 1
      if (w < 100 || h < 140) return
      for (const c of [el, background]) {
        c.width = Math.round(w * dpr)
        c.height = Math.round(h * dpr)
        c.getContext('2d')!.setTransform(dpr, 0, 0, dpr, 0, 0)
      }
      view = cameraView(w, h, camera)
      drawBase(under, view, layers, selected)
      draw()
    }
    function frame(t: number) {
      if (view && t - prev > 32) {
        draw()
        prev = t
      }
      raf = requestAnimationFrame(frame)
    }
    const observer = new ResizeObserver(resize)
    resize()
    observer.observe(el)
    window.addEventListener('resize', resize)
    if (speed) raf = requestAnimationFrame(frame)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resize)
      cancelAnimationFrame(raf)
    }
  }, [camera, layers, selected, fleet, clock, speed, vector, snapshot])
  return (
    <section className="map panel" aria-label="Карта Татарстана">
      <canvas aria-hidden ref={base} />
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label="Карта транспорта. Стрелки для перемещения, плюс и минус для масштаба, Home для сброса"
        onKeyDown={(e) => {
          if (e.key === 'Home') setCamera(home())
          if (e.key === '+' || e.key === '=') zoomBy(1.5)
          if (e.key === '-') zoomBy(1 / 1.5)
          if (e.key.startsWith('Arrow')) {
            e.preventDefault()
            const d = 0.2 / camera.zoom
            setCamera({
              ...camera,
              center: [
                camera.center[0] + (e.key === 'ArrowUp' ? d : e.key === 'ArrowDown' ? -d : 0),
                camera.center[1] + (e.key === 'ArrowRight' ? d : e.key === 'ArrowLeft' ? -d : 0),
              ],
            })
          }
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary) return
          setOpen(false)
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, y: e.clientY, center: camera.center, moved: false }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || !e.isPrimary) return
          const dx = e.clientX - d.x,
            dy = e.clientY - d.y
          if (Math.hypot(dx, dy) > 4) d.moved = true
          if (!d.moved) return
          const scale = cameraView(
            e.currentTarget.clientWidth,
            e.currentTarget.clientHeight,
            camera,
          ).scale
          setCamera({ ...camera, center: [d.center[0] + dy / scale, d.center[1] - dx / (scale * 0.57)] })
        }}
        onPointerCancel={() => (drag.current = null)}
        onPointerUp={(e) => {
          if (!e.isPrimary) return
          const d = drag.current
          drag.current = null
          if (!d || d.moved) return
          const { offsetX: x, offsetY: y } = e.nativeEvent
          const hit = hits.current
            .filter((g) => Math.hypot(g.x - x, g.y - y) < 20)
            .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0]
          if (hit?.vehicles.length === 1) select(hit.vehicles[0])
          else if (hit)
            setCamera({
              center: renderPosition(hit.vehicles[0], clock.current).point,
              zoom: Math.max(4, camera.zoom * 2),
            })
        }}
      />
      <div className="mapTop">
        <button className="float" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Layers />
          Слои {open ? <X /> : <ChevronDown />}
        </button>
        <div className="speed float">
          {[0, 1, 10, 60].map((x) => (
            <button
              key={x}
              aria-pressed={speed === x}
              title={x ? 'Скорость ×' + x : 'Пауза'}
              onClick={() => setSpeed(x)}
            >
              {x === 0 ? (
                <Pause />
              ) : (
                <>
                  {x === 1 && <Play />}×{x}
                </>
              )}
            </button>
          ))}
        </div>
      </div>
      {open && (
        <div className="layerList float">
          {layerLabels.map((label, i) => (
            <label key={label}>
              <input
                type="checkbox"
                checked={layers[i]}
                onChange={() => setLayers(layers.map((x, j) => (i === j ? !x : x)))}
              />
              {label}
            </label>
          ))}
          <div className="legend">
            {['Хаб', 'Промзона', 'Скорость', 'Запрет'].map((name, i) => (
              <span
                key={name}
                style={{ color: palette[['hub', 'industrial', 'speed_limit', 'restricted'][i]] }}
              >
                ● {name}
              </span>
            ))}
          </div>
          <small>Локальный GeoJSON · без WFS-сервера</small>
        </div>
      )}
      <div className="tools float">
        <button title="Приблизить" onClick={() => zoomBy(1.5)}>
          <Plus />
        </button>
        <button title="Отдалить" onClick={() => zoomBy(1 / 1.5)}>
          <Minus />
        </button>
        <button title="Сброс" onClick={() => setCamera(home())}>
          <Scan />
        </button>
        <button title="К выбранному ТС" onClick={focusCar}>
          <LocateFixed />
        </button>
      </div>
      <div className="mapInfo mono">
        WGS-84 · {camera.center[0].toFixed(3)}° N {camera.center[1].toFixed(3)}° E
      </div>
    </section>
  )
}

// TypeScript | cartography.ts | regional Canvas rendering in CSS pixels
import {
  roads,
  zones,
  renderPosition,
  coords,
  tone,
  type Fleet,
  type Vehicle,
  type Snapshot,
} from '../core/fleet'
import type { Point, Line } from '../core/geo'
export const layerLabels = [
  'Дороги GeoJSON',
  'Геозоны WFS',
  'Сетка WGS-84',
  'Кластеры',
  'Плановый и фактический трек',
]
export const palette: Record<string, string> = {
  cyan: '#22d3ee',
  ok: '#10b981',
  err: '#ef4444',
  warn: '#f59e0b',
  hub: '#22d3ee',
  industrial: '#aa91ff',
  speed_limit: '#f59e0b',
  restricted: '#ef4444',
}
export type Camera = { center: Point; zoom: number }
export const home = (): Camera => ({ center: [55.214, 50.95], zoom: 1 })
export type Vector = NonNullable<ReturnType<Fleet['inject']>['vector']>
export function cameraView(w: number, h: number, cam: Camera) {
  const scale = Math.min((w - 78) / 2.12, (h - 117) / 1.33) * cam.zoom
  const [y, x] = cam.center
  const xy = ([lat, lon]: Point): Point => [
    w / 2 + (lon - x) * scale * 0.57,
    h / 2 + 8 - (lat - y) * scale,
  ]
  const geo = (px: number, py: number): Point => [
    y - (py - h / 2 - 8) / scale,
    x + (px - w / 2) / scale / 0.57,
  ]
  return { xy, geo, scale, w, h }
}
type View = ReturnType<typeof cameraView>
type Ctx = CanvasRenderingContext2D
function path(c: Ctx, line: Line, view: View) {
  c.beginPath()
  line.forEach((p, i) => (i ? c.lineTo(...view.xy(p)) : c.moveTo(...view.xy(p))))
}
function stroke(c: Ctx, color: string, width: number) {
  c.strokeStyle = color
  c.lineWidth = width
  c.stroke()
}
function text(c: Ctx, value: string, x: number, y: number, color: string, size = 12, bold = 600) {
  c.font = bold + ' ' + size + 'px "Segoe UI", Arial, sans-serif'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.strokeStyle = '#0c1621'
  c.lineWidth = 4
  c.strokeText(value, x, y)
  c.fillStyle = color
  c.fillText(value, x, y)
}
function dot(c: Ctx, x: number, y: number, r: number, fill: string, border?: string, width = 1) {
  c.beginPath()
  c.arc(x, y, r, 0, 2 * Math.PI)
  c.fillStyle = fill
  c.fill()
  if (border) stroke(c, border, width)
}
function pill(c: Ctx, x: number, y: number, title: string, color: string, fill: string) {
  const w = title.length * 7 + 16
  c.beginPath()
  c.roundRect(x - w / 2, y - 10, w, 20, 4)
  c.fillStyle = fill
  c.fill()
  stroke(c, color, 1)
  c.fillStyle = color
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.font = 'bold 11px Consolas, monospace'
  c.fillText(title, x, y + 0.5)
}
// Schematic water and decorative isolines only. No simulation depends on these paths.
const water: Line[] = [
  [
    [56.6, 47.8],
    [56.17, 48.2],
    [55.99, 48.64],
    [55.93, 48.75],
    [55.8, 49.04],
    [55.69, 49.02],
    [55.56, 49.13],
    [55.4, 49.08],
    [55.25, 49.23],
    [55.12, 49.25],
    [54.91, 49.1],
    [54.3, 48.7],
    [53, 49],
  ],
  [
    [55.25, 49.21],
    [55.32, 49.44],
    [55.3, 49.58],
    [55.36, 49.83],
    [55.34, 49.99],
    [55.39, 50.15],
    [55.4, 50.47],
    [55.42, 50.62],
    [55.51, 50.79],
    [55.52, 51.03],
    [55.49, 51.27],
    [55.56, 51.44],
    [55.58, 51.7],
    [55.68, 51.89],
    [55.65, 52.09],
    [55.71, 52.27],
    [55.79, 52.4],
    [55.84, 52.77],
    [55.92, 53.01],
    [55.88, 53.4],
    [56.13, 53.65],
    [56.5, 55],
  ],
  [
    [55.56, 51.44],
    [55.71, 51.44],
    [55.84, 51.33],
    [55.93, 51.46],
    [56.1, 51.52],
    [56.21, 51.38],
    [56.58, 51.22],
    [57, 51],
  ],
  [
    [55.59, 51.78],
    [55.35, 51.9],
    [55.28, 52.04],
    [55.16, 52.03],
    [54.97, 52.21],
    [54.88, 52.28],
    [54.79, 52.53],
  ],
]
function backdrop(c: Ctx, v: View) {
  const { w, h, xy, scale } = v
  c.fillStyle = '#0e1a25'
  c.fillRect(0, 0, w, h)
  const [ox, oy] = xy([55, 51])
  c.save()
  c.translate(ox % 380, oy % 320)
  for (let i = -2; i < w / 380 + 2; i++)
    for (let j = -2; j < h / 320 + 2; j++) {
      c.save()
      c.translate(i * 380 + (j % 2) * 180, j * 320)
      c.rotate(0.6)
      for (let k = 1; k <= 14; k++) {
        c.beginPath()
        for (let a = 0; a < 6.4; a += 0.09) {
          const r =
            (8 * k + 7) *
            (1 + 0.14 * Math.cos(3 * a + k * 0.04) + 0.12 * Math.sin(5 * a) + 0.05 * Math.cos(7 * a))
          c.lineTo(r * Math.cos(a) * 1.42, r * Math.sin(a) * 0.91)
        }
        c.closePath()
        stroke(c, k % 4 ? '#31485a42' : '#334f624f', 0.65)
      }
      c.restore()
    }
  c.restore()
  water.forEach((line, i) => {
    c.beginPath()
    c.moveTo(...xy(line[0]))
    for (let j = 1; j < line.length; j++) {
      const [x, y] = xy(line[j]),
        [a, b] = xy(line[j - 1])
      c.quadraticCurveTo(a, b, (x + a) / 2, (y + b) / 2)
    }
    const width = [0.044, 0.03, 0.009, 0.004][i] * scale
    stroke(c, '#1b3e53', width + 1.6)
    stroke(c, '#103249', width)
  })
}
const cities = new Map<string, Point>()
for (const r of roads) {
  cities.set(r.from, r.line[0])
  cities.set(r.to, r.line[r.line.length - 1])
}
const offsets: Record<string, Point> = {
  Казань: [0, -29],
  Елабуга: [-27, -32],
  'Набережные Челны': [53, -3],
  Нижнекамск: [-46, 31],
  Альметьевск: [-60, 25],
  Бугульма: [-35, 27],
  Чистополь: [-25, 32],
  Мамадыш: [-9, -30],
  Заинск: [43, 6],
}
export function drawBase(c: Ctx, v: View, layers: boolean[], vehicle: Vehicle) {
  const { w, h, scale, geo, xy } = v
  c.lineCap = 'round'
  c.lineJoin = 'round'
  backdrop(c, v)
  if (layers[2]) {
    const [top, left] = geo(0, 0),
      [bottom, right] = geo(w, h)
    const s =
      scale < 160
        ? 1
        : scale < 380
          ? 0.5
          : scale < 900
            ? 0.25
            : scale < 2000
              ? 0.1
              : scale < 6000
                ? 0.05
                : 0.01
    c.beginPath()
    for (let lon = Math.ceil(left / s) * s; lon < right; lon += s) {
      const [x] = xy([0, lon])
      c.moveTo(x, 0)
      c.lineTo(x, h)
    }
    for (let lat = Math.ceil(bottom / s) * s; lat < top; lat += s) {
      const [, y] = xy([lat, 0])
      c.moveTo(0, y)
      c.lineTo(w, y)
    }
    stroke(c, '#7095b126', 1)
  }
  if (layers[0])
    for (const road of roads) {
      path(c, road.line, v)
      stroke(c, '#080f19', 7)
      stroke(c, '#58758c', 4)
      stroke(c, '#233a4c', 2)
    }
  if (layers[4]) {
    path(c, vehicle.road.line, v)
    stroke(c, '#078ea566', 8)
    c.setLineDash([6, 5])
    stroke(c, '#58d9ec', 2)
    c.setLineDash([])
  }
  if (layers[1])
    for (const z of zones) {
      const color = palette[z.kind]
      path(c, z.ring, v)
      c.fillStyle = color + '45'
      c.fill()
      stroke(c, color, 1.6)
      const [x, y] = xy([(z.top + z.bottom) / 2, (z.left + z.right) / 2])
      if (scale > 900) text(c, z.name, x, y - 12 - ((z.top - z.bottom) * scale) / 2, color, 11)
      else dot(c, x, y, 6, color + '28', color, 1)
    }
  if (scale < 520 && w > 440) text(c, 'Т А Т А Р С Т А Н', ...xy([54.924, 50.26]), '#536d80', 12, 600)

  const km = (80 / scale) * 111.195
  const size = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200].filter((x) => x <= km).pop() ?? 0.1
  c.beginPath()
  c.moveTo(18, h - 22)
  c.lineTo(18, h - 17)
  c.lineTo(18 + (size * scale) / 111.195, h - 17)
  c.lineTo(18 + (size * scale) / 111.195, h - 22)
  stroke(c, '#a4bccc', 1.5)
  text(c, size + ' км', 40, h - 32, '#b5cad9', 11)
}
export type Hit = { x: number; y: number; vehicles: Vehicle[] }
function arrow(c: Ctx, x: number, y: number, angle: number, color: string, selected = false) {
  if (selected) {
    dot(c, x, y, 23, '#22d3ee18', '#22d3ee60')
    dot(c, x, y, 16, '#0c3947', color, 1.5)
  }
  c.save()
  c.translate(x, y)
  c.rotate((angle * Math.PI) / 180)
  if (!selected) c.scale(0.72, 0.72)
  c.beginPath()
  c.moveTo(0, -12)
  c.lineTo(8, 9)
  c.lineTo(0, 5)
  c.lineTo(-8, 9)
  c.closePath()
  stroke(c, '#08151e', 3)
  c.fillStyle = color
  c.fill()
  c.restore()
}
type Frame = {
  fleet: Fleet
  selected: Vehicle
  seconds: number
  snapshot?: Snapshot
  vector?: Vector
  layers: boolean[]
  zoom: number
}
export function drawFleet(
  c: Ctx,
  v: View,
  { fleet, selected, seconds, snapshot, vector, layers, zoom }: Frame,
) {
  const { xy, w, h, scale } = v
  const current = snapshot
    ? { point: coords(snapshot.packet), heading: snapshot.packet.heading }
    : renderPosition(selected, seconds)
  const [sx, sy] = xy(current.point)
  if (layers[4]) {
    path(
      c,
      [
        ...selected.history
          .filter((s) => !snapshot || s.packet.event_time_utc <= snapshot.packet.event_time_utc)
          .map((s) => coords(s.packet)),
        current.point,
      ],
      v,
    )
    stroke(c, '#13d6eb45', 9)
    stroke(c, '#22d3ee', 3.5)
  }
  const hits: Hit[] = []
  const radius = layers[3] && zoom < 4 ? (w < 490 ? 34 : 44) : 0
  for (const car of fleet.vehicles) {
    if (car === selected) continue
    const p = renderPosition(car, seconds),
      [x, y] = xy(p.point)
    if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue
    const group = radius ? hits.find((g) => (g.x - x) ** 2 + (g.y - y) ** 2 < radius ** 2) : undefined
    if (group) group.vehicles.push(car)
    else {
      hits.push({ x, y, vehicles: [car] })
      if (!radius) arrow(c, x, y, p.heading, palette[tone(car)])
    }
  }
  if (radius)
    for (const { x, y, vehicles } of hits) {
      const n = vehicles.length
      if (n === 1) {
        arrow(c, x, y, renderPosition(vehicles[0], seconds).heading, palette[tone(vehicles[0])])
        continue
      }
      const r = w < 490 ? 11 : Math.min(16, 10 + Math.sqrt(n) * 0.7)
      const color = vehicles.some((car) => car.alert)
        ? '#fc7979'
        : vehicles.every((car) => car.idle)
          ? '#fbb846'
          : '#38d5e7'
      dot(c, x, y, r + 4, color + '22')
      dot(c, x, y, r, '#102c39', color, 1.4)
      c.fillStyle = '#effcff'
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.font = 'bold 12px Consolas, monospace'
      c.fillText(String(n), x, y + 0.5)
    }
  const boxes: number[][] = []
  if (sx >= 0 && sx <= w && sy >= 0 && sy <= h) boxes.push([sx - 36, sy - 53, sx + 36, sy + 21])
  if (layers[0] && w >= 500)
    for (const [title, point] of [
      ['М-7', [55.785, 50.46]],
      ['Р-239', [55.09, 50.72]],
    ] as const) {
      const [x, y] = xy(point)
      if (Math.abs(x - sx) < 64 && Math.abs(y - sy + 36) < 26) continue
      pill(c, x, y, title, '#a4c7e2', '#1c3f5e')
      boxes.push([x - 27, y - 11, x + 27, y + 11])
    }
  for (const [name, [dx, dy]] of Object.entries(offsets)) {
    if ((scale < 230 || w < 530) && ['Чистополь', 'Заинск', 'Мамадыш'].includes(name)) continue
    const [x, y] = xy(cities.get(name)!)
    if (x < 0 || x > w || y < 0 || y > h) continue
    const size = (w < 490 ? 11 : 13) + (name === 'Казань' ? 2 : 0)
    c.font = '600 ' + size + 'px "Segoe UI", Arial, sans-serif'
    const half = c.measureText(name).width / 2 + 4
    const options = [
      [dx, dy],
      [0, -29],
      [0, 30],
      [-half - 21, 0],
      [half + 21, 0],
      [0, -50],
      [0, 50],
      [-40, 44],
      [40, -44],
      [-40, -44],
      [40, 44],
      [0, 65],
      [0, -65],
    ]
    if (w < 520 && name === 'Набережные Челны') options.unshift([0, -58])
    if (w < 520 && name === 'Нижнекамск') options.unshift([-30, 55])
    for (const delta of [55, 75, 95]) {
      for (let i = 0; i < 12; i++)
        options.push([Math.cos((i * Math.PI) / 6) * delta, Math.sin((i * Math.PI) / 6) * delta])
    }
    let best = Infinity,
      px = x,
      py = y
    for (const [a, b] of options) {
      const u = Math.max(half + 3, Math.min(w - half - 3, x + a)),
        q = Math.max(16, Math.min(h - 14, y + b))
      const wrongSide =
        (name === 'Нижнекамск' && q < y + 15) ||
        (name === 'Набережные Челны' && q > y) ||
        (name === 'Мамадыш' && q > y)
      const score =
        (wrongSide ? 50 : 0) +
        Math.hypot(x - u, y - q) * 0.055 +
        boxes.filter(
          ([l, t, r, bottom]) => u + half > l && u - half < r && q + 10 > t && q - 10 < bottom,
        ).length *
          100 +
        hits.filter(
          (g) =>
            Math.abs(g.x - u) < half + (w < 490 ? 10 : 16) && Math.abs(g.y - q) < (w < 490 ? 19 : 25),
        ).length *
          25 +
        (q < 54 || q > h - 38 ? 6 : 0) +
        (u > w - 54 && Math.abs(q - h / 2) < 90 ? 20 : 0)
      if (score < best) {
        best = score
        px = u
        py = q
      }
    }
    if (best >= 100 && scale < 200) continue
    boxes.push([px - half, py - 10, px + half, py + 10])
    if (Math.hypot(x - px, y - py) > 30) {
      c.save()
      c.globalCompositeOperation = 'destination-over'
      c.beginPath()
      c.moveTo(x, y)
      c.lineTo(px, py)
      stroke(c, '#92b3c866', 0.8)
      c.restore()
    }
    if (!hits.some((g) => Math.hypot(g.x - x, g.y - y) < 14)) dot(c, x, y, 2.5, '#d9e4ef', '#243341')
    text(c, name, px, py, '#e4ecf4', size)
  }
  arrow(c, sx, sy, current.heading, palette.cyan, true)
  pill(c, sx, sy - 36, selected.id, '#6decff', '#0a3746')
  if (vector) {
    const [x, y] = xy(vector.point),
      [u, t] = xy(vector.closest)
    c.beginPath()
    c.moveTo(x, y)
    c.lineTo(u, t)
    stroke(c, '#ef4444', 4)
    dot(c, x, y, 6, '#ef4444', '#fff')
    dot(c, u, t, 4, '#fff', '#ef4444')
    pill(c, x, y - 23, vector.distanceM.toFixed(0) + ' м', '#ffaaa5', '#5a2127')
  }
  return hits
}

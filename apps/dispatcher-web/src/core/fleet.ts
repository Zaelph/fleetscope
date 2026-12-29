// TypeScript | fleet.ts | deterministic corridor simulation
import network from '../data/roads.json'
import fences from '../data/geofences.json'
import { bearingDeg, haversineM, metersPerDegree, pointToPolylineDistanceM, type Point } from './geo'
import { Ingestor, packetKey, type Packet } from './ingestor'
import { GeofenceFSM, type State } from './geofenceFsm'

const latLon = ([x, y]: number[]): Point => [y, x]
export const roads = network.features.map((f) => {
  const line = f.geometry.coordinates.map(latLon),
    offsets = [0]
  for (let i = 1; i < line.length; i++)
    offsets.push(offsets[i - 1] + haversineM(...line[i - 1], ...line[i]))
  return { ...f.properties, line, offsets, length: offsets[offsets.length - 1] }
})
export const zones = fences.features.map((f) => {
  const ring = f.geometry.coordinates[0].map(latLon)
  const x = ring.map((p) => p[1]),
    y = ring.map((p) => p[0])
  return {
    ...f.properties,
    kind: f.properties.kind === 'speed' ? 'speed_limit' : f.properties.kind,
    ring,
    left: Math.min(...x),
    right: Math.max(...x),
    bottom: Math.min(...y),
    top: Math.max(...y),
  }
})
export type Road = (typeof roads)[number]
export const statuses = ['В рейсе', 'Простой', 'Карантин'] as const
export type Tone = 'ok' | 'warn' | 'err' | 'cyan'
export type Fault = 'route' | 'jump' | 'duplicate' | 'bounce'
export type Notice = { time: number; id: string; tone: Tone; title: string; detail: string }
export type Snapshot = { packet: Packet; zone: string; state: State }
export type Vehicle = {
  id: string
  index: number
  road: Road
  meters: number
  seq: number
  speed: number
  idle: boolean
  alert: boolean
  history: Snapshot[]
  fsms: Map<number, GeofenceFSM>
}
export const status = (v: Vehicle) => statuses[v.alert ? 2 : v.idle ? 1 : 0]
export const tone = (v: Vehicle): Tone => (v.alert ? 'err' : v.idle ? 'warn' : 'ok')
export const last = <T>(array: T[]) => array[array.length - 1]
export const coords = (p: Packet): Point => [p.lat, p.lon]
export const timeLabel = (t: number) => new Date(t + 10800000).toISOString().slice(11, 19)
function position(road: Road, meters: number) {
  const { line, offsets, length } = road
  const phase = meters % (length * 2),
    back = phase > length
  const distance = back ? 2 * length - phase : phase
  let i = 1
  while (i < line.length - 1 && offsets[i] < distance) i++
  const a = line[i - 1],
    b = line[i],
    u = (distance - offsets[i - 1]) / (offsets[i] - offsets[i - 1])
  const point: Point = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]
  return { point, heading: back ? bearingDeg(...b, ...a) : bearingDeg(...a, ...b) }
}
export function renderPosition(v: Vehicle, seconds: number) {
  return position(v.road, v.meters + (seconds * v.speed) / 3.6)
}
function updateZones(v: Vehicle, p: Packet, notify: (n: Notice) => void): Snapshot {
  let zone = '',
    state: State = 'OUTSIDE'
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i]
    let f = v.fsms.get(i)
    if (!f && (p.lon < z.left || p.lon > z.right || p.lat < z.bottom || p.lat > z.top)) continue
    if (!f) {
      f = new GeofenceFSM(z.ring)
      v.fsms.set(i, f)
    }
    const event = f.update(p.lat, p.lon)
    if (event)
      notify({
        id: v.id,
        time: p.event_time_utc,
        tone: event === 'EXIT' ? 'cyan' : z.kind === 'restricted' ? 'err' : 'ok',
        title: event === 'ENTER' ? 'Вход в геозону' : 'Выход из геозоны',
        detail: z.name + ' · ' + f.state,
      })
    if (f.state === 'OUTSIDE') v.fsms.delete(i)
    else {
      zone = z.name
      state = f.state
    }
  }
  return { packet: p, zone, state }
}
// Offset along a local normal and solve against the entire line near bends.
function deviation(v: Vehicle, p: Packet) {
  const { north, east } = metersPerDegree(p.lat)
  // A bend may put another segment inside the normal offset. Pick the clear side.
  const candidates = [0, 180, 45, -45, 135, -135, 90, -90].map((turn) => {
    const a = ((p.heading + turn) * Math.PI) / 180
    const sample = (d: number): Point => [
      p.lat - (Math.sin(a) * d) / north,
      p.lon + (Math.cos(a) * d) / east,
    ]
    const distance = (d: number) => pointToPolylineDistanceM(...sample(d), v.road.line).distanceM
    return { sample, distance, clearance: distance(2450) }
  })
  const { sample, distance } = candidates.sort((a, b) => b.clearance - a.clearance)[0]
  let low = 0,
    high = 2450
  while (distance(high) < 2400) high *= 1.5
  for (let k = 0; k < 25; k++) {
    const m = (low + high) / 2
    if (distance(m) < 2400) low = m
    else high = m
  }
  const point = sample(high)
  return { point, ...pointToPolylineDistanceM(...point, v.road.line) }
}
export class Fleet {
  readonly engine = new Ingestor()
  readonly vehicles: Vehicle[] = []
  readonly events: Notice[] = []
  now: number
  tick = 0
  constructor(start = Date.now()) {
    this.now = start - 920000
    for (let i = 0; i < 500; i++) {
      const road = roads[(i * 7 + 2) % roads.length],
        id = 'FS-' + String(i + 1).padStart(3, '0')
      this.engine.routes[id] = road.line
      this.vehicles.push({
        id,
        index: i,
        road,
        meters: road.length * ((i * 0.618033989 + 0.28) % 2),
        seq: 0,
        speed: 0,
        idle: false,
        alert: false,
        history: [],
        fsms: new Map(),
      })
    }
    for (let i = 0; i < 92; i++) {
      this.step()
      if (i === 85) this.inject(this.vehicles[6], 'route')
      if (i === 89) this.inject(this.vehicles[29], 'jump')
    }
  }
  private log = (event: Notice) => {
    this.events.unshift(event)
    if (this.events.length > 60) this.events.pop()
  }
  step() {
    this.now += 10000
    this.tick++
    for (const v of this.vehicles) {
      const i = v.index,
        prior = last(v.history)?.packet,
        wasIdle = v.idle
      v.idle = (i * 41 + this.tick) % 360 < 40
      v.meters += (v.speed * 10) / 3.6
      const next = this.tick + 1
      v.speed =
        (i * 41 + next) % 360 < 40
          ? 0
          : 57 + (i % 20) + 10 * Math.sin(i + next * 0.29) + 6 * Math.cos(i + next * 0.8)
      const {
        point: [lat, lon],
        heading,
      } = position(v.road, v.meters)
      const speed = prior ? haversineM(prior.lat, prior.lon, lat, lon) * 0.36 : v.speed
      const p: Packet = {
        device_id: v.id,
        seq_no: ++v.seq,
        boot_epoch: 1,
        event_time_utc: this.now,
        received_at_utc: this.now,
        lat,
        lon,
        heading,
        speed_kmh: speed,
        ignition: !v.idle,
        hdop: 0.8 + (i % 6) / 10,
      }
      const result = this.engine.ingest(p)
      if (result === 'ACCEPTED') {
        v.history.push(updateZones(v, p, this.log))
        if (v.history.length > 120) v.history.shift()
        this.engine.trim(v.id, 160)
        if (prior && wasIdle !== v.idle)
          this.log({
            time: this.now,
            id: v.id,
            tone: v.idle ? 'warn' : 'ok',
            title: v.idle ? 'Начало простоя' : 'Движение возобновлено',
            detail: v.road.road + ' · ' + v.road.to,
          })
      } else if (result === 'QUARANTINED') {
        v.alert = true
        this.log({
          time: this.now,
          id: v.id,
          tone: 'err',
          title: 'Карантин',
          detail: this.engine.telemetry_quarantine.get(packetKey(p))!.reasons.join(' + '),
        })
      }
    }
  }
  inject(v: Vehicle, kind: Fault) {
    const p = this.engine.current_state.get(v.id)!,
      time = this.now
    let title = '',
      detail = '',
      color: Tone = 'cyan',
      vector: ReturnType<typeof deviation> | undefined
    if (kind === 'duplicate') {
      const before = this.engine.stats.DUPLICATE
      for (let i = 0; i < 100; i++) this.engine.ingest(p)
      const old = v.history.find((s) => s.packet.event_time_utc === time - 900000)!.packet
      const result = this.engine.ingest({ ...old, seq_no: ++v.seq, received_at_utc: time })
      title =
        'Отброшено ' +
        (this.engine.stats.DUPLICATE - before) +
        ' · записано дублей ' +
        (100 - this.engine.stats.DUPLICATE + before)
      detail =
        '-15 мин · ' +
        result +
        ' · ' +
        (p === this.engine.current_state.get(v.id) ? 'позиция сохранена' : 'позиция изменилась')
    } else if (kind === 'bounce') {
      const z = zones[0],
        [a, b] = z.ring
      const f = new GeofenceFSM(z.ring),
        probe = new Ingestor(),
        states: State[] = []
      let entries = 0
      for (const [i, delta] of [10, -10, 10, 10].entries()) {
        const point = {
          ...p,
          lat: (a[0] + b[0]) / 2 + delta / 111200,
          lon: (a[1] + b[1]) / 2,
          speed_kmh: 7.2,
          seq_no: i,
          event_time_utc: time - (3 - i) * 10000,
        }
        if (probe.ingest(point) === 'ACCEPTED') {
          if (f.update(point.lat, point.lon) === 'ENTER') entries++
          states.push(f.state)
        }
      }
      title = z.name + ' · входов ' + entries
      detail = states.join(' → ')
      color = 'ok'
    } else {
      const jump = kind === 'jump'
      if (!jump) vector = deviation(v, p)
      const [lat, lon] = vector?.point ?? [p.lat + 1, p.lon + 0.7]
      const bad = {
        ...p,
        lat,
        lon,
        seq_no: ++v.seq,
        event_time_utc: time + (jump ? 1000 : 120000),
        speed_kmh: jump ? 310 : 72,
      }
      const result = this.engine.ingest(bad)
      const reasons = this.engine.telemetry_quarantine.get(packetKey(bad))?.reasons ?? []
      v.alert = result === 'QUARANTINED'
      title = jump ? 'GPS-выброс' : 'Съезд с маршрута · ' + (vector!.distanceM / 1000).toFixed(1) + ' км'
      detail =
        reasons.join(' + ') +
        ' · ' +
        (p === this.engine.current_state.get(v.id) ? 'позиция сохранена' : 'позиция изменилась')
      color = 'err'
    }
    const event = { id: v.id, time, tone: color, title, detail }
    this.log(event)
    return { event, vector }
  }
}

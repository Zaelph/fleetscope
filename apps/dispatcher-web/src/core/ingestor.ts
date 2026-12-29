// TypeScript | ingestor.ts | UTC timestamps in milliseconds
import { haversineM, pointToPolylineDistanceM, type Line } from './geo'
export type Packet = Readonly<{
  device_id: string
  boot_epoch: number
  seq_no: number
  event_time_utc: number
  received_at_utc: number
  lat: number
  lon: number
  speed_kmh: number
  heading: number
  ignition: boolean
  hdop: number
}>
export type Reason =
  | 'INVALID_COORD'
  | 'GPS_GAP'
  | 'TELEPORT_SPEED'
  | 'IMPOSSIBLE_ACCEL'
  | 'SPEED_MISMATCH'
  | 'ROUTE_DEVIATION'
export const packetKey = (p: Packet) => JSON.stringify([p.device_id, p.boot_epoch, p.seq_no])
const distance = (a: Packet, b: Packet) => haversineM(a.lat, a.lon, b.lat, b.lon)
const segment = (a?: Packet, b?: Packet) =>
  a && b && b.event_time_utc - a.event_time_utc <= 180000 ? distance(a, b) : 0
function movement(a: Packet, b: Packet): Reason[] {
  const seconds = (b.event_time_utc - a.event_time_utc) / 1000
  if (seconds > 180) return ['GPS_GAP']
  const meters = distance(a, b)
  if (!seconds) return meters ? ['TELEPORT_SPEED'] : []
  const speed = (meters * 3.6) / seconds,
    reasons: Reason[] = []
  if (speed > 160) reasons.push('TELEPORT_SPEED')
  if (Math.abs(b.speed_kmh - a.speed_kmh) > 8 * 3.6 * seconds) reasons.push('IMPOSSIBLE_ACCEL')
  if (Math.abs(speed - b.speed_kmh) > 45) reasons.push('SPEED_MISMATCH')
  return reasons
}
class Aggregate {
  count = 0
  distance_m = 0
  speed_sum = 0
  get mean_speed_kmh() {
    return this.count ? this.speed_sum / this.count : 0
  }
}
export class Ingestor {
  readonly history = new Map<string, Packet[]>()
  readonly current_state = new Map<string, Packet>()
  readonly telemetry_quarantine = new Map<string, { packet: Packet; reasons: Reason[] }>()
  readonly aggregates = new Map<string, Aggregate>()
  readonly stats = { ACCEPTED: 0, DUPLICATE: 0, QUARANTINED: 0 }
  private seen = new Set<string>()
  private gap = new Map<string, Packet>()
  constructor(readonly routes: Record<string, Line> = {}) {}
  ingest(p: Packet) {
    if (
      !p.device_id.trim() ||
      ![p.boot_epoch, p.seq_no].every((x) => Number.isSafeInteger(x) && x >= 0) ||
      ![p.event_time_utc, p.received_at_utc, p.heading, p.speed_kmh, p.hdop].every(Number.isFinite) ||
      p.heading < 0 ||
      p.heading >= 360 ||
      p.speed_kmh < 0 ||
      p.hdop < 0 ||
      typeof p.ignition !== 'boolean' ||
      typeof p.lat !== 'number' ||
      typeof p.lon !== 'number'
    )
      throw RangeError('Поля пакета')
    const key = packetKey(p)
    const status = this.seen.has(key) ? 'DUPLICATE' : this.insert(p, key)
    this.seen.add(key)
    this.stats[status]++
    return status
  }
  private insert(p: Packet, key: string): 'ACCEPTED' | 'QUARANTINED' {
    const id = p.device_id,
      t = p.event_time_utc,
      track = this.history.get(id) ?? []
    this.history.set(id, track)
    let i = 0,
      end = track.length
    while (i < end) {
      const mid = (i + end) >>> 1
      if (track[mid].event_time_utc <= t) i = mid + 1
      else end = mid
    }
    const prev = track[i - 1],
      next = track[i],
      gap = this.gap.get(id)
    const reasons: Reason[] = []
    if (!(Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180)) reasons.push('INVALID_COORD')
    else {
      const anchor =
        !next && gap && prev && prev.event_time_utc < gap.event_time_utc && gap.event_time_utc < t
          ? gap
          : prev
      if (anchor) reasons.push(...movement(anchor, p))
      if (next) reasons.push(...movement(p, next))
      const line = this.routes[id]
      if (line?.length && pointToPolylineDistanceM(p.lat, p.lon, line).distanceM > 500)
        reasons.push('ROUTE_DEVIATION')
    }
    if (reasons.length) {
      if (!next && reasons.length === 1 && reasons[0] === 'GPS_GAP') this.gap.set(id, p)
      this.telemetry_quarantine.set(key, { packet: p, reasons: [...new Set(reasons)] })
      return 'QUARANTINED'
    }
    const agg = this.aggregates.get(id) ?? new Aggregate()
    agg.distance_m += segment(prev, p) + segment(p, next) - segment(prev, next)
    agg.count++
    agg.speed_sum += p.speed_kmh
    this.aggregates.set(id, agg)
    track.splice(i, 0, p)
    if (!next) {
      this.current_state.set(id, p)
      if (gap && gap.event_time_utc <= t) this.gap.delete(id)
    }
    return 'ACCEPTED'
  }
  // Only the rolling browser simulation opts into a bounded replay window.
  trim(id: string, limit: number) {
    const track = this.history.get(id)
    if (track && track.length > limit)
      for (const p of track.splice(0, track.length - limit)) this.seen.delete(packetKey(p))
  }
}

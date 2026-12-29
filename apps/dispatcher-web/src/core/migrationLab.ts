// TypeScript | migrationLab.ts | browser ETL and independent reconciliation
import { haversineM, R } from './geo'
import { sha256Hex } from './sha256'
export { sha256Hex }
export const BATCH = 10000,
  TOTAL = 100000
type Key = { row_id: number; device_id: string; boot_epoch: number; seq_no: number }
type Raw = Key & { local: string; lat: string; lon: string; speed: string }
type Valid = Key & { utc: string; lat: number; lon: number; speed: number; reason: null }
type Row =
  Valid | (Key & { reason: 'INVALID_TIME' | 'OUT_OF_RANGE' | 'INVALID_COORD' | 'INVALID_SPEED' })
const natural = (r: Key) => [r.device_id, r.boot_epoch, r.seq_no].join('|')
function fields({ row_id, device_id, boot_epoch, seq_no }: Key) {
  return { row_id, device_id, boot_epoch, seq_no }
}
function raw(i: number): Raw {
  if (i && i % 97 === 0) return { ...raw(i - 1), row_id: i + 1 }
  const car = i % 500,
    seq = Math.floor(i / 500)
  const time = new Date(Date.UTC(2026, 4, 1, 3, 0, seq * 10)).toISOString().slice(11, 19)
  const r = {
    row_id: i + 1,
    device_id: 'unit-' + String(car).padStart(3, '0'),
    boot_epoch: 1,
    seq_no: seq,
    local: '01.05.2026 ' + time,
    lat: (55.68 + car * 0.0001).toFixed(6).replace('.', ','),
    lon: (52.1 + (200 - Math.abs((seq % 400) - 200)) * 0.002).toFixed(6).replace('.', ','),
    speed: String(40 + (car % 10)) + ',25',
  }
  if (i && i % 113 === 0) r.lat = r.lon = '999'
  else if (i && i % 157 === 0) r.local = '31.12.2018 23:59:59'
  else if (i && i % 379 === 0) r.speed = '-5'
  else if (i && i % 521 === 0) r.local = '31.02.2026 12:34:56'
  return r
}
function normalize(r: Raw): Row {
  const k = fields(r),
    s = r.local
  const iso = s.slice(6, 10) + '-' + s.slice(3, 5) + '-' + s.slice(0, 2) + 'T' + s.slice(11)
  const t = Date.parse(iso + 'Z')
  if (
    !/^\d{2}\.\d{2}\.\d{4} \d\d:\d\d:\d\d$/.test(s) ||
    !Number.isFinite(t) ||
    new Date(t).toISOString().slice(0, 19) !== iso
  )
    return { ...k, reason: 'INVALID_TIME' }
  const utc = new Date(t - 10800000).toISOString().replace('.000', '')
  if (utc < '2020' || utc >= '2030') return { ...k, reason: 'OUT_OF_RANGE' }
  const parse = (x: string) => (/^[+-]?\d+([.,]\d+)?$/.test(x) ? Number(x.replace(',', '.')) : NaN)
  const lat = parse(r.lat),
    lon = parse(r.lon),
    speed = parse(r.speed)
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return { ...k, reason: 'INVALID_COORD' }
  if (!(speed >= 0 && speed <= 250)) return { ...k, reason: 'INVALID_SPEED' }
  return { ...k, utc, lat, lon, speed, reason: null }
}
// Separate calendar and number parser for the source side of the audit.
function readSource(r: Raw): Row {
  const k = fields(r)
  const [d, m, y, h, min, sec] = r.local.split(/[. :]/).map(Number)
  const local = new Date(Date.UTC(y, m - 1, d, h, min, sec))
  const parts = [
    local.getUTCDate(),
    local.getUTCMonth() + 1,
    local.getUTCFullYear(),
    local.getUTCHours(),
    local.getUTCMinutes(),
    local.getUTCSeconds(),
  ]
  if (
    ![d, m, y, h, min, sec].every((v, i) => v === parts[i]) ||
    !/^\d\d\.\d\d\.\d{4} \d\d:\d\d:\d\d$/.test(r.local)
  )
    return { ...k, reason: 'INVALID_TIME' }
  local.setUTCHours(h - 3)
  if (local.getUTCFullYear() < 2020 || local.getUTCFullYear() > 2029)
    return { ...k, reason: 'OUT_OF_RANGE' }
  function number(raw: string, lo: number, hi: number) {
    const s = raw.replace(',', '.'),
      v = parseFloat(s)
    return /^[+-]?[0-9]+(?:\.[0-9]+)?$/.test(s) && lo <= v && v <= hi ? v : null
  }
  const lat = number(r.lat, -90, 90),
    lon = number(r.lon, -180, 180),
    speed = number(r.speed, 0, 250)
  if (lat === null || lon === null) return { ...k, reason: 'INVALID_COORD' }
  if (speed === null) return { ...k, reason: 'INVALID_SPEED' }
  return { ...k, utc: local.toISOString().slice(0, 19) + 'Z', lat, lon, speed, reason: null }
}
const encoder = new TextEncoder()
function canonical(r: Row) {
  if (r.reason !== null) return ''
  return (
    encoder.encode(r.device_id).length +
    ':' +
    [r.device_id, r.utc, r.lat.toFixed(6), r.lon.toFixed(6), r.speed.toFixed(2)].join('|') +
    '\n'
  )
}
class Side {
  tracks = new Map<string, Valid[]>()
  valid = 0
  quarantine = 0
  payload: string[] = []
  add(r: Row) {
    if (r.reason !== null) {
      this.quarantine++
      return ''
    }
    const list = this.tracks.get(r.device_id) ?? []
    list.push(r)
    this.tracks.set(r.device_id, list)
    this.valid++
    const data = canonical(r)
    this.payload.push(data)
    return data
  }
  digest() {
    const result = sha256Hex(this.payload.join(''))
    this.payload = []
    return result
  }
  metrics() {
    let distance = 0,
      speed = 0
    for (const points of this.tracks.values()) {
      points.sort((a, b) => (a.utc < b.utc ? -1 : a.utc > b.utc ? 1 : a.row_id - b.row_id))
      for (let i = 0; i < points.length; i++) {
        const a = points[i - 1],
          b = points[i]
        speed += b.speed
        if (a) distance += haversineM(a.lat, a.lon, b.lat, b.lon)
      }
    }
    return {
      vehicles: this.tracks.size,
      mean_speed_kmh: speed / (this.valid || 1),
      distance_km: distance / 1000,
    }
  }
}
export class MigrationLab {
  readonly source = Array.from({ length: TOTAL }, (_, i) => raw(i))
  private registry = new Map<string, number>()
  readonly target = new Map<number, Row>()
  checkpoint = 0
  inserted = 0
  quarantined = 0
  ignored = 0
  replay() {
    this.inserted = this.quarantined = this.ignored = 0
  }
  batch(index: number, crash = false) {
    const start = index * BATCH
    if (start > this.checkpoint || index < 0 || start >= TOTAL || !Number.isInteger(index))
      throw RangeError('Порядок батчей')
    const stage = new Map<string, Row>()
    for (let i = start; i < start + BATCH; i++) {
      if (crash && i === start + BATCH / 2) return false
      const r = this.source[i],
        key = natural(r)
      if (!this.registry.has(key) && !stage.has(key)) stage.set(key, normalize(r))
    }
    for (const [key, r] of stage) {
      this.registry.set(key, r.row_id)
      this.target.set(r.row_id, r)
      if (r.reason) this.quarantined++
      else this.inserted++
    }
    this.ignored += BATCH - stage.size
    this.checkpoint = Math.max(this.checkpoint, start + BATCH)
    return true
  }
  corrupt() {
    const row = this.target.get(TOTAL / 2)
    if (row?.reason !== null) throw Error('Нет контрольной строки')
    this.target.set(row.row_id, { ...row, lat: row.lat + ((12 / R) * 180) / Math.PI })
  }
  reconcile() {
    const left = new Side(),
      right = new Side(),
      seen = new Set<string>()
    const missing: number[] = [],
      extra: number[] = [],
      ledger: number[] = [],
      changed: number[] = [],
      bad: number[] = []
    const digests: { batch: number; source: string; target: string }[] = []
    let delta = 0,
      worst: number | null = null
    const targets = [...this.target.values()].sort((a, b) => a.row_id - b.row_id)
    let cursor = 0
    const addExtra = (r: Row) => {
      extra.push(r.row_id)
      right.add(r)
    }
    for (let i = 0; i < TOTAL; i++) {
      const r = this.source[i],
        id = r.row_id,
        key = natural(r)
      while (targets[cursor]?.row_id < id) addExtra(targets[cursor++])
      if (!seen.has(key)) {
        seen.add(key)
        const a = readSource(r),
          expected = left.add(a)
        if (targets[cursor]?.row_id !== id) missing.push(id)
        else {
          const b = targets[cursor++]
          if (natural(b) !== key || a.reason !== b.reason) {
            missing.push(id)
            extra.push(id)
          }
          if (right.add(b) !== expected) changed.push(id)
          if (a.reason === null && b.reason === null) {
            const dist = haversineM(a.lat, a.lon, b.lat, b.lon)
            if (dist > delta) {
              delta = dist
              worst = id
            }
          }
        }
      } else if (targets[cursor]?.row_id === id) addExtra(targets[cursor++])
      if (i === TOTAL - 1) while (cursor < targets.length) addExtra(targets[cursor++])
      if (id % BATCH === 0) {
        const source = left.digest(),
          target = right.digest(),
          batch = id / BATCH
        digests.push({ batch, source, target })
        if (source !== target) bad.push(batch)
      }
    }
    for (const [key, id] of this.registry) {
      const r = this.target.get(id)
      if (!r || natural(r) !== key) ledger.push(id)
    }
    for (const r of targets) if (this.registry.get(natural(r)) !== r.row_id) ledger.push(r.row_id)
    const source = left.metrics(),
      target = right.metrics()
    const close = Object.entries(source).every(
      ([k, v]) => Math.abs(v - target[k as keyof typeof target]) <= Math.max(1e-9, Math.abs(v) * 1e-12),
    )
    const levels = {
      '1_counts': {
        ok: seen.size === right.valid + right.quarantine,
        source_total: TOTAL,
        deduped: TOTAL - seen.size,
        target_valid: right.valid,
        target_quarantine: right.quarantine,
      },
      '2_keys': {
        ok: !(missing.length + extra.length + ledger.length),
        missing_in_target: missing,
        extra_in_target: extra,
        registry_mismatches: ledger,
      },
      '3_sha256': { ok: !bad.length, mismatched_batches: bad, changed_row_ids: changed, digests },
      '4_business': { ok: close, source, target },
      '5_geometry': { ok: delta <= 0.5, tolerance_m: 0.5, row_id: worst, delta_m: delta },
    }
    return { status: Object.values(levels).every((v) => v.ok) ? 'PASS' : 'DETECTED', levels }
  }
}
export type Report = ReturnType<MigrationLab['reconcile']>

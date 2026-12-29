// TypeScript | core.test.ts | FleetScope contracts
import { describe, it, expect } from 'vitest'
import {
  haversineM,
  bearingDeg,
  pointInPolygonWithBoundary as covers,
  pointToPolylineDistanceM as project,
} from '../geo'
import { GeofenceFSM } from '../geofenceFsm'
import { Ingestor, packetKey, type Packet } from '../ingestor'
import { MigrationLab, sha256Hex } from '../migrationLab'
import { Fleet, roads, zones } from '../fleet'
import evidence from '../../data/evidence.json'
const ring = [
  [55, 51],
  [55, 52],
  [56, 52],
  [56, 51],
] as const
describe('WGS-84', () => {
  it('distance, direction and closest point', () => {
    expect(haversineM(0, 0, 0, 1)).toBeCloseTo(111195.08, 2)
    expect(bearingDeg(0, 0, 0, -1)).toBe(270)
    const p = project(0.001, 2, [
      [0, 0],
      [0, 1],
      [0, 1],
      [0, 4],
    ])
    expect(p.distanceM).toBeCloseTo(110.574, 3)
    expect(p.fraction).toBeCloseTo(0.5)
    expect(p.closest).toEqual([0, 2])
    expect(() => project(0, 0, [])).toThrow()
  })
  it('includes edges and vertices independent of winding', () => {
    for (const polygon of [ring, [...ring].reverse(), [...ring, ring[0]]]) {
      for (const [y, x] of [...ring, [55, 51.5], [55.5, 52]]) expect(covers(y, x, polygon, 0)).toBe(true)
    }
    expect(covers(54.999995, 51.5, ring)).toBe(true)
    expect(covers(54.999995, 51.5, ring, 0)).toBe(false)
    expect(
      covers(0, 180, [
        [-1, 179],
        [-1, -179],
        [1, -179],
        [1, 179],
      ]),
    ).toBe(true)
  })
  it('confirms both transitions and cancels jitter', () => {
    const f = new GeofenceFSM(ring)
    const step = (lat: number) => [f.update(lat, 51.5), f.state]
    expect(step(55.001)).toEqual([null, 'ENTER_PENDING'])
    expect(step(55.00001)).toEqual([null, 'OUTSIDE'])
    step(55.001)
    expect(step(55.001)).toEqual(['ENTER', 'INSIDE'])
    expect(step(54.99)).toEqual([null, 'EXIT_PENDING'])
    expect(step(54.99998)).toEqual([null, 'INSIDE'])
    step(54.99)
    expect(step(54.99)).toEqual(['EXIT', 'OUTSIDE'])
  })
})
const packet = (sec: number, patch: Partial<Packet> = {}): Packet => ({
  device_id: 'A',
  seq_no: sec,
  boot_epoch: 1,
  event_time_utc: sec * 1000,
  received_at_utc: sec * 1000,
  lat: 55,
  lon: 51,
  speed_kmh: 0,
  heading: 0,
  ignition: true,
  hdop: 1,
  ...patch,
})
describe('Ingestor', () => {
  it('drops 100 duplicates, orders late arrivals and updates only adjacent distances', () => {
    const e = new Ingestor(),
      p = packet(20)
    e.ingest(p)
    for (let i = 0; i < 100; i++) expect(e.ingest(p)).toBe('DUPLICATE')
    e.ingest(packet(0))
    e.ingest(packet(10, { lat: 55.0005, speed_kmh: 10 }))
    expect(e.current_state.get('A')).toBe(p)
    expect(e.history.get('A')?.map((x) => x.seq_no)).toEqual([0, 10, 20])
    expect(e.aggregates.get('A')?.distance_m).toBeCloseTo(2 * haversineM(55, 51, 55.0005, 51))
    expect(e.ingest({ ...p, boot_epoch: 2 })).toBe('ACCEPTED')
  })
  it.each([
    ['TELEPORT_SPEED', packet(1, { lat: 56 })],
    ['IMPOSSIBLE_ACCEL', packet(1, { speed_kmh: 30 })],
    ['SPEED_MISMATCH', packet(10, { speed_kmh: 46 })],
    ['GPS_GAP', packet(181)],
    ['INVALID_COORD', packet(10, { lat: NaN })],
    ['ROUTE_DEVIATION', packet(100, { lat: 55.005 })],
  ] as const)('quarantines %s once', (reason, p) => {
    const e = new Ingestor({
        A: [
          [55, 50],
          [55, 52],
        ],
      }),
      first = packet(0)
    e.ingest(first)
    expect(e.ingest(p)).toBe('QUARANTINED')
    expect(e.telemetry_quarantine.get(packetKey(p))?.reasons).toContain(reason)
    expect(e.ingest(p)).toBe('DUPLICATE')
    expect(e.current_state.get('A')).toBe(first)
  })
  it('recovers from a gap without adding mileage', () => {
    const e = new Ingestor()
    e.ingest(packet(0))
    e.ingest(packet(181, { lat: 56 }))
    expect(e.ingest(packet(191, { lat: 56 }))).toBe('ACCEPTED')
    expect(e.aggregates.get('A')?.distance_m).toBe(0)
  })
})
describe('Dispatcher', () => {
  it('keeps all 500 vehicles on the network and isolates injections', () => {
    const f = new Fleet(Date.UTC(2026, 4, 1))
    expect(f.vehicles).toHaveLength(500)
    expect([roads.length, zones.length]).toEqual([13, 12])
    for (let i = 0; i < 180; i++) f.step()
    expect(f.engine.stats).toEqual({ ACCEPTED: 136000, DUPLICATE: 0, QUARANTINED: 2 })
    for (const v of f.vehicles) {
      const before = f.engine.current_state.get(v.id)!
      expect(project(before.lat, before.lon, v.road.line).distanceM).toBeLessThan(0.001)
      const result = f.inject(v, 'route')
      expect(result.vector?.distanceM).toBeCloseTo(2400, 3)
      expect(result.event.detail).toContain('ROUTE_DEVIATION')
      expect(f.engine.current_state.get(v.id)).toBe(before)
    }
    const v = f.vehicles[0],
      before = f.engine.current_state.get(v.id)
    expect(f.inject(v, 'jump').event.detail).toContain('TELEPORT_SPEED + IMPOSSIBLE_ACCEL')
    expect(f.inject(v, 'duplicate').event.detail).toContain('ACCEPTED')
    expect(f.engine.stats.DUPLICATE).toBe(100)
    expect(f.engine.current_state.get(v.id)).toBe(before)
    expect(f.inject(v, 'bounce').event.detail).toBe('ENTER_PENDING → OUTSIDE → ENTER_PENDING → INSIDE')
    f.step()
    expect(f.engine.stats.ACCEPTED).toBe(136501)
  })
})
describe('ETL', () => {
  it('SHA-256 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
  it('100k rollback, resume, Python parity, replay and corruption', () => {
    const lab = new MigrationLab()
    for (let i = 0; i < 4; i++) lab.batch(i)
    const count = lab.target.size
    expect(lab.batch(4, true)).toBe(false)
    expect(lab.target.size).toBe(count)
    expect(lab.checkpoint).toBe(40000)
    for (let i = lab.checkpoint / 10000; i < 10; i++) lab.batch(i)
    expect(lab.checkpoint).toBe(100000)
    expect(lab.target.get(1)).toMatchObject({ utc: '2026-05-01T00:00:00Z' })
    lab.replay()
    for (let i = 0; i < 10; i++) lab.batch(i)
    expect([lab.inserted, lab.quarantined, lab.ignored]).toEqual([0, 0, 100000])
    const clean = lab.reconcile()
    expect(clean.status).toBe('PASS')
    for (const d of evidence.migration_1m.clean.levels['3_sha256'].sample_digests.slice(0, 2))
      expect(clean.levels['3_sha256'].digests[d.batch].target).toBe(d.source)
    lab.corrupt()
    const { levels: l } = lab.reconcile()
    expect(l['1_counts'].ok && l['2_keys'].ok).toBe(true)
    expect(l['3_sha256'].mismatched_batches).toEqual([5])
    expect(l['3_sha256'].changed_row_ids).toEqual([50000])
    expect(l['4_business'].ok).toBe(false)
    expect(l['5_geometry'].row_id).toBe(50000)
    expect(l['5_geometry'].delta_m).toBeCloseTo(12, 6)
  }, 30000)
})

// TypeScript | geo.ts | WGS-84, [lat, lon]
export type Point = readonly [number, number]
export type Line = readonly Point[]
const A = 6378137,
  F = 1 / 298.257223563,
  E2 = F * (2 - F)
export const R = A * (1 - F / 3)
const rad = Math.PI / 180
export function haversineM(y: number, x: number, v: number, u: number) {
  const h =
    Math.sin(((v - y) * rad) / 2) ** 2 +
    Math.cos(y * rad) * Math.cos(v * rad) * Math.sin(((u - x) * rad) / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(Math.min(1, h)))
}
export function bearingDeg(y: number, x: number, v: number, u: number) {
  const a = y * rad,
    b = v * rad,
    d = (u - x) * rad
  return (
    (Math.atan2(
      Math.sin(d) * Math.cos(b),
      Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(d),
    ) /
      rad +
      360) %
    360
  )
}
export function metersPerDegree(lat: number) {
  const w = Math.sqrt(1 - E2 * Math.sin(lat * rad) ** 2)
  return { east: (A * rad * Math.cos(lat * rad)) / w, north: (A * rad * (1 - E2)) / w ** 3 }
}
function local(lat: number, lon: number, line: Line) {
  const { east, north } = metersPerDegree(lat)
  let last = lon
  const points = line.map(([y, x]) => {
    last += ((x - last + 540) % 360) - 180
    return [(last - lon) * east, (y - lat) * north] as const
  })
  return { points, east, north }
}
function project([x, y]: Point, [u, v]: Point) {
  const dx = u - x,
    dy = v - y,
    d2 = dx * dx + dy * dy
  const t = d2 ? Math.min(1, Math.max(0, -(x * dx + y * dy) / d2)) : 0
  const px = x + dx * t,
    py = y + dy * t
  return { distance: Math.hypot(px, py), length: Math.sqrt(d2), px, py, t }
}
export function pointToPolylineDistanceM(lat: number, lon: number, line: Line) {
  if (!line.length) throw RangeError('Пустая линия')
  const { points, east, north } = local(lat, lon, line)
  let best = project(points[0], points[0]),
    along = 0,
    total = 0
  for (let i = 1; i < points.length; i++) {
    const p = project(points[i - 1], points[i])
    if (p.distance < best.distance) {
      best = p
      along = total + p.t * p.length
    }
    total += p.length
  }
  return {
    distanceM: best.distance,
    fraction: total ? along / total : 0,
    closest: [lat + best.py / north, ((lon + best.px / east + 540) % 360) - 180] as Point,
  }
}
export function signedBoundaryM(lat: number, lon: number, ring: Line) {
  const { points } = local(lat, lon, ring)
  if (new Set(points.map(String)).size < 3) throw RangeError('Нужны три разные вершины')
  let a = points[points.length - 1],
    inside = false,
    nearest = Infinity
  for (const b of points) {
    nearest = Math.min(nearest, project(a, b).distance)
    const [x, y] = a,
      [u, v] = b
    if (y > 0 !== v > 0 && x + ((u - x) * y) / (y - v) > 0) inside = !inside
    a = b
  }
  return inside ? nearest : -nearest
}
export function pointInPolygonWithBoundary(lat: number, lon: number, ring: Line, epsM = 1) {
  if (epsM < 0) throw RangeError('Отрицательный допуск')
  return signedBoundaryM(lat, lon, ring) >= -Math.max(epsM, 1e-8)
}

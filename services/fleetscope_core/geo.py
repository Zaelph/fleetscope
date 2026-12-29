# Python | geo.py | WGS-84 coordinates in (latitude, longitude) order
from math import asin, atan2, cos, degrees, hypot, radians, sin, sqrt
from typing import NamedTuple

A = 6_378_137.0
F = 1 / 298.257223563
R = A * (1 - F / 3)  # IUGG mean radius
E2 = F * (2 - F)


def haversine_m(lat1, lon1, lat2, lon2):
    a = (
        sin(radians(lat2 - lat1) / 2) ** 2
        + cos(radians(lat1)) * cos(radians(lat2)) * sin(radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * R * asin(sqrt(min(1.0, a)))


def bearing_deg(lat1, lon1, lat2, lon2):
    a, b, dl = radians(lat1), radians(lat2), radians(lon2 - lon1)
    return degrees(atan2(sin(dl) * cos(b), cos(a) * sin(b) - sin(a) * cos(b) * cos(dl))) % 360


class Projection(NamedTuple):
    distance_m: float
    fraction: float


def _local(lat, lon, points):
    phi = radians(lat)
    w = sqrt(1 - E2 * sin(phi) ** 2)
    east, north = radians(A * cos(phi) / w), radians(A * (1 - E2) / w**3)
    previous = lon
    for y, x in points:
        x = previous + ((x - previous + 180) % 360 - 180)
        previous = x
        yield (x - lon) * east, (y - lat) * north


def _project(x, y, u, v):
    dx, dy = u - x, v - y
    d2 = dx * dx + dy * dy
    t = min(1.0, max(0.0, -(x * dx + y * dy) / d2)) if d2 else 0.0
    return hypot(x + dx * t, y + dy * t), t, sqrt(d2)


def point_to_polyline_distance_m(lat, lon, line):
    points = iter(_local(lat, lon, line))
    a = next(points, None)
    if a is None:
        raise ValueError("empty line")
    best, along, total = hypot(*a), 0.0, 0.0
    for b in points:
        distance, t, length = _project(*a, *b)
        if distance < best:
            best, along = distance, total + t * length
        total += length
        a = b
    return Projection(best, along / total if total else 0.0)


def signed_boundary_m(lat, lon, ring):
    """Positive inside a simple regional polygon, negative outside."""
    points = list(_local(lat, lon, ring))
    if len(set(points)) < 3:
        raise ValueError("need three distinct vertices")
    x, y = points[-1]
    inside, nearest = False, float("inf")
    for u, v in points:
        nearest = min(nearest, _project(x, y, u, v)[0])
        if (y > 0) != (v > 0) and x + (u - x) * y / (y - v) > 0:
            inside = not inside
        x, y = u, v
    return nearest if inside else -nearest


def point_in_polygon_with_boundary(lat, lon, ring, eps_m=1.0):
    if eps_m < 0:
        raise ValueError("negative tolerance")
    return signed_boundary_m(lat, lon, ring) >= -max(eps_m, 1e-8)

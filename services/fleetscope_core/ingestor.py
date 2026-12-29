# Python | ingestor.py | process-local telemetry stream
from bisect import bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
from operator import attrgetter
from threading import RLock

from .geo import haversine_m, point_to_polyline_distance_m


@dataclass(frozen=True, slots=True)
class TelemetryPacket:
    device_id: str
    boot_epoch: int
    seq_no: int
    event_time_utc: datetime
    received_at_utc: datetime
    lat: float
    lon: float
    speed_kmh: float
    heading: float
    ignition: bool
    hdop: float

    @property
    def key(self):
        return self.device_id, self.boot_epoch, self.seq_no

    def __post_init__(self):
        if not isinstance(self.device_id, str) or not self.device_id.strip():
            raise ValueError("invalid device_id")
        if any(type(v) is not int or not 0 <= v < 2**63 for v in self.key[1:]):
            raise ValueError("invalid sequence")
        if any(
            not isinstance(t, datetime) or t.utcoffset() != timedelta(0)
            for t in (self.event_time_utc, self.received_at_utc)
        ):
            raise ValueError("UTC timestamps required")
        if any(
            type(v) not in (int, float)
            for v in (self.lat, self.lon, self.speed_kmh, self.heading, self.hdop)
        ):
            raise ValueError("numbers required")
        if (
            type(self.ignition) is not bool
            or not 0 <= self.heading < 360
            or not 0 <= self.hdop < float("inf")
            or not 0 <= self.speed_kmh < float("inf")
        ):
            raise ValueError("invalid packet fields")


def _distance(a, b):
    return haversine_m(a.lat, a.lon, b.lat, b.lon) if a and b else 0.0


def _track_segment(a, b):
    if a is None or b is None or (b.event_time_utc - a.event_time_utc).total_seconds() > 180:
        return 0.0
    return _distance(a, b)


@dataclass(slots=True)
class Aggregate:
    count: int = 0
    distance_m: float = 0.0
    speed_sum: float = 0.0

    @property
    def mean_speed_kmh(self):
        return self.speed_sum / self.count if self.count else 0.0


def _movement(a, b):
    seconds = (b.event_time_utc - a.event_time_utc).total_seconds()
    meters = _distance(a, b)
    if seconds > 180:
        return ["GPS_GAP"]
    if not seconds:
        return ["TELEPORT_SPEED"] if meters else []
    calculated = meters * 3.6 / seconds
    reasons = []
    if calculated > 160:
        reasons.append("TELEPORT_SPEED")
    if abs(b.speed_kmh - a.speed_kmh) > 8 * 3.6 * seconds:
        reasons.append("IMPOSSIBLE_ACCEL")
    if abs(calculated - b.speed_kmh) > 45:
        reasons.append("SPEED_MISMATCH")
    return reasons


class Ingestor:
    def __init__(self, routes=None):
        self.routes = {k: tuple(v) for k, v in (routes or {}).items()}
        self.history = defaultdict(list)
        self.current_state = {}
        self.aggregates = defaultdict(Aggregate)
        self.telemetry_quarantine = {}
        self._seen = set()
        self._gap = {}
        self._lock = RLock()
        self.stats = Counter()

    def ingest(self, packet):
        with self._lock:
            if packet.key in self._seen:
                self.stats["DUPLICATE"] += 1
                return "DUPLICATE"
            result = self._insert(packet)
            self._seen.add(packet.key)
            self.stats[result] += 1
            return result

    def _insert(self, p):
        device = p.device_id
        track = self.history[device]
        i = bisect_right(track, p.event_time_utc, key=attrgetter("event_time_utc"))
        prev = track[i - 1] if i else None
        nxt = track[i] if i < len(track) else None
        reasons = []
        if not (-90 <= p.lat <= 90 and -180 <= p.lon <= 180):
            reasons.append("INVALID_COORD")
        else:
            anchor = self._gap.get(device)
            if (
                not nxt
                and anchor
                and prev
                and prev.event_time_utc < anchor.event_time_utc < p.event_time_utc
            ):
                prev_ref = anchor
            else:
                prev_ref = prev
            if prev_ref:
                reasons.extend(_movement(prev_ref, p))
            if nxt:
                reasons.extend(_movement(p, nxt))
            line = self.routes.get(device)
            if line and point_to_polyline_distance_m(p.lat, p.lon, line).distance_m > 500:
                reasons.append("ROUTE_DEVIATION")
        if reasons:
            if not nxt and reasons == ["GPS_GAP"]:
                self._gap[device] = p
            self.telemetry_quarantine[p.key] = (p, tuple(dict.fromkeys(reasons)))
            return "QUARANTINED"

        # Splice two segments in place of the old one, even on a late delivery.
        agg = self.aggregates[device]
        agg.distance_m += _track_segment(prev, p) + _track_segment(p, nxt) - _track_segment(prev, nxt)
        agg.count += 1
        agg.speed_sum += p.speed_kmh
        track.insert(i, p)
        if not nxt:
            self.current_state[device] = p
            if device in self._gap and self._gap[device].event_time_utc <= p.event_time_utc:
                del self._gap[device]
        return "ACCEPTED"

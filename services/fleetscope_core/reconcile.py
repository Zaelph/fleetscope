# Python | reconcile.py | read-only source/target comparison, independent of ETL
import hashlib
import itertools
import math
import re
from collections import defaultdict
from datetime import UTC, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from functools import lru_cache

from .geo import haversine_m

MOSCOW = timezone(timedelta(hours=3))
DECIMAL = re.compile(r"[+-]?\d+(?:\.\d+)?", re.ASCII)
TARGET = """
SELECT row_id,device_id,boot_epoch,seq_no,event_time_utc,lat,lon,speed_kmh,NULL
FROM target_telemetry
UNION ALL
SELECT row_id,device_id,boot_epoch,seq_no,NULL,NULL,NULL,NULL,reason FROM target_quarantine
ORDER BY row_id
"""


@lru_cache(maxsize=4096)
def _read_time(text):
    try:
        local = datetime.strptime(text, "%d.%m.%Y %H:%M:%S")
        if local.strftime("%d.%m.%Y %H:%M:%S") != text:
            return None
        return local.replace(tzinfo=MOSCOW).astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (ValueError, OverflowError):
        return None


def _number(text, low, high):
    text = text.replace(",", ".")
    if DECIMAL.fullmatch(text):
        value = float(text)
        if low <= value <= high:
            return value
    return None


def _source_record(row):
    when = _read_time(row[4])
    if when is None:
        reason = "INVALID_TIME"
    elif int(when[:4]) not in range(2020, 2030):
        reason = "OUT_OF_RANGE"
    else:
        lat = _number(row[5], -90, 90)
        lon = _number(row[6], -180, 180)
        speed = _number(row[7], 0, 250)
        if lat is None or lon is None:
            reason = "INVALID_COORD"
        elif speed is None:
            reason = "INVALID_SPEED"
        else:
            return (*row[:4], when, lat, lon, speed, None)
    return (*row[:4], None, None, None, None, reason)


def _fixed(value, digits):
    # PostgreSQL round(numeric) breaks ties away from zero.
    raw = str(value)
    if "e" in raw or len(raw.partition(".")[2]) > digits:
        value = Decimal(raw).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    return format(value or 0, f".{digits}f")


def _canonical(row):
    _, device, _, _, stamp, lat, lon, speed, _ = row
    return (
        f"{len(device.encode())}:{device}|{stamp}|{_fixed(lat, 6)}|{_fixed(lon, 6)}|{_fixed(speed, 2)}\n"
    ).encode()


class _Side:
    def __init__(self, batch_size):
        self.batch_size = batch_size
        self.hashes = defaultdict(hashlib.sha256)
        self.tracks = defaultdict(list)
        self.valid = self.quarantine = 0

    def add(self, row):
        if row[8] is not None:
            self.quarantine += 1
            return None
        self.valid += 1
        data = _canonical(row)
        self.hashes[(row[0] - 1) // self.batch_size].update(data)
        self.tracks[row[1]].append((row[4], row[0], row[5], row[6], row[7]))
        return data

    def metrics(self):
        meters = speed = 0.0
        for points in self.tracks.values():
            points.sort()
            speed += math.fsum(p[4] for p in points)
            meters += math.fsum(
                haversine_m(a[2], a[3], b[2], b[3]) for a, b in itertools.pairwise(points)
            )
        return {
            "distance_km": meters / 1000,
            "mean_speed_kmh": speed / (self.valid or 1),
            "vehicles": len(self.tracks),
        }


def reconcile(db, batch_size=10_000, tolerance_m=0.5):
    if batch_size < 1 or not math.isfinite(tolerance_m) or tolerance_m < 0:
        raise ValueError("invalid comparison parameters")
    # Pin both reads to one SQLite snapshot, preserving any caller transaction.
    db.execute("SAVEPOINT verify_snapshot")
    try:
        return _compare(db, batch_size, tolerance_m)
    finally:
        db.execute("RELEASE verify_snapshot")


def _compare(db, batch_size, tolerance_m):
    src, dst = _Side(batch_size), _Side(batch_size)
    seen = set()
    total = duplicates = 0
    missing, extra, changed = [], [], []
    max_delta, worst_id = 0.0, None
    target = iter(db.execute(TARGET))
    current = next(target, None)
    for raw in db.execute("SELECT * FROM legacy_gps_raw ORDER BY row_id"):
        total += 1
        natural = raw[1:4]
        if natural in seen:
            duplicates += 1
            continue
        seen.add(natural)
        row = _source_record(raw)
        expected = src.add(row)
        while current and current[0] < row[0]:
            extra.append(current[0])
            dst.add(current)
            current = next(target, None)
        if not current or current[0] > row[0]:
            missing.append(row[0])
            continue
        actual = dst.add(current)
        if current[:4] != row[:4] or current[8] != row[8]:
            missing.append(row[0])
            extra.append(current[0])
        if actual != expected:
            changed.append(row[0])
        if actual and expected:
            delta = haversine_m(row[5], row[6], current[5], current[6])
            if delta > max_delta:
                max_delta, worst_id = delta, row[0]
        current = next(target, None)
    while current:
        extra.append(current[0])
        dst.add(current)
        current = next(target, None)

    ledger = [
        r[0]
        for r in db.execute("""
        SELECT k.row_id FROM target_keys k
        LEFT JOIN target_telemetry t USING(row_id)
        LEFT JOIN target_quarantine q USING(row_id)
        WHERE (t.row_id IS NULL) = (q.row_id IS NULL)
           OR (k.device_id,k.boot_epoch,k.seq_no,k.event_time_utc)
              IS NOT (coalesce(t.device_id,q.device_id),coalesce(t.boot_epoch,q.boot_epoch),
                      coalesce(t.seq_no,q.seq_no),t.event_time_utc)
        UNION ALL SELECT row_id FROM target_telemetry t
            WHERE NOT EXISTS (SELECT 1 FROM target_keys k WHERE k.row_id=t.row_id)
        UNION ALL SELECT row_id FROM target_quarantine q
            WHERE NOT EXISTS (SELECT 1 FROM target_keys k WHERE k.row_id=q.row_id)
        ORDER BY 1
    """)
    ]
    bad_batches, digests = [], []
    for batch in sorted(src.hashes.keys() | dst.hashes.keys()):
        a, b = src.hashes[batch].hexdigest(), dst.hashes[batch].hexdigest()
        digests.append({"batch": batch, "source": a, "target": b})
        if a != b:
            bad_batches.append(batch)
    left, right = src.metrics(), dst.metrics()
    metrics_ok = all(math.isclose(v, right[k], rel_tol=1e-12, abs_tol=1e-9) for k, v in left.items())
    levels = {
        "1_counts": {
            "ok": total - duplicates == dst.valid + dst.quarantine,
            "source_total": total,
            "deduped": duplicates,
            "target_valid": dst.valid,
            "target_quarantine": dst.quarantine,
        },
        "2_keys": {
            "ok": not (missing or extra or ledger),
            "missing_in_target": missing,
            "extra_in_target": extra,
            "registry_mismatches": ledger,
        },
        "3_sha256": {
            "ok": not bad_batches,
            "mismatched_batches": bad_batches,
            "changed_row_ids": changed,
            "digests": digests,
        },
        "4_business": {"ok": metrics_ok, "source": left, "target": right},
        "5_geometry": {
            "ok": max_delta <= tolerance_m,
            "tolerance_m": tolerance_m,
            "row_id": worst_id,
            "delta_m": max_delta,
        },
    }
    return {"status": "PASS" if all(v["ok"] for v in levels.values()) else "DETECTED", "levels": levels}

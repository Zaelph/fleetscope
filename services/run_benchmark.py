# Python | run_benchmark.py | reproducible disk-backed migration and in-process load
import argparse
import json
import math
import platform
import sqlite3
import sys
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from time import perf_counter, perf_counter_ns

from fleetscope_core.geo import R
from fleetscope_core.ingestor import Ingestor, TelemetryPacket
from fleetscope_core.migrator import Migrator, SimulatedCrash, connect
from fleetscope_core.reconcile import reconcile

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "evidence"
DEFAULT_ROWS = 250_000
BATCH = 10_000
FLEET = 500
START = datetime(2026, 5, 1, tzinfo=UTC)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def generate(rows):
    previous = None
    for i in range(rows):
        seq, car = divmod(i, FLEET)
        if car == 0:
            stamp = (START + timedelta(hours=3, seconds=seq * 10)).strftime("%d.%m.%Y %H:%M:%S")
        if i and i % 97 == 0:
            yield (i + 1, *previous)
            continue
        lat = f"{55.68 + car * 0.0001:.6f}".replace(".", ",")
        lon = f"{52.1 + (200 - abs(seq % 400 - 200)) * 0.002:.6f}".replace(".", ",")
        local, speed = stamp, f"{40 + car % 10},25"
        if i and i % 113 == 0:
            lat = lon = "999"
        elif i and i % 157 == 0:
            local = "31.12.2018 23:59:59"
        elif i and i % 379 == 0:
            speed = "-5"
        elif i and i % 521 == 0:
            local = "31.02.2026 12:34:56"
        previous = (f"unit-{car:03d}", 1, seq, local, lat, lon, speed)
        yield (i + 1, *previous)


def migration(rows, directory):
    path = directory / "migration.sqlite"
    timings = {}
    started = perf_counter()
    db = connect(path)
    try:
        with db:
            db.executemany("INSERT INTO legacy_gps_raw VALUES (?,?,?,?,?,?,?,?)", generate(rows))
        timings["generate"] = perf_counter() - started
        size = min(BATCH, rows // 2)
        crash = rows // (size * 2)
        t = perf_counter()
        try:
            Migrator(db, size).run(crash_after_batch=crash)
        except SimulatedCrash:
            pass
        else:
            raise RuntimeError("crash injection failed")
        db.close()
        db = connect(path)
        importer = Migrator(db, size)
        checkpoint = importer.checkpoint()
        require(checkpoint == crash * size, "wrong durable checkpoint")
        resumed = importer.resume()
        timings["crash_reopen_resume"] = perf_counter() - t
        require(
            importer.checkpoint() == rows and checkpoint + resumed["scanned"] == rows, "incomplete resume"
        )
        t = perf_counter()
        replay = importer.run()
        timings["replay"] = perf_counter() - t
        require(replay["ignored"] == rows, "non-idempotent replay")
        t = perf_counter()
        clean = reconcile(db, size)
        timings["clean_check"] = perf_counter() - t
        require(clean["status"] == "PASS", "clean comparison failed")
        row_id = db.execute(
            "SELECT min(row_id) FROM target_telemetry WHERE row_id>=?", (rows // 2,)
        ).fetchone()[0]
        with db:
            db.execute(
                "UPDATE target_telemetry SET lat=lat+? WHERE row_id=?", (math.degrees(12 / R), row_id)
            )
        t = perf_counter()
        dirty = reconcile(db, size)
        timings["corrupt_check"] = perf_counter() - t
        levels = dirty["levels"]
        geo = levels["5_geometry"]
        require(
            levels["1_counts"]["ok"]
            and levels["2_keys"]["ok"]
            and not levels["3_sha256"]["ok"]
            and levels["3_sha256"]["changed_row_ids"] == [row_id]
            and not geo["ok"]
            and geo["row_id"] == row_id
            and abs(geo["delta_m"] - 12) < 1e-5,
            "corruption was not isolated",
        )
    finally:
        db.close()
    elapsed = perf_counter() - started
    return {
        "rows": rows,
        "batch_size": size,
        "crash_after_batch": crash,
        "checkpoint": checkpoint,
        "resume": resumed,
        "replay": replay,
        "clean": clean,
        "injected_row_id": row_id,
        "corrupted": dirty,
        "seconds": timings,
        "total_seconds": elapsed,
        "migration_rows_per_second": rows / timings["crash_reopen_resume"],
    }


def stress():
    packets = []
    for seq in range(100):
        stamp = START + timedelta(seconds=10 * seq)
        for car in range(FLEET):
            packets.append(
                TelemetryPacket(
                    f"unit-{car:03d}",
                    1,
                    seq,
                    stamp,
                    stamp,
                    55.68 + car * 0.0001,
                    52.1 + seq * 0.002,
                    45,
                    90,
                    True,
                    1,
                )
            )
    line = [(55.705, 52.09), (55.705, 52.32)]
    engine = Ingestor({p.device_id: [(p.lat, x) for _, x in line] for p in packets[:FLEET]})
    samples = []
    start = perf_counter_ns()
    for p in packets:
        t = perf_counter_ns()
        engine.ingest(p)
        samples.append(perf_counter_ns() - t)
    duration = (perf_counter_ns() - start) / 1e9
    samples.sort()
    require(
        engine.stats["ACCEPTED"] == len(packets) and len(engine.current_state) == FLEET,
        "stress packet loss",
    )
    return {
        "vehicles": FLEET,
        "packets": len(samples),
        "seconds": duration,
        "packets/sec": len(samples) / duration,
        "counts": dict(engine.stats),
        "latency_ms": {
            f"p{q}": samples[math.ceil(q * len(samples) / 100) - 1] / 1e6 for q in (50, 95, 99)
        },
        "scope": "single-thread Ingestor.ingest, route check on, prebuilt packets, no HTTP or DB",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--rows", type=int, default=DEFAULT_ROWS)
    args = parser.parse_args()
    if args.rows < 2:
        parser.error("--rows must be at least 2")
    EVIDENCE.mkdir(exist_ok=True)
    meta = {
        "started_utc": datetime.now(UTC).isoformat(),
        "python": sys.version.split()[0],
        "sqlite": sqlite3.sqlite_version,
        "os": platform.system(),
        "machine": platform.machine(),
    }
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        result = migration(args.rows, Path(temp))
    load = stress()
    for name, report in (("migration_benchmark", result), ("telemetry_stress", load)):
        path = EVIDENCE / (name + ".json")
        staging = path.with_suffix(".tmp")
        staging.write_text(
            json.dumps({"run": meta, **report}, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
        staging.replace(path)
    print(result["rows"], result["seconds"], result["total_seconds"])
    print(
        result["clean"]["status"],
        result["corrupted"]["status"],
        result["corrupted"]["levels"]["5_geometry"],
    )
    print(load)


if __name__ == "__main__":
    main()

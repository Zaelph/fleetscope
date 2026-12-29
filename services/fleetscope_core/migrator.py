# Python | migrator.py | SQLite implementation of the FleetScope import contract
import sqlite3
from datetime import datetime, timedelta
from functools import lru_cache
from math import isfinite
from re import compile

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS legacy_gps_raw (
 row_id INTEGER PRIMARY KEY CHECK(row_id>0), device_id TEXT NOT NULL,
 boot_epoch INTEGER NOT NULL, seq_no INTEGER NOT NULL,
 event_local TEXT NOT NULL, lat_raw TEXT NOT NULL, lon_raw TEXT NOT NULL, speed_raw TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS target_keys (
 row_id INTEGER PRIMARY KEY CHECK(row_id>0), device_id TEXT NOT NULL, boot_epoch INTEGER NOT NULL,
 seq_no INTEGER NOT NULL, event_time_utc TEXT,
 rejected INTEGER GENERATED ALWAYS AS (event_time_utc IS NULL) STORED,
 UNIQUE(device_id,boot_epoch,seq_no),
 UNIQUE(row_id,device_id,boot_epoch,seq_no,event_time_utc),
 UNIQUE(row_id,device_id,boot_epoch,seq_no,rejected)
) STRICT;
CREATE TABLE IF NOT EXISTS target_telemetry (
 row_id INTEGER PRIMARY KEY, device_id TEXT NOT NULL,
 boot_epoch INTEGER NOT NULL, seq_no INTEGER NOT NULL, event_time_utc TEXT NOT NULL,
 lat REAL NOT NULL CHECK(lat BETWEEN -90 AND 90),
 lon REAL NOT NULL CHECK(lon BETWEEN -180 AND 180),
 speed_kmh REAL NOT NULL CHECK(speed_kmh BETWEEN 0 AND 250),
 FOREIGN KEY(row_id,device_id,boot_epoch,seq_no,event_time_utc)
   REFERENCES target_keys(row_id,device_id,boot_epoch,seq_no,event_time_utc)
) STRICT;
CREATE TABLE IF NOT EXISTS target_quarantine (
 row_id INTEGER PRIMARY KEY, device_id TEXT NOT NULL,
 boot_epoch INTEGER NOT NULL, seq_no INTEGER NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('INVALID_TIME','INVALID_COORD','INVALID_SPEED','OUT_OF_RANGE')),
 rejected INTEGER GENERATED ALWAYS AS (1) STORED,
 FOREIGN KEY(row_id,device_id,boot_epoch,seq_no,rejected)
   REFERENCES target_keys(row_id,device_id,boot_epoch,seq_no,rejected)
) STRICT;
CREATE TABLE IF NOT EXISTS migration_checkpoints (
 job TEXT PRIMARY KEY, last_row_id INTEGER NOT NULL CHECK(last_row_id>=0)
) STRICT;
INSERT OR IGNORE INTO migration_checkpoints VALUES ('legacy',0);
"""

NUMBER = compile(r"[+-]?[0-9]+(?:[.,][0-9]+)?")
STAMP = compile(r"[0-9]{2}\.[0-9]{2}\.[0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2}")


class SimulatedCrash(RuntimeError):
    pass


@lru_cache(maxsize=4096)
def _time(raw):
    if not STAMP.fullmatch(raw):
        return None
    try:
        local = datetime.fromisoformat(f"{raw[6:10]}-{raw[3:5]}-{raw[:2]}T{raw[11:]}")
        utc = local - timedelta(hours=3)
    except (ValueError, OverflowError):
        return None
    return utc.isoformat() + "Z"


def _normalize(stamp, lat, lon, speed):
    utc = _time(stamp)
    if utc is None:
        return "INVALID_TIME"
    if not "2020" <= utc < "2030":
        return "OUT_OF_RANGE"
    if not NUMBER.fullmatch(lat) or not NUMBER.fullmatch(lon):
        return "INVALID_COORD"
    y, x = float(lat.replace(",", ".")), float(lon.replace(",", "."))
    if not (-90 <= y <= 90 and -180 <= x <= 180):
        return "INVALID_COORD"
    if not NUMBER.fullmatch(speed):
        return "INVALID_SPEED"
    v = float(speed.replace(",", "."))
    if not isfinite(v) or not 0 <= v <= 250:
        return "INVALID_SPEED"
    return utc, y, x, v


def connect(path):
    db = sqlite3.connect(path, timeout=30)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    db.execute("PRAGMA cache_size=-65536")
    db.executescript(SCHEMA)
    return db


class Migrator:
    def __init__(self, db, batch_size=10_000):
        if batch_size < 1:
            raise ValueError("batch_size must be positive")
        self.db = db
        self.batch_size = batch_size

    def checkpoint(self):
        return self.db.execute(
            "SELECT last_row_id FROM migration_checkpoints WHERE job='legacy'"
        ).fetchone()[0]

    def resume(self, **options):
        return self.run(resume=True, **options)

    def run(self, *, resume=False, crash_after_batch=None, crash_in_batch=None):
        cursor = self.checkpoint() if resume else 0
        result = {"batches": 0, "scanned": 0, "inserted": 0, "quarantined": 0, "ignored": 0}
        while True:
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                rows = self.db.execute(
                    "SELECT * FROM legacy_gps_raw WHERE row_id>? ORDER BY row_id LIMIT ?",
                    (cursor, self.batch_size),
                ).fetchall()
                if not rows:
                    break
                result["batches"] += 1
                result["scanned"] += len(rows)
                for offset, row in enumerate(rows):
                    if result["batches"] == crash_in_batch and offset == len(rows) // 2:
                        raise SimulatedCrash("inside transaction")
                    fields = _normalize(*row[4:])
                    invalid = isinstance(fields, str)
                    key = row[:4]
                    claimed = self.db.execute(
                        "INSERT INTO target_keys VALUES (?,?,?,?,?) "
                        "ON CONFLICT(device_id,boot_epoch,seq_no) DO NOTHING",
                        (*key, None if invalid else fields[0]),
                    ).rowcount
                    if not claimed:
                        result["ignored"] += 1
                    elif invalid:
                        self.db.execute(
                            "INSERT INTO target_quarantine VALUES (?,?,?,?,?)", (*key, fields)
                        )
                        result["quarantined"] += 1
                    else:
                        self.db.execute(
                            "INSERT INTO target_telemetry VALUES (?,?,?,?,?,?,?,?)", (*key, *fields)
                        )
                        result["inserted"] += 1
                cursor = rows[-1][0]
                self.db.execute(
                    "UPDATE migration_checkpoints SET last_row_id=max(last_row_id,?) WHERE job='legacy'",
                    (cursor,),
                )
            if result["batches"] == crash_after_batch:
                raise SimulatedCrash("after commit")
        return result

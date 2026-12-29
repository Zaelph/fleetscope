# Python | test_migration.py | crash recovery and adversarial reconciliation
import math
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from services.fleetscope_core.geo import R
from services.fleetscope_core.migrator import Migrator, SimulatedCrash, connect
from services.fleetscope_core.reconcile import reconcile


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "lab.sqlite"
        self.open_db()
        self.addCleanup(lambda: self.db.close())

    def open_db(self):
        self.db = connect(self.path)
        self.job = Migrator(self.db, batch_size=4)

    def seed(self, rows=None):
        if rows is None:
            rows = [
                (i, "A", 1, i, f"01.01.2026 02:00:{i:02}", "55,25", "51,5", "40,5") for i in range(1, 13)
            ]
        with self.db:
            self.db.executemany("INSERT INTO legacy_gps_raw VALUES (?,?,?,?,?,?,?,?)", rows)

    def levels(self):
        return reconcile(self.db, batch_size=4)["levels"]

    def test_crash_inside_batch_reopen_and_resume(self):
        self.seed()
        with self.assertRaises(SimulatedCrash):
            self.job.run(crash_in_batch=2)
        self.db.close()
        self.open_db()
        self.assertEqual(self.job.checkpoint(), 4)
        self.assertEqual(self.db.execute("SELECT count(*) FROM target_keys").fetchone(), (4,))
        self.assertEqual(self.db.execute("SELECT count(*) FROM target_telemetry").fetchone(), (4,))
        self.assertEqual(self.job.resume()["inserted"], 8)
        self.assertEqual(reconcile(self.db)["status"], "PASS")

    def test_durable_commit_and_replay_without_checkpoint_regression(self):
        self.seed()
        with self.assertRaises(SimulatedCrash):
            self.job.run(crash_after_batch=2)
        self.assertEqual(self.job.checkpoint(), 8)
        self.assertEqual(self.job.resume()["inserted"], 4)
        with self.assertRaises(SimulatedCrash):
            self.job.run(crash_after_batch=1)
        self.assertEqual(self.job.checkpoint(), 12)
        replay = self.job.run()
        self.assertEqual((replay["inserted"], replay["ignored"], replay["quarantined"]), (0, 12, 0))
        self.assertEqual(self.job.resume()["scanned"], 0)
        self.assertEqual(reconcile(self.db)["status"], "PASS")

    def test_normalization_duplicates_quarantine_and_sparse_keys(self):
        self.seed(
            [
                (1, "A", 1, 1, "01.01.2026 01:02:03", "55,123456", "-1,5", "0,25"),
                (2, "A", 1, 2, "29.02.2025 00:00:00", "55", "51", "40"),
                (3, "A", 1, 3, "01.01.2020 02:59:59", "55", "51", "40"),
                (4, "A", 1, 4, "01.01.2020 03:00:00", "999", "999", "20"),
                (5, "A", 1, 4, "01.01.2020 03:00:00", "55", "51", "40"),
                (6, "A", 1, 1, "01.01.2026 01:02:04", "999", "999", "40"),
                (7, "A", 1, 5, "01.01.2030 03:00:00", "55", "51", "0"),
                (8, "A", 1, 6, "01.01.2020 03:00:00", "55", "51", "NaN"),
                (51, "A", 2, 1, "01.01.2020 03:00:00", "55", "51", "250"),
            ]
        )
        self.job.run()
        self.assertEqual(self.job.checkpoint(), 51)
        self.assertEqual(self.job.run()["ignored"], 9)
        self.assertEqual(
            self.db.execute(
                "SELECT event_time_utc,lat,lon,speed_kmh FROM target_telemetry WHERE row_id=1"
            ).fetchone(),
            ("2025-12-31T22:02:03Z", 55.123456, -1.5, 0.25),
        )
        self.assertEqual(
            dict(self.db.execute("SELECT row_id,reason FROM target_quarantine")),
            {
                2: "INVALID_TIME",
                3: "OUT_OF_RANGE",
                4: "INVALID_COORD",
                7: "OUT_OF_RANGE",
                8: "INVALID_SPEED",
            },
        )
        audit = reconcile(self.db)
        self.assertEqual(audit["status"], "PASS")
        self.assertEqual(audit["levels"]["1_counts"]["deduped"], 2)

    def test_missing_single_row(self):
        self.seed()
        self.job.run()
        self.db.execute("DELETE FROM target_telemetry WHERE row_id=7")
        levels = self.levels()
        self.assertFalse(levels["1_counts"]["ok"])
        self.assertFalse(levels["2_keys"]["ok"])
        self.assertEqual(levels["2_keys"]["missing_in_target"], [7])
        self.assertEqual(levels["2_keys"]["registry_mismatches"], [7])

    def test_key_diff_both_directions_with_equal_counts(self):
        self.seed()
        self.job.run()
        self.db.execute("DELETE FROM legacy_gps_raw WHERE row_id=5")
        self.db.execute(
            "INSERT INTO legacy_gps_raw VALUES (20,'X',1,1,'01.01.2026 12:00:00','0','0','0')"
        )
        levels = self.levels()
        self.assertTrue(levels["1_counts"]["ok"])
        self.assertEqual(levels["2_keys"]["extra_in_target"], [5])
        self.assertEqual(levels["2_keys"]["missing_in_target"], [20])

    def test_corruption_isolated_in_one_batch(self):
        self.seed()
        self.job.run()
        self.db.execute("UPDATE target_telemetry SET lat=lat+? WHERE row_id=6", (math.degrees(12 / R),))
        levels = self.levels()
        self.assertTrue(levels["1_counts"]["ok"] and levels["2_keys"]["ok"])
        self.assertFalse(levels["3_sha256"]["ok"])
        self.assertEqual(levels["3_sha256"]["changed_row_ids"], [6])
        self.assertEqual(levels["3_sha256"]["mismatched_batches"], [1])
        self.assertFalse(levels["4_business"]["ok"])
        self.assertFalse(levels["5_geometry"]["ok"])
        self.assertEqual(levels["5_geometry"]["row_id"], 6)
        self.assertAlmostEqual(levels["5_geometry"]["delta_m"], 12)

    def test_small_shift_passes_geometry_but_not_hash(self):
        self.seed()
        self.job.run()
        self.db.execute("UPDATE target_telemetry SET lat=lat+? WHERE row_id=6", (math.degrees(0.3 / R),))
        levels = self.levels()
        self.assertTrue(levels["5_geometry"]["ok"])
        self.assertFalse(levels["3_sha256"]["ok"])

    def test_independent_verifier_detects_faulty_etl(self):
        self.seed()
        with patch(
            "services.fleetscope_core.migrator._normalize",
            return_value=("2026-01-01T00:00:00Z", 55.25, 51.5, 40.5),
        ):
            self.job.run()
            levels = self.levels()
        self.assertTrue(levels["2_keys"]["ok"] and levels["4_business"]["ok"])
        self.assertFalse(levels["3_sha256"]["ok"])
        self.assertEqual(len(levels["3_sha256"]["changed_row_ids"]), 12)

    def test_same_digest_as_postgresql_smoke_fixture(self):
        self.seed(
            [
                (1, "A", 1, 1, "02.05.2026 02:59:59", "55,7", "52,2", "10,5"),
                (3, "A", 1, 2, "02.05.2026 03:00:10", "55,7001", "52,2", "10"),
                (8, "A", 2, 1, "02.05.2026 03:00:21", "55,7002", "52,2", "10"),
            ]
        )
        self.job.run()
        digest = reconcile(self.db)["levels"]["3_sha256"]["digests"][0]
        self.assertEqual(
            digest["source"], "fbf0e2ac33938a8816b722852949857124c562952b955e6b4d829954d5cd9e08"
        )
        self.assertEqual(digest["source"], digest["target"])

    def test_empty_snapshot(self):
        self.assertEqual(self.job.run()["batches"], 0)
        self.assertEqual(reconcile(self.db)["status"], "PASS")

    def test_registry_prevents_cross_table_and_cross_day_duplicates(self):
        self.seed()
        self.job.run()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("INSERT INTO target_quarantine VALUES (1,'A',1,1,'INVALID_TIME')")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute(
                "UPDATE target_telemetry SET event_time_utc='2026-05-01T00:00:00Z' WHERE row_id=1"
            )
        self.assertEqual(reconcile(self.db)["status"], "PASS")

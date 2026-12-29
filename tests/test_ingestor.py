# Python | test_ingestor.py | stream invariants
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from services.fleetscope_core.geo import haversine_m
from services.fleetscope_core.ingestor import Ingestor, TelemetryPacket

T = datetime(2026, 1, 1, tzinfo=UTC)


def packet(seconds, **fields):
    stamp = T + timedelta(seconds=seconds)
    return replace(TelemetryPacket("A", 1, seconds, stamp, stamp, 55, 51, 0, 0, True, 1), **fields)


class StreamTests(unittest.TestCase):
    def test_concurrent_duplicate_100x(self):
        engine = Ingestor()
        with ThreadPoolExecutor(max_workers=8) as pool:
            result = list(pool.map(engine.ingest, [packet(0)] * 100))
        self.assertEqual(result.count("ACCEPTED"), 1)
        self.assertEqual(result.count("DUPLICATE"), 99)
        self.assertEqual(len(engine.history["A"]), 1)
        self.assertEqual(engine.ingest(packet(0, boot_epoch=2)), "ACCEPTED")
        self.assertEqual(engine.ingest(packet(0, device_id="B")), "ACCEPTED")

    def test_late_data_splices_track_and_preserves_current(self):
        e = Ingestor()
        a, b, c = packet(0), packet(10, lat=55.0005, speed_kmh=10), packet(20)
        for p in (c, a, b):
            self.assertEqual(e.ingest(p), "ACCEPTED")
        self.assertIs(e.current_state["A"], c)
        self.assertEqual(e.history["A"], [a, b, c])
        self.assertAlmostEqual(e.aggregates["A"].distance_m, 2 * haversine_m(55, 51, b.lat, b.lon))
        self.assertAlmostEqual(e.aggregates["A"].mean_speed_kmh, 10 / 3)

    def test_anomalies_do_not_poison_state_or_repeat(self):
        for bad, reason in [
            (packet(1, lat=56), "TELEPORT_SPEED"),
            (packet(1, speed_kmh=30), "IMPOSSIBLE_ACCEL"),
            (packet(10, speed_kmh=46), "SPEED_MISMATCH"),
            (packet(1, lon=999), "INVALID_COORD"),
            (packet(1, lat=float("nan")), "INVALID_COORD"),
            (packet(181), "GPS_GAP"),
            (packet(1, seq_no=2, event_time_utc=T, lat=55.1), "TELEPORT_SPEED"),
        ]:
            with self.subTest(reason=reason):
                e = Ingestor()
                first = packet(0)
                e.ingest(first)
                self.assertEqual(e.ingest(bad), "QUARANTINED")
                self.assertIn(reason, e.telemetry_quarantine[bad.key][1])
                self.assertEqual(e.ingest(bad), "DUPLICATE")
                self.assertIs(e.current_state["A"], first)
                self.assertEqual(e.aggregates["A"].count, 1)

    def test_gap_recovers_and_thresholds_are_strict(self):
        e = Ingestor()
        for p in [packet(0), packet(1, speed_kmh=28.8), packet(181, speed_kmh=45)]:
            self.assertEqual(e.ingest(p), "ACCEPTED")
        self.assertEqual(e.ingest(packet(362, lat=55.01)), "QUARANTINED")
        self.assertEqual(e.ingest(packet(372, lat=55.01)), "ACCEPTED")
        self.assertEqual(e.aggregates["A"].distance_m, 0)

    def test_deviation_uses_segment(self):
        e = Ingestor({"A": [(55, 50.9), (55, 51.1)]})
        bad = packet(0, lat=55.005)
        self.assertEqual(e.ingest(bad), "QUARANTINED")
        self.assertEqual(e.telemetry_quarantine[bad.key][1], ("ROUTE_DEVIATION",))
        self.assertEqual(e.ingest(packet(1, lat=55.004)), "ACCEPTED")

    def test_packet_types_and_timezones(self):
        for changes in (
            {"event_time_utc": T.replace(tzinfo=None)},
            {"heading": 360},
            {"seq_no": True},
            {"speed_kmh": float("inf")},
            {"ignition": "true"},
        ):
            with self.assertRaises(ValueError):
                packet(1, **changes)

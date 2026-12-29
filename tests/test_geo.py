# Python | test_geo.py | geometric contracts and zone transitions
import itertools
import json
import unittest
from pathlib import Path

from services.fleetscope_core.geo import (
    bearing_deg,
    haversine_m,
)
from services.fleetscope_core.geo import point_in_polygon_with_boundary as covers
from services.fleetscope_core.geo import point_to_polyline_distance_m as project
from services.fleetscope_core.geofence_fsm import GeofenceFSM, State
from services.fleetscope_core.tatarstan_network import GEOFENCES, GRAPH, NODES, route

RING = [(55, 51), (55, 52), (56, 52), (56, 51)]


class GeometryTests(unittest.TestCase):
    def test_reference_distances_and_bearings(self):
        self.assertAlmostEqual(haversine_m(0, 0, 0, 1), 111195.08, places=2)
        self.assertEqual(haversine_m(55, 52, 55, 52), 0)
        for point, angle in [((0, 1), 90), ((1, 0), 0), ((-1, 0), 180), ((0, -1), 270)]:
            self.assertAlmostEqual(bearing_deg(0, 0, *point), angle)

    def test_exact_edges_vertices_and_winding(self):
        for ring in (RING, RING[::-1], RING + RING[:1]):
            for point in [*RING, (55.5, 51), (55, 51.5), (55.5, 52), (56, 51.5), (55.5, 51.5)]:
                self.assertTrue(covers(*point, ring, eps_m=0))
        self.assertTrue(covers(54.999995, 51.5, RING))
        self.assertFalse(covers(54.99998, 51.5, RING))

    def test_concavity_and_dateline(self):
        ring = [(0, 0), (0, 2), (2, 2), (1, 1), (2, 0)]
        self.assertFalse(covers(1.5, 1, ring))
        self.assertTrue(covers(1.5, 1.5, ring, 0))
        self.assertTrue(covers(0, 180, [(-1, 179), (-1, -179), (1, -179), (1, 179)]))
        with self.assertRaises(ValueError):
            covers(55, 51, RING[:2])

    def test_projection_fraction_and_degenerate_segments(self):
        line = [(0, 0), (0, 1), (0, 1), (0, 4)]
        distance, fraction = project(0.001, 2, line)
        self.assertAlmostEqual(distance, 110.574, places=3)
        self.assertAlmostEqual(fraction, 0.5)
        self.assertEqual(project(0, -1, line).fraction, 0)
        self.assertEqual(project(0, 5, line).fraction, 1)
        self.assertEqual(project(0, 0, line[:1] * 2), (0, 0))
        with self.assertRaises(ValueError):
            project(0, 0, [])

    def test_geojson_artifacts_and_connectivity(self):
        root = Path(__file__).resolve().parents[1] / "database"
        zones = json.loads((root / "geofences.geojson").read_text(encoding="utf-8"))
        self.assertEqual(zones, GEOFENCES)
        self.assertEqual(len(zones["features"]), 12)
        for feature in zones["features"]:
            (ring,) = feature["geometry"]["coordinates"]
            self.assertEqual(ring[0], ring[-1])
            self.assertTrue(all(48 < lon < 54 and 54 < lat < 57 for lon, lat in ring))
            self.assertGreater(sum(a * d - b * c for (a, b), (c, d) in itertools.pairwise(ring)), 0)
        roads = json.loads((root / "roads.geojson").read_text(encoding="utf-8"))
        self.assertEqual(len(roads["features"]) * 2, sum(map(len, GRAPH.values())))
        visited, queue = set(), ["Казань"]
        while queue:
            node = queue.pop()
            if node not in visited:
                visited.add(node)
                queue.extend(GRAPH[node])
        self.assertEqual(visited, set(NODES))
        self.assertEqual(route("Казань", "Сорочьи Горы", "Чистополь")[-1], NODES["Чистополь"])

    def test_hysteresis_requires_consecutive_confirmation(self):
        fsm = GeofenceFSM(RING, hysteresis_m=5)
        for lat in [55.00002, 54.99998] * 20:
            self.assertIsNone(fsm.update(lat, 51.5))
        self.assertEqual(fsm.state, State.OUTSIDE)
        self.assertIsNone(fsm.update(55.001, 51.5))
        self.assertEqual(fsm.state, State.ENTER_PENDING)
        self.assertIsNone(fsm.update(55, 51.5))
        self.assertEqual(fsm.state, State.OUTSIDE)
        self.assertIsNone(fsm.update(55.001, 51.5))
        self.assertEqual(fsm.update(55.001, 51.5), "ENTER")
        for lat in [54.99998, 55.00002] * 20:
            self.assertIsNone(fsm.update(lat, 51.5))
            self.assertTrue(fsm.inside)
        self.assertIsNone(fsm.update(54.99, 51.5))
        self.assertEqual(fsm.state, State.EXIT_PENDING)
        self.assertTrue(fsm.inside)
        self.assertIsNone(fsm.update(55, 51.5))
        self.assertEqual(fsm.state, State.INSIDE)
        self.assertIsNone(fsm.update(54.99, 51.5))
        self.assertEqual(fsm.update(54.99, 51.5), "EXIT")
        self.assertEqual(fsm.state, State.OUTSIDE)

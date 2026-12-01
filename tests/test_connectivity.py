"""Проверки на свързаността по Р-1: пешеходният филтър, графът и маршрутите върху
малки изкуствени данни и една проверка върху истинската карта и разписание.

Изпълнение: python3 -m unittest discover -s tests
Проверката върху истинските данни чете извадката на пешеходната мрежа в хранилището
(sources/osm/walk-network.json.gz, около 2 секунди), затова върви и в GitHub Actions.
Сравнението на извадката с файла PBF на Geofabrik върви само там, където файлът е свален.
"""
import json, math, os, sys, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import connectivity as C  # noqa: E402

CFG = {"maxWalkM": 250, "walkSpeed": 1.3, "baseSeconds": 120, "posterGroups": []}


def ll(x, y):
    """Обратно на C.xy: метри -> (lat, lon)."""
    return (y / C.KY + C.LAT0, x / C.KX + 23.32)


class Filter(unittest.TestCase):
    def test_walkable(self):
        yes = [{"highway": "footway"}, {"highway": "residential"}, {"highway": "steps"},
               {"highway": "trunk", "sidewalk": "both"}, {"highway": "trunk", "foot": "yes"},
               {"highway": "service", "access": "private", "foot": "yes"}]
        no = [{"highway": "motorway"}, {"highway": "trunk"}, {"highway": "construction"},
              {"highway": "footway", "foot": "no"}, {"highway": "service", "access": "private"},
              {"highway": "primary", "foot": "use_sidepath"}, {"building": "yes"}]
        for t in yes:
            self.assertTrue(C.walkable(t), t)
        for t in no:
            self.assertFalse(C.walkable(t), t)

    def test_snappable(self):
        yes = [{"highway": "footway"}, {"highway": "footway", "bridge": "yes", "layer": "1"},
               {"highway": "footway", "tunnel": "no"}, {"highway": "footway", "level": "0"}]
        no = [{"highway": "steps"}, {"highway": "corridor"}, {"highway": "elevator"},
              {"highway": "footway", "tunnel": "yes"}, {"highway": "footway", "indoor": "yes"},
              {"highway": "footway", "layer": "-1"}, {"highway": "footway", "level": "-1;0"}]
        for t in yes:
            self.assertTrue(C.snappable(t), t)
        for t in no:
            self.assertFalse(C.snappable(t), t)


class GraphRouting(unittest.TestCase):
    def grid(self):
        # квадрат 100 x 100 м с диагонал и откъснато парче далеч встрани
        coords = {1: (0, 0), 2: (100, 0), 3: (100, 100), 4: (0, 100), 9: (500, 0), 10: (510, 0)}
        return C.Graph(coords, [[1, 2, 3, 4, 1], [1, 3], [9, 10]])

    def test_dijkstra(self):
        g = self.grid()
        d = g.dijkstra(1, 1000)
        self.assertAlmostEqual(d[2], 100)
        self.assertAlmostEqual(d[3], math.hypot(100, 100))
        self.assertNotIn(9, d)
        self.assertEqual(set(g.dijkstra(1, 99)), {1})

    def test_largest_component_only(self):
        g = self.grid()
        self.assertEqual(g.main, {1, 2, 3, 4})
        # точка точно върху откъснатото парче се закача за главната мрежа
        d, k, _ = g.nearest_edge((505, 0))
        self.assertIn(g.edges[k][0], g.main)

    def test_attach_splits_edge(self):
        g = self.grid()
        att = g.attach({"a": (30, -5), "b": (70, 4)})
        (va, oa), (vb, ob) = att["a"], att["b"]
        self.assertAlmostEqual(oa, 5)
        self.assertAlmostEqual(ob, 4)
        d = g.dijkstra(va, 1000)
        self.assertAlmostEqual(d[vb], 40)
        self.assertAlmostEqual(d[1], 30)
        self.assertAlmostEqual(d[2], 70)
        # старият участък 1-2 вече не съществува пряко
        self.assertNotIn(2, [v for v, _ in g.adj[1]])

    def test_no_snap_edges_are_walked_but_not_snapped(self):
        # подлез 1-2 (не се закача) под улица 3-4; пешеходецът стига от 3 до 2 само през 1
        coords = {1: (0, 0), 2: (100, 0), 3: (0, 10), 4: (100, 10)}
        g = C.Graph(coords, [([1, 2], False), ([3, 4], True), ([3, 1], True)])
        att = g.attach({"p": (50, 1)})
        v, off = att["p"]
        self.assertAlmostEqual(off, 9)   # за улицата, не за подлеза под нея
        self.assertAlmostEqual(g.dijkstra(3, 1000)[2], 110)


class Rules(unittest.TestCase):
    def test_number_exits_clockwise_from_north(self):
        st = {"id": "S", "lat": C.LAT0, "lon": 23.32, "entrances": [
            {"id": "w", "lat": ll(-50, 0)[0], "lon": ll(-50, 0)[1]},
            {"id": "n", "lat": ll(0, 50)[0], "lon": ll(0, 50)[1]},
            {"id": "s", "lat": ll(0, -50)[0], "lon": ll(0, -50)[1]},
            {"id": "e", "lat": ll(50, 0)[0], "lon": ll(50, 0)[1]}]}
        self.assertEqual(C.number_exits([st], []), {"n": 1, "e": 2, "s": 3, "w": 4})

    def test_number_exits_group_continues(self):
        a = {"id": "A", "lat": C.LAT0, "lon": 23.32, "entrances": [
            {"id": "a1", "lat": ll(0, 50)[0], "lon": ll(0, 50)[1]},
            {"id": "a2", "lat": ll(0, -50)[0], "lon": ll(0, -50)[1]}]}
        b = {"id": "B", "lat": ll(300, 0)[0], "lon": ll(300, 0)[1], "entrances": [
            {"id": "b1", "lat": ll(300, 50)[0], "lon": ll(300, 50)[1]}]}
        self.assertEqual(C.number_exits([a, b], [["B", "A"]]), {"b1": 1, "a1": 2, "a2": 3})
        self.assertEqual(C.number_exits([a, b], []), {"a1": 1, "a2": 2, "b1": 1})

    def test_letters_descending_code_shared_pole(self):
        self.assertEqual(C.letters(["2477", "2662", "2661", "2662"]), {"2662": "A", "2661": "B", "2477": "C"})
        many = C.letters([str(1000 + i) for i in range(28)])
        self.assertEqual((many["1027"], many["1002"], many["1001"], many["1000"]), ("A", "Z", "AA", "AB"))


class ComputeSynthetic(unittest.TestCase):
    def test_threshold_offsets_and_barrier(self):
        # улица по оста x от -400 до 400 м; изход на 2 м северно от нея в x = 0;
        # спирки на 100 м и 300 м по улицата, и една на 30 м по права, но на отделна
        # улица отвъд ограда, до която се стига само с обиколка от 500 м
        pts = {1: (-400, 0), 2: (0, 0), 3: (400, 0), 4: (-400, 30), 5: (400, 30), 6: (-400, 200), 7: (400, 200)}
        nodes = {k: ll(*v) for k, v in pts.items()}
        ways = [(1, [1, 2, 3], {"highway": "residential"}), (2, [4, 5], {"highway": "footway"}),
                (3, [3, 7, 6, 1], {"highway": "residential"}), (4, [5, 7], {"highway": "footway"})]
        ex = ll(0, 2)
        core = {"stations": [{"id": "S", "lat": ex[0], "lon": ex[1], "platforms": [],
                              "entrances": [{"id": "S_E1", "lat": ex[0], "lon": ex[1], "name": "изход"}]}],
                "stops": []}
        for sid, code, (x, y) in [("A1", "0100", (100, -3)), ("A2", "0300", (300, -3)),
                                  ("TM2", "0100", (100, -3)), ("A3", "0030", (0, 31))]:
            la, lo = ll(x, y)
            core["stops"].append({"id": sid, "code": code, "station": "", "routes": [0],
                                  "lat": la, "lon": lo, "name": sid})
        core["stops"].append({"id": "A4", "code": "0050", "station": "", "routes": [],
                              "lat": ll(50, -3)[0], "lon": ll(50, -3)[1], "name": "без линии"})
        st, stops, unattached = C.compute(core, CFG, nodes, ways)
        self.assertEqual(unattached, [])
        got = {s["stop"]: s for s in st["S"]["stops"]}
        self.assertEqual(set(got), {"A1", "TM2"})
        self.assertEqual(got["A1"]["walkM"], 105)   # 2 + 100 + 3
        self.assertEqual(got["A1"]["walkS"], round(105 / 1.3 + 120))
        self.assertEqual(got["A1"]["letter"], got["TM2"]["letter"])
        self.assertEqual(got["A1"]["exits"], [1])
        self.assertEqual(stops, {"A1": ["S"], "TM2": ["S"]})
        self.assertEqual(st["S"]["exits"], [{"id": "S_E1", "num": 1, "name": "изход"}])


CFG_PATH = os.path.join(ROOT, "pipeline", "connectivity.json")


class Clip(unittest.TestCase):
    def test_way_crossing_the_box_is_split_like_the_pbf_reader(self):
        nodes = {1: (0.0, 0.0), 2: (1.0, 1.0), 3: (5.0, 5.0), 4: (1.5, 1.5), 5: (2.0, 2.0), 6: (9.0, 9.0)}
        ways = [(7, [1, 2, 3, 4, 5], {"highway": "footway"}), (8, [3, 6], {"highway": "footway"}),
                (9, [2, 3, 6, 1], {"highway": "path"})]
        got_nodes, got_ways = C.clip(nodes, ways, (-0.5, -0.5, 2.5, 2.5))
        # 7 се разделя на [1, 2] и [4, 5]; 8 е навън; 9 има само по една точка вътре в два отрязъка
        self.assertEqual([(w, list(r)) for w, r, _ in got_ways], [(7, [1, 2]), (7, [4, 5])])
        self.assertEqual(list(got_nodes), [1, 2, 4, 5])

    def test_extract_must_cover_the_exits(self):
        import gzip, tempfile
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "net.json.gz")
            with gzip.open(path, "wt", encoding="utf-8") as f:
                json.dump({"format": 1, "bbox": [42.6, 23.2, 42.7, 23.4], "source": {},
                           "nodes": [], "ways": []}, f)
            with self.assertRaises(ValueError):
                C.load_network(path, [(42.65, 23.399)], 250 + 100)   # кутията излиза на изток
            nodes, ways, _, _ = C.load_network(path, [(42.65, 23.3)], 250 + 100)
            self.assertEqual((nodes, ways), ({}, []))


@unittest.skipUnless(os.path.exists(os.path.join(ROOT, "site", "data", "core.json")), "няма site/data/core.json")
class RealData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(CFG_PATH, encoding="utf-8") as f:
            cls.cfg = json.load(f)
        with open(os.path.join(ROOT, "site", "data", "core.json"), encoding="utf-8") as f:
            cls.core = json.load(f)
        cls.exits_ll = [(e["lat"], e["lon"]) for s in cls.core["stations"] for e in s["entrances"]]
        nodes, ways, _, cls.head = C.load_network(os.path.join(ROOT, cls.cfg["networkFile"]), cls.exits_ll,
                                                  cls.cfg["maxWalkM"] + 100)
        cls.nodes, cls.ways = nodes, ways
        cls.stations, cls.stops, cls.unattached = C.compute(cls.core, cls.cfg, nodes, ways)

    def test_extract_is_the_configured_map(self):
        self.assertEqual(self.head["source"]["file"], self.cfg["osmFile"])

    def test_extract_equals_the_pbf(self):
        pbf = os.path.join(ROOT, self.cfg["osmFile"])
        if not os.path.exists(pbf):
            self.skipTest("няма файл PBF в " + self.cfg["osmFile"])
        nodes, ways, _ = C.load_osm(pbf, self.exits_ll, self.cfg["maxWalkM"] + 100)
        strip = lambda ws: [(w, list(r), {k: t[k] for k in C.NETWORK_TAGS if k in t}) for w, r, t in ws]
        self.assertEqual(self.nodes, nodes)
        self.assertEqual(strip(self.ways), strip(ways))

    def test_han_kubrat_poster_stops(self):
        code = {s["id"]: s["code"] for s in self.core["stops"]}
        got = {code[s["stop"]]: s for s in self.stations["M204St"]["stops"]}
        for c in ("2662", "2661", "2477"):
            self.assertIn(c, got)
            self.assertLess(got[c]["walkM"], 100, c)
        self.assertEqual(self.unattached, [])

    def test_rules_hold_everywhere(self):
        for sid, v in self.stations.items():
            nums = {e["num"] for e in v["exits"]}
            self.assertEqual(nums, set(range(1, len(v["exits"]) + 1)), sid)
            for s in v["stops"]:
                self.assertLessEqual(s["walkM"], 250)
                # walkS се закръгля от незакръглените метри, затова разликата е под 1 с
                self.assertLessEqual(abs(s["walkS"] - (s["walkM"] / 1.3 + 120)), 1, (sid, s))
                self.assertTrue(set(s["exits"]) <= nums)
        self.assertEqual(self.stations["SUSt"]["stops"], self.stations["OMSt"]["stops"])
        self.assertEqual(len(self.stations["SUSt"]["exits"]), 14)

    def test_published_file_is_current(self):
        with open(os.path.join(ROOT, "site", "data", "connect.json"), encoding="utf-8") as f:
            pub = json.load(f)
        self.assertEqual(pub["stations"], self.stations)
        self.assertEqual(pub["stops"], self.stops)
        self.assertEqual(pub["params"]["maxWalkM"], self.cfg["maxWalkM"])


if __name__ == "__main__":
    unittest.main()

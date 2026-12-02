"""Проверки на свързаността по Р-1: пешеходният филтър, графът и маршрутите върху
малки изкуствени данни и една проверка върху истинската карта и разписание.

Изпълнение: python3 -m unittest discover -s tests
Проверката върху истинските данни чете извадката на пешеходната мрежа в хранилището
(sources/osm/walk-network.json.gz, около 2 секунди), затова върви и в GitHub Actions.
Сравнението на извадката с файла PBF на Geofabrik върви само там, където файлът е свален.
"""
import copy, json, math, os, sys, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import connectivity as C  # noqa: E402
import council  # noqa: E402
import wikipedia  # noqa: E402

CFG = {"maxWalkM": 250, "searchM": 1000, "walkSpeed": 1.3, "baseSeconds": 120,
       "exitSpreadM": 350, "exitGainM": 30, "maxExits": 3}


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


class ComputeSynthetic(unittest.TestCase):
    def test_plan_offsets_barrier_and_overrides(self):
        # улица по оста x от -400 до 400 м; изход на 2 м северно от нея в x = 0;
        # спирки на 100 м и 300 м по улицата, и една на 30 м по права, но на отделна
        # улица отвъд ограда, до която се стига само с обиколка от над 1000 м
        pts = {1: (-400, 0), 2: (0, 0), 3: (400, 0), 4: (-400, 30), 5: (400, 30), 6: (-400, 200), 7: (400, 200)}
        nodes = {k: ll(*v) for k, v in pts.items()}
        ways = [(1, [1, 2, 3], {"highway": "residential"}), (2, [4, 5], {"highway": "footway"}),
                (3, [3, 7, 6, 1], {"highway": "residential"}), (4, [5, 7], {"highway": "footway"})]
        ex = ll(0, 2)
        core = {"stations": [{"id": "S", "lat": ex[0], "lon": ex[1], "platforms": [],
                              "entrances": [{"id": "S_E1", "lat": ex[0], "lon": ex[1], "name": "изход"}]},
                             {"id": "T", "lat": ll(0, -300)[0], "lon": ll(0, -300)[1], "platforms": [],
                              "entrances": []}],
                "stops": []}
        for sid, code, (x, y) in [("A1", "0100", (100, -3)), ("A2", "0300", (300, -3)),
                                  ("TM2", "0100", (100, -3)), ("A3", "0030", (0, 31)), ("A5", "0500", (-100, -3))]:
            la, lo = ll(x, y)
            core["stops"].append({"id": sid, "code": code, "station": "", "routes": [0],
                                  "lat": la, "lon": lo, "name": sid})
        # спирката 0500 е близо, но не е в списъка, затова не е на плаката
        plan = {"g": {"stations": ["S"], "stops": [
            {"code": "0300", "stops": ["A2"], "letter": "A"},
            {"code": "0100", "stops": ["A1", "TM2"], "letter": "B"},
            {"code": "0030", "stops": ["A3"], "letter": "C", "exits": [1]}]}}
        st, stops, unattached = C.compute(core, CFG, nodes, ways, plan)
        self.assertEqual(unattached, [])
        got = {s["stop"]: s for s in st["S"]["stops"]}
        self.assertEqual(set(got), {"A1", "TM2", "A2", "A3"})
        self.assertEqual(got["A1"]["walkM"], 105)   # 2 + 100 + 3
        self.assertEqual(got["A1"]["walkS"], round(105 / 1.3 + 120))
        self.assertEqual((got["A1"]["letter"], got["TM2"]["letter"], got["A2"]["letter"]), ("B", "B", "A"))
        self.assertEqual(got["A2"]["walkM"], 305)   # над 250 м, но е в списъка
        self.assertEqual(got["A1"]["exits"], [1])
        self.assertNotIn("straight", got["A1"])
        # отвъд оградата: мрежата не стига до 1000 м, затова разстоянието е по права
        self.assertTrue(got["A3"]["straight"])
        self.assertEqual(got["A3"]["walkM"], 29)
        self.assertEqual(got["A3"]["exits"], [1])   # поправка, равна на изчисления изход
        self.assertNotIn("auto", got["A3"])
        self.assertEqual(stops, {"A1": ["S"], "A2": ["S"], "A3": ["S"], "TM2": ["S"]})
        # без номерация от Уикипедия номерът е по часовниковата стрелка и е условен
        self.assertEqual(st["S"]["exits"], [{"id": "S_E1", "num": 1, "name": "изход", "conditional": True}])
        plan4 = copy.deepcopy(plan)
        del plan4["g"]["stops"][2]["exits"]   # изход 1 вече го няма
        st2, _, _ = C.compute(core, CFG, nodes, ways, plan4, {"S_E1": {"num": 4, "conditional": False}})
        self.assertEqual(st2["S"]["exits"], [{"id": "S_E1", "num": 4, "name": "изход"}])
        self.assertEqual({s["stop"]: s["exits"] for s in st2["S"]["stops"]}["A1"], [4])
        self.assertEqual(st["T"], {"exits": [], "stops": []})   # станция без спирки: само схемата

        # поправката замества изчисления изход, който остава в "auto" за редактора
        core2 = copy.deepcopy(core)
        core2["stations"][0]["entrances"].append({"id": "S_E2", "lat": ex[0], "lon": ex[1], "name": "втори"})
        nums2 = {"S_E1": {"num": 1, "conditional": False}, "S_E2": {"num": 2, "conditional": False}}
        plan2 = copy.deepcopy(plan)
        plan2["g"]["stops"][1]["exits"] = [2]
        st3, _, _ = C.compute(core2, CFG, nodes, ways, plan2, nums2)
        a1 = {s["stop"]: s for s in st3["S"]["stops"]}["A1"]
        self.assertEqual((a1["exits"], a1["auto"]), ([2], [1]))
        # изход, който станцията няма, спира изграждането
        plan2["g"]["stops"][1]["exits"] = [9]
        with self.assertRaises(ValueError):
            C.compute(core2, CFG, nodes, ways, plan2, nums2)


class MoreExits(unittest.TestCase):
    """Правило Р-3: при голяма станция спирката получава и изходите, които пестят път."""

    POS = {1: [(0, 0)], 2: [(400, 0)], 3: [(420, 0)]}

    def test_small_station_gets_only_the_nearest(self):
        self.assertEqual(C.more_exits({1: 100, 2: 150}, self.POS, 200, CFG), [1])

    def test_large_station(self):
        # спирката е по средата между 1 и 2: и двата изхода пестят път пред другия
        self.assertEqual(C.more_exits({1: 210, 2: 200}, self.POS, 420, CFG), [2, 1])
        # изход 3 е на 20 м от 2: излизането от 3 не пести 30 м пред 2
        self.assertEqual(C.more_exits({1: 210, 2: 200, 3: 205}, self.POS, 420, CFG), [2, 1])
        # спирката е до изход 1: от изход 2 пътят е 400 м, а под земята до 1 и нагоре 420 м,
        # така че изход 2 пести 20 м, по-малко от exitGainM
        self.assertEqual(C.more_exits({1: 20, 2: 400}, self.POS, 420, CFG), [1])
        # при 390 м пести точно 30 м и влиза
        self.assertEqual(C.more_exits({1: 20, 2: 390}, self.POS, 420, CFG), [1, 2])

    def test_cap(self):
        pos = {n: [(n * 300, 0)] for n in range(1, 6)}
        got = C.more_exits({n: 100 + n for n in range(1, 6)}, pos, 1200, CFG)
        self.assertEqual(got, [1, 2, 3])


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
class Future(unittest.TestCase):
    def test_future_entries(self):
        future = {"lines": [{"id": "9", "stations": [{"name": "Стара", "station": "M1St"}, {"name": "Нова Гара", "nameEn": "Nova Gara"}]},
                            {"id": "8", "stations": [{"name": "Нова Гара", "nameEn": "Nova Gara"}]}]}
        got = C.future_entries({"Нова Гара": [{"code": "1", "stops": ["a", "a2"], "letter": "A"}]}, future)
        self.assertEqual(got, {"nova-gara": {"name": "Нова Гара", "nameEn": "Nova Gara", "lines": ["9", "8"],
                                             "stops": [{"stop": "a", "letter": "A"}, {"stop": "a2", "letter": "A"}]}})
        with self.assertRaises(ValueError):   # станцията я няма на бъдещите линии
            C.future_entries({"Друга": []}, future)


class RealData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(CFG_PATH, encoding="utf-8") as f:
            cls.cfg = json.load(f)
        with open(os.path.join(ROOT, "site", "data", "core.json"), encoding="utf-8") as f:
            cls.core = json.load(f)
        cls.exits_ll = [(e["lat"], e["lon"]) for s in cls.core["stations"] for e in s["entrances"]]
        nodes, ways, _, cls.head = C.load_network(os.path.join(ROOT, cls.cfg["networkFile"]), cls.exits_ll,
                                                  cls.cfg["searchM"] + 100)
        cls.nodes, cls.ways = nodes, ways
        ccfg, rows, overrides = council.load()
        cls.plan = council.resolve(ccfg, rows, overrides, cls.core["stops"], cls.core["stations"])["groups"]
        wcfg, pages = wikipedia.load()
        groups = [g["stations"] for g in cls.plan.values() if len(g["stations"]) > 1]
        cls.numbering, _ = wikipedia.exit_numbers(cls.core["stations"], groups, wcfg, pages)
        cls.stations, cls.stops, cls.unattached = C.compute(cls.core, cls.cfg, nodes, ways, cls.plan, cls.numbering)

    def test_extract_is_the_configured_map(self):
        self.assertEqual(self.head["source"]["file"], self.cfg["osmFile"])

    def test_extract_equals_the_pbf(self):
        pbf = os.path.join(ROOT, self.cfg["osmFile"])
        if not os.path.exists(pbf):
            self.skipTest("няма файл PBF в " + self.cfg["osmFile"])
        nodes, ways, _ = C.load_osm(pbf, self.exits_ll, self.cfg["searchM"] + 100)
        strip = lambda ws: [(w, list(r), {k: t[k] for k in C.NETWORK_TAGS if k in t}) for w, r, t in ws]
        self.assertEqual(self.nodes, nodes)
        self.assertEqual(strip(self.ways), strip(ways))

    def test_han_kubrat_poster_stops(self):
        # буквите са от Приложение № 2 към Решение № 284 и съвпадат с плаката на Гергин Борисов
        code = {s["id"]: s["code"] for s in self.core["stops"]}
        got = {code[s["stop"]]: s for s in self.stations["M204St"]["stops"]}
        self.assertEqual({c: s["letter"] for c, s in got.items()}, {"2662": "A", "2661": "B", "2477": "C"})
        for s in got.values():
            self.assertLess(s["walkM"], 100)
        self.assertEqual(self.unattached, [])
        # изходите от Уикипедия са същите като на плаката: 3, 4 и 4
        self.assertEqual({c: s["exits"] for c, s in got.items()}, {"2662": [3], "2661": [4], "2477": [4]})

    def test_rules_hold_everywhere(self):
        for sid, v in self.stations.items():
            nums = {e["num"] for e in v["exits"]}
            self.assertTrue(all(n >= 1 for n in nums), sid)
            for e in v["exits"]:
                self.assertEqual(e.get("conditional", False), self.numbering[e["id"]]["conditional"], e)
            for s in v["stops"]:
                self.assertLessEqual(s["walkM"], self.cfg["searchM"])
                # walkS се закръгля от незакръглените метри, затова разликата е под 1 с
                self.assertLessEqual(abs(s["walkS"] - (s["walkM"] / 1.3 + 120)), 1, (sid, s))
                self.assertTrue(set(s["exits"]) <= nums)
                self.assertLessEqual(len(s["exits"]), self.cfg["maxExits"])
        # общите плакати: Сердика, Софийски университет и НДК
        for a, b in (("SUSt", "OMSt"), ("M7St", "M208St"), ("M209St", "M310St")):
            self.assertEqual(self.stations[a]["stops"], self.stations[b]["stops"], a)
            self.assertEqual(self.stations[a]["group"], self.stations[b]["group"], a)
        self.assertEqual(len(self.stations["SUSt"]["exits"]), 14)
        self.assertNotIn("group", self.stations["M1St"])

    def test_stops_are_the_council_list(self):
        group_of = {sid: g for g, grp in self.plan.items() for sid in grp["stations"]}
        for sid, v in self.stations.items():
            want = {x for s in self.plan[group_of[sid]]["stops"] for x in s["stops"]} if sid in group_of else set()
            self.assertEqual({s["stop"] for s in v["stops"]}, want, sid)
        # станции, които не са в списъка: плакатът показва само схемата
        empty = sorted(sid for sid, v in self.stations.items() if not v["stops"])
        self.assertEqual(empty, ["M12St", "M18St", "M317St"])
        # Искърско шосе: в проекта на списъка кодовете бяха далеч, а приетото приложение дава верните спирки
        self.assertEqual([(s["stop"][-4:], s["letter"]) for s in self.stations["M21St"]["stops"] if s["stop"][0] != "T" or s["stop"][:2] == "TM"],
                         [("1632", "A"), ("1629", "B"), ("1631", "C"), ("1630", "D"), ("1628", "E")])

    def test_published_file_is_current(self):
        with open(os.path.join(ROOT, "site", "data", "connect.json"), encoding="utf-8") as f:
            pub = json.load(f)
        self.assertEqual(pub["stations"], self.stations)
        self.assertEqual(pub["stops"], self.stops)
        with open(os.path.join(ROOT, "site", "data", "future.json"), encoding="utf-8") as f:
            future = json.load(f)
        ccfg, rows, _ = council.load()
        self.assertEqual(pub["future"], C.future_entries(council.future_posters(ccfg, rows, self.core["stops"]), future))
        self.assertEqual(pub["future"]["pancho-vladigerov"]["lines"], ["2", "4"])
        self.assertEqual([x["letter"] for x in pub["future"]["pancho-vladigerov"]["stops"]], ["A", "B", "C"])
        self.assertEqual(pub["params"]["maxWalkM"], self.cfg["maxWalkM"])


if __name__ == "__main__":
    unittest.main()

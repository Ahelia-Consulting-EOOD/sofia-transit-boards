"""Проверки на свързването на Приложение № 2 към Решение № 284 със спирките в GTFS
(решение Р-2 в docs/decisions.md): допълването на отрязаните имена, изписването по
Приложение № 1, поправките от pipeline/overrides.json и списъка docs/council-rows.md.

Изпълнение: python3 -m unittest discover -s tests
Проверките върху истинските данни четат site/data/core.json и sources/council/.
"""
import copy, json, os, sys, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import council  # noqa: E402

ST = "Хан Кубрат"


def row(code, letter, name, latin="", digit="", station=ST):
    return {"page": 1, "code": code, "station": station, "letter": letter, "digit": digit,
            "name": name, "latin": latin, "old": name}


def stop(sid, code, lat, name="старо", name_en="staro"):
    return {"id": sid, "code": code, "name": name, "nameEn": name_en, "lat": lat, "lon": 23.3, "station": ""}


CFG = {"maxMatchM": 1000, "stations": {ST: ["S1"], "Бъдеща": []}}
STATIONS = [{"id": "S1", "lat": 42.0, "lon": 23.3}]
STOPS = [stop("a", "0001", 42.0005), stop("a2", "0001", 42.0005),   # автобус и трамвай на един стълб
         stop("b", "0002", 42.001), stop("c", "0003", 42.02),       # c е на ~2,2 км
         stop("d", "0004", 42.0008), stop("e", "0005", 42.0009), stop("f", "0006", 42.0001)]
ROWS = [row("0001", "A", "метростанция Хан Кубрат", "Han Kubrat metro", "1"),
        row("0002", "B", 'бул. "Цариградско шосе"', "Tsarigradsko shose Blvd"),
        row("0003", "C", "ул. Далечна", "Dalechna St"),
        row("0001", "D", "повторен", "povtoren"),
        row("0004", "---", "ул. Без буква", "Bez bukva St"),
        row("0005", "E", "метростанция Хан", "Han Kubrat metro station"),
        row("нов", "F", "нова", "nova"),
        row("9999", "G", "липсва", "lipsva"),
        row("0007", "A", "бъдеща", "badeshta", station="Бъдеща")]


def resolve(overrides=None):
    return council.resolve(CFG, ROWS, overrides or {"format": 1}, copy.deepcopy(STOPS), STATIONS)


class Names(unittest.TestCase):
    def test_complete(self):
        st = 'Софийски университет "Св. Климент Охридски" / Орлов мост'
        self.assertEqual(council.complete('Софийски университет "Св.', st),
                         ('Софийски университет "Св. Климент Охридски"', True))
        self.assertEqual(council.complete("метростанция Орлов", st), ("метростанция Орлов мост", True))
        self.assertEqual(council.complete("метростанция Орлов мост", st), ("метростанция Орлов мост", False))
        # отрязано, но не е начало на нито едно пълно име: не се отгатва
        self.assertEqual(council.complete("метростанция акад. Александър Теодоров-", "Бели Дунав"), (None, False))
        # пълно име, което не идва от колоната, остава
        self.assertEqual(council.complete("ул. Г. С. Раковски", st), ("ул. Г. С. Раковски", False))

    def test_bg_name(self):
        self.assertEqual(council.bg_name('метростанция "Сердика"'), "МС „Сердика“")
        self.assertEqual(council.bg_name("Метростанция Люлин"), "МС Люлин")
        self.assertEqual(council.bg_name("Централна гара"), "Централна жп гара")
        self.assertEqual(council.bg_name("Централна жп гара"), "Централна жп гара")
        self.assertEqual(council.bg_name("кв. Овча купел - център"), "кв. Овча купел – център")

    def test_en_name(self):
        self.assertEqual(council.en_name("Han Kubrat metro", "МС Хан Кубрат"),
                         ("Han Kubrat metro station", "английската клетка е отрязана; допълнено е „metro station“"))
        self.assertEqual(council.en_name("Han Kubrat metro station", "МС Хан Кубрат"), ("Han Kubrat metro station", ""))
        self.assertEqual(council.en_name("Yug Bus station", "Автогара Юг")[0], "Yug Bus Station")
        en, note = council.en_name("ул. Бели Дунав", "ул. Бели Дунав")
        self.assertEqual(en, "Beli Dunav St")
        self.assertIn("кирилица", note)

    def test_with_digit_and_suspects(self):
        self.assertEqual(council.with_digit("МС Хан Кубрат", "1"), "МС Хан Кубрат 01")
        self.assertEqual(council.with_digit("МС Хан Кубрат", ""), "МС Хан Кубрат")
        self.assertTrue(council.suspect_words("Knyginya Maria Luiza Blvd", "бул. Княгиня Мария Луиза"))
        self.assertFalse(council.suspect_words("Knyaginya Maria Luiza Blvd", "бул. Княгиня Мария Луиза"))
        self.assertFalse(council.suspect_words("Sofia University", "Софийски университет", ("University",)))


class Resolve(unittest.TestCase):
    def test_rows(self):
        res = resolve()
        g = res["groups"]["S1"]
        self.assertEqual([(x["letter"], x["code"]) for x in g["stops"]], [("A", "0001"), ("B", "0002"), ("E", "0005")])
        a = g["stops"][0]
        self.assertEqual(a["stops"], ["a", "a2"])
        self.assertEqual((a["name"], a["nameEn"]), ("МС Хан Кубрат 01", "Han Kubrat metro station 01"))
        self.assertEqual(g["stops"][1]["name"], "бул. „Цариградско шосе“")
        self.assertEqual(g["stops"][2]["name"], "МС Хан Кубрат")         # допълнено от колоната
        kinds = {(p["code"], p["kind"]) for p in res["problems"]}
        for k in [("0003", "далечен код"), ("0001", "повторен код"), ("0004", "без буква"),
                  ("нов", "без код"), ("9999", "кодът липсва"), ("0005", "допълнено име"),
                  ("0001", "английско име")]:
            self.assertIn(k, kinds)
        self.assertEqual(res["future"], ["Бъдеща"])
        # редът без буква дава името, но не е на плаката; далечният код не дава нищо
        self.assertEqual(res["names"]["d"]["name"], "ул. Без буква")
        self.assertNotIn("c", res["names"])
        # редовете, които не стигат до плаката, остават с причината за бележката под плаката
        aside = {(x["code"], x["kind"]) for x in g["setAside"]}
        self.assertEqual(aside, {("0003", "далечен код"), ("0001", "повторен код"), ("0004", "без буква"),
                                 ("нов", "без код"), ("9999", "кодът липсва")})
        far = next(x for x in g["setAside"] if x["kind"] == "далечен код")
        self.assertEqual(far["limitM"], CFG["maxMatchM"])
        self.assertGreater(far["m"], far["limitM"])

    def test_overrides(self):
        o = {"format": 1,
             "names": {"0002": {"nameEn": "Tsarigradsko Shose Blvd", "note": "проверка"},
                       "0006": {"name": "извън списъка"}},
             "stations": {"S1": {"stops": {"0005": {"remove": True}, "0001": {"letter": "Z", "exits": [3, 4]},
                                           "0006": {"letter": "C"}}}}}
        res = resolve(o)
        g = res["groups"]["S1"]["stops"]
        self.assertEqual([(x["letter"], x["code"]) for x in g], [("B", "0002"), ("C", "0006"), ("Z", "0001")])
        self.assertEqual(g[2]["exits"], [3, 4])
        self.assertEqual(g[0]["nameEn"], "Tsarigradsko Shose Blvd")
        self.assertEqual(g[1]["name"], "извън списъка")
        self.assertEqual(res["names"]["f"]["name"], "извън списъка")
        self.assertEqual(res["names"]["b"]["nameEn"], "Tsarigradsko Shose Blvd")
        self.assertIn({"letter": "E", "code": "0005", "kind": "махната с поправка"}, res["groups"]["S1"]["setAside"])

    def test_override_errors(self):
        for o in [{"stations": {"S1": {"stops": {"0006": {}}}}},          # добавена спирка без буква
                  {"stations": {"S1": {"stops": {"8888": {"letter": "C"}}}}},  # кодът го няма
                  {"stations": {"XX": {"stops": {}}}},                     # непозната група
                  {"names": {"8888": {"name": "x"}}}]:
            with self.assertRaises(ValueError, msg=o):
                resolve(dict(o, format=1))

    def test_override_for_station_outside_the_list(self):
        o = {"format": 1, "stations": {"S2": {"stops": {"0006": {"letter": "A"}}}}}
        res = council.resolve(CFG, ROWS, o, copy.deepcopy(STOPS), STATIONS + [{"id": "S2", "lat": 42.0, "lon": 23.3}])
        self.assertEqual([x["code"] for x in res["groups"]["S2"]["stops"]], ["0006"])

    def test_editor_data(self):
        o = {"format": 1, "names": {"0002": {"nameEn": "X"}},
             "stations": {"S1": {"stops": {"0005": {"remove": True}}}}}
        stops = copy.deepcopy(STOPS)
        stops[0]["gtfsName"], stops[0]["name"] = "старо", "вече поправено"
        ed = council.editor_data(CFG, ROWS, o, stops, STATIONS)
        self.assertEqual(ed["overrides"], o)
        self.assertEqual(list(ed["groups"]), ["S1"])            # строящата се група я няма
        ed2 = council.editor_data(CFG, ROWS, o, stops, STATIONS + [{"id": "S2", "name": "Друга", "lat": 42.0, "lon": 23.3}])
        self.assertEqual(ed2["groups"]["S2"], {"name": "Друга", "stations": ["S2"], "stops": [], "problems": []})
        g = ed["groups"]["S1"]
        self.assertEqual(g["name"], ST)
        # групата е по приложението, без поправките: 0005 е там, а името на 0002 не е поправено
        self.assertEqual([(x["letter"], x["code"]) for x in g["stops"]], [("A", "0001"), ("B", "0002"), ("E", "0005")])
        self.assertEqual(g["stops"][1]["nameEn"], "Tsarigradsko shose Blvd")
        self.assertIn("без буква", {p["kind"] for p in g["problems"]})

    def test_editor_data_starts_from_the_gtfs_names(self):
        # Клетката на 0006 е отрязана, затова спирката остава с имената си от GTFS. В core.json
        # двете имена вече са сменени; редакторът трябва да покаже тези от GTFS, и английското.
        rows = ROWS + [row("0006", "H", "ул. Отрязан-", "")]
        stops = copy.deepcopy(STOPS)
        f = next(s for s in stops if s["id"] == "f")
        f["gtfsName"], f["gtfsNameEn"], f["name"], f["nameEn"] = "старо", "staro", "ново", "Already corrected"
        g = council.editor_data(CFG, rows, {"format": 1}, stops, STATIONS)["groups"]["S1"]
        h = next(x for x in g["stops"] if x["code"] == "0006")
        self.assertEqual((h["name"], h["nameEn"]), ("старо", "staro"))
        self.assertIn("отрязано име", {p["kind"] for p in g["problems"]})

    def test_future_posters(self):
        # в ROWS бъдещата станция има ред с код 0007, който го няма в GTFS
        rows = ROWS[:-1] + [row("0006", "B", "бъдеща", "badeshta", station="Бъдеща"),
                            row("0001", "A", "бъдеща", "badeshta", station="Бъдеща")]
        cfg = dict(CFG, futurePosters={"Бъдеща": "причина"})
        self.assertEqual(council.future_posters(cfg, rows, STOPS), {"Бъдеща": [
            {"code": "0001", "stops": ["a", "a2"], "letter": "A"}, {"code": "0006", "stops": ["f"], "letter": "B"}]})
        for r in [ROWS[-1], dict(rows[-1], letter="---")]:   # код, който го няма в GTFS, или ред без буква
            with self.assertRaises(ValueError):
                council.future_posters(cfg, rows + [r], STOPS)
        with self.assertRaises(ValueError):   # работеща станция не е бъдеща
            council.future_posters(dict(CFG, futurePosters={ST: ""}), rows, STOPS)
        self.assertEqual(council.future_posters(CFG, rows, STOPS), {})

    def test_apply_names(self):
        stops = copy.deepcopy(STOPS)
        n = council.apply_names(stops, resolve())
        a = next(s for s in stops if s["id"] == "a")
        self.assertEqual((a["name"], a["gtfsName"]), ("МС Хан Кубрат 01", "старо"))
        self.assertEqual(a["gtfsNameEn"], next(s for s in STOPS if s["id"] == "a")["nameEn"])
        # gtfs_names връща имената от GTFS, а спирка без поправка остава същата
        back = {s["id"]: s for s in council.gtfs_names(stops)}
        for s in STOPS:
            self.assertEqual((back[s["id"]]["name"], back[s["id"]]["nameEn"]), (s["name"], s["nameEn"]), s["id"])
        self.assertEqual(n, 5)   # a, a2, b, d, e


class RealData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg, cls.rows, cls.overrides = council.load()
        with open(os.path.join(ROOT, "site", "data", "core.json"), encoding="utf-8") as f:
            cls.core = json.load(f)
        cls.res = council.resolve(cls.cfg, cls.rows, cls.overrides, council.gtfs_names(cls.core["stops"]),
                                  cls.core["stations"])

    def test_every_group_is_mapped(self):
        self.assertEqual(sorted({r["station"] for r in self.rows} - set(self.cfg["stations"])), [])
        self.assertEqual(len(self.cfg["stations"]), 51)

    def test_counts(self):
        stops = sum(len(g["stops"]) for g in self.res["groups"].values())
        self.assertEqual(len(self.res["groups"]), 44)
        self.assertEqual(stops, 261)
        self.assertEqual(len(self.res["future"]), 7)
        for g in self.res["groups"].values():
            letters = [x["letter"] for x in g["stops"]]
            self.assertEqual(len(letters), len(set(letters)), g["name"])   # чл. 12г: буквата е уникална

    def test_pancho_vladigerov_poster(self):
        # отговор 7 на Гергин Борисов: бъдещата трансферна станция има плакат с трите спирки от списъка
        got = council.future_posters(self.cfg, self.rows, self.core["stops"])
        self.assertEqual(list(got), ["Панчо Владигеров"])
        self.assertEqual([(x["letter"], x["code"]) for x in got["Панчо Владигеров"]], [("A", "2442"), ("B", "2448"), ("C", "2443")])

    def test_han_kubrat_matches_poster(self):
        g = self.res["groups"]["M204St"] if "M204St" in self.res["groups"] else next(
            g for g in self.res["groups"].values() if g["name"] == "Хан Кубрат")
        self.assertEqual([(x["letter"], x["code"]) for x in g["stops"]], [("A", "2662"), ("B", "2661"), ("C", "2477")])

    def test_names_applied_in_core(self):
        by_id = {s["id"]: s for s in self.core["stops"]}
        for sid, n in self.res["names"].items():
            self.assertEqual((by_id[sid]["name"], by_id[sid]["nameEn"]), (n["name"], n["nameEn"]), sid)
        for s in self.core["stops"]:
            for q in ('"', "”", "«"):
                self.assertNotIn(q, s["name"], s["id"])

    def test_editor_data_is_current(self):
        with open(os.path.join(ROOT, "site", "data", "editor.json"), encoding="utf-8") as f:
            ed = json.load(f)
        self.assertEqual(ed, council.editor_data(self.cfg, self.rows, self.overrides, self.core["stops"],
                                                 self.core["stations"]),
                         "site/data/editor.json не е актуален: python3 -I pipeline/connectivity.py")
        # 44 групи от приложението и трите станции, които ги няма в него
        self.assertEqual(len(ed["groups"]), 47)
        self.assertEqual(ed["groups"]["M12St"]["stops"], [])

    def test_report_is_current(self):
        with open(os.path.join(ROOT, "docs", "council-rows.md"), encoding="utf-8") as f:
            self.assertEqual(f.read(), council.report(self.res, self.overrides),
                             "docs/council-rows.md не е актуален: python3 -I pipeline/council.py")


if __name__ == "__main__":
    unittest.main()

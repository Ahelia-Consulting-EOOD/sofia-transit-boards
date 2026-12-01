"""Проверки на номерата на изходите от Уикипедия (решение Р-3): четенето на таблиците,
сравнението на имената, разпределението на номерата, номерата от триизмерните карти и отчетът
docs/wikipedia-exits.md.

Изпълнение: python3 -m unittest discover -s tests
"""
import json, os, sys, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import wikipedia as W  # noqa: E402
import council  # noqa: E402

TABLE = """Текст.
{| class="wikitable"
!№
!Име на вход/изход
!Достъпност
|-
|1
|[[Булевард Витоша|бул. Витоша]] / Витошка
|асансьор
|-
|2
|''ж.к. Младост I (ж.к. Мусагеница)''
|
|-
|3
|пл. Орлов мост
|
|-
|4
|пл. Орлов мост
|
|}
{| class="wikitable"
!Линия
!Посока
|-
|1
|Обеля
|}"""


class Parse(unittest.TestCase):
    def test_only_exit_tables(self):
        rows = W.parse_tables(TABLE)
        self.assertEqual([(r["num"], r["name"]) for r in rows],
                         [(1, "бул. Витоша / Витошка"), (2, "ж.к. Младост I (ж.к. Мусагеница)"),
                          (3, "пл. Орлов мост"), (4, "пл. Орлов мост")])
        self.assertEqual(rows[0]["access"], "асансьор")


class Names(unittest.TestCase):
    def test_tokens(self):
        self.assertEqual([w for w, _ in W.tokens("Изход ж.к. Дружба I")], ["дружба", "1"])
        self.assertEqual([w for w, _ in W.tokens("Младост IIIа")], ["младост", "3а"])
        self.assertEqual([w for w, _ in W.tokens("бул. Цар Борис III", kinds=True)], ["бул"])
        self.assertEqual(W.tokens("Ст. Георги")[0], ("ст", True))

    def test_score(self):
        self.assertEqual(W.score("Изход бул. Витоша", "бул. Витоша / Витошка")[0], 1.0)
        self.assertEqual(W.score("Изход ж.к. Мусагеница", "ж.к. Младост I (ж.к. Мусагеница)")[0], 1.0)
        self.assertEqual(W.score("Изход Ст. Георги Аспарухов", "Стадион Георги Аспарухов")[0], 1.0)
        self.assertEqual(W.score("Княжеска градина", "Княжевска градина")[0], 1.0)
        # само число или само общо понятие не стига
        self.assertEqual(W.score("Изход спирка 1", "спирка Сливница 1")[0], 0.0)
        self.assertEqual(W.score("Изход ул. 761", "ул. 761")[0], 1.0)
        # видът на мястото решава само между иначе равни редове
        self.assertGreater(W.score("Изход бул. Овча купел", "бул. Овча купел"),
                           W.score("Изход бул. Овча купел", "кв. Овча купел"))


def ent(i, name):
    return {"id": "E%d" % i, "name": name}


class Match(unittest.TestCase):
    ROWS = [{"num": 1, "name": "бул. Витоша"}, {"num": 2, "name": "пл. Орлов мост"},
            {"num": 3, "name": "пл. Орлов мост"}, {"num": 4, "name": "Търговски център"},
            {"num": 5, "name": "ул. Шипка"}]

    def test_rules(self):
        es = [ent(1, "Изход бул. Витоша"), ent(2, "Изход бул. Витоша"), ent(3, "пл. Орлов мост"),
              ent(4, "пл. Орлов мост"), ent(5, "Изход Мол"), ent(6, "Изход Непознат"), ent(7, "Изход Друг")]
        m = W.match(es, self.ROWS, {"Изход Мол": "Търговски център"}, 0.5)
        # два входа с едно име са един изход
        self.assertEqual((m["E1"]["num"], m["E2"]["num"]), (1, 1))
        self.assertFalse(m["E1"]["conditional"])
        # два реда с едно име: номерата подред по часовниковата стрелка и условни
        self.assertEqual((m["E3"]["num"], m["E4"]["num"]), (2, 3))
        self.assertTrue(m["E3"]["conditional"])
        self.assertEqual(m["E5"]["num"], 4)                    # ръчно съответствие
        # без ред: първо неизползваният номер 5, после след най-големия
        self.assertEqual((m["E6"]["num"], m["E7"]["num"]), (5, 6))
        self.assertTrue(m["E6"]["conditional"] and m["E7"]["conditional"])

    def test_exact_row_refuses_weaker_matches(self):
        rows = [{"num": 1, "name": "Надлез"}, {"num": 2, "name": "Друго"}]
        m = W.match([ent(1, "Изход Надлез"), ent(2, "Изход Надлез Изток")], rows, {}, 0.5)
        self.assertEqual(m["E1"]["num"], 1)
        self.assertTrue(m["E2"]["conditional"])
        self.assertEqual(m["E2"]["num"], 2)

    def test_no_table(self):
        m = W.match([ent(1, "А"), ent(2, "Б")], [], {}, 0.5)
        self.assertEqual([m["E1"]["num"], m["E2"]["num"]], [1, 2])
        self.assertTrue(all(x["conditional"] for x in m.values()))

    def test_map_picks_among_rows_with_one_name(self):
        es = [ent(3, "пл. Орлов мост"), ent(4, "пл. Орлов мост"), ent(8, "пл. Орлов мост")]
        # картата казва, че E3 е изход 3; другите два входа делят останалия номер 2
        m = W.match(es, self.ROWS, {}, 0.5, {"E3": (3, "карта.svg")})
        self.assertEqual((m["E3"]["num"], m["E3"]["conditional"], m["E3"]["map"]), (3, False, "карта.svg"))
        self.assertEqual((m["E4"]["num"], m["E8"]["num"]), (2, 2))
        self.assertFalse(m["E4"]["conditional"] or m["E8"]["conditional"])
        self.assertNotIn("map", m["E4"])
        # без картата номерата са по часовниковата стрелка и условни
        m = W.match(es, self.ROWS, {}, 0.5)
        self.assertEqual([m[e]["num"] for e in ("E3", "E4", "E8")], [2, 2, 3])
        self.assertTrue(all(m[e]["conditional"] for e in ("E3", "E4", "E8")))

    def test_map_never_overrides_the_table(self):
        es = [ent(3, "пл. Орлов мост"), ent(6, "Изход Непознат")]
        # номер 1 е на „бул. Витоша“, а не на „пл. Орлов мост“
        with self.assertRaises(ValueError):
            W.match(es, self.ROWS, {}, 0.5, {"E3": (1, "карта.svg")})
        # вход без ред в таблицата не може да получи номер от картата
        with self.assertRaises(ValueError):
            W.match(es, self.ROWS, {}, 0.5, {"E6": (5, "карта.svg")})

    def test_map_differences_name_article_rows(self):
        cfg = {"maps": {"files": {"к.svg": {"stations": ["S"], "exits": {},
                                            "differs": [{"exit": "ул. Шипка", "article": 5, "map": 1}]}}}}
        self.assertEqual(W.map_differences(cfg, ["S"], self.ROWS),
                         [{"exit": "ул. Шипка", "article": 5, "map": 1, "file": "к.svg"}])
        self.assertEqual(W.map_differences(cfg, ["T"], self.ROWS), [])
        cfg["maps"]["files"]["к.svg"]["differs"][0]["article"] = 4
        with self.assertRaises(ValueError):
            W.map_differences(cfg, ["S"], self.ROWS)


@unittest.skipUnless(os.path.exists(os.path.join(ROOT, "site", "data", "core.json")), "няма site/data/core.json")
class RealData(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg, cls.pages = W.load()
        with open(os.path.join(ROOT, "site", "data", "core.json"), encoding="utf-8") as f:
            cls.core = json.load(f)
        ccfg, rows, overrides = council.load()
        plan = council.resolve(ccfg, rows, overrides, cls.core["stops"], cls.core["stations"])["groups"]
        groups = [g["stations"] for g in plan.values() if len(g["stations"]) > 1]
        cls.nums, cls.report = W.exit_numbers(cls.core["stations"], groups, cls.cfg, cls.pages)

    def test_every_station_has_an_article(self):
        mapped = {sid for ids in self.cfg["stations"].values() for sid in ids}
        self.assertEqual(mapped, {s["id"] for s in self.core["stations"]})
        self.assertEqual(set(self.cfg["stations"]), set(self.pages))

    def test_counts(self):
        wiki = sum(1 for x in self.nums.values() if not x["conditional"])
        self.assertEqual(len(self.nums), sum(len(s["entrances"]) for s in self.core["stations"]))
        self.assertGreaterEqual(wiki, 250)

    def test_shared_tables_agree(self):
        for g in self.report:
            self.assertEqual(g["differs"], [], g["stations"])

    def test_known_stations(self):
        by_station = {}
        for s in self.core["stations"]:
            for e in s["entrances"]:
                by_station.setdefault(s["id"], {})[e["name"]] = self.nums[e["id"]]
        # Хан Кубрат: таблицата в статията, версия 12993263
        self.assertEqual({n: x["num"] for n, x in by_station["M204St"].items()},
                         {"Изход ж.к. Надежда I": 1, "Изход Надежда II": 2, "Изход ж.к. Толстой": 3,
                          "Изход кв. Триъгълника": 4})
        # Витоша е историческото изключение от правилото по часовниковата стрелка
        self.assertFalse(any(x["conditional"] for x in by_station["M212St"].values()))

    def test_three_d_maps(self):
        """Номерата, прочетени от триизмерните карти на Гергин Борисов (решение Р-3, т. 5)."""
        folder = os.path.join(ROOT, self.cfg["maps"]["folder"])
        with open(os.path.join(folder, "imageinfo.json"), encoding="utf-8") as f:
            info = f.read()
        for name in self.cfg["maps"]["files"]:
            self.assertTrue(os.path.exists(os.path.join(folder, name)), name)
            self.assertIn(name, info)
        nums = {eid: (x["num"], x.get("map")) for eid, x in self.nums.items() if x.get("map")}
        su = "3D-layout-su-svet-kl-ohridski-orlov-most-metrostation.svg"
        ndk = "3D-layout-ndk.svg"
        self.assertEqual(nums, {"SU_E7": (6, su), "OM_E1": (7, su), "OM_E3": (9, su), "OM_E4": (10, su),
                                "M209_E2608214993": (8, ndk), "M209_E2608214988": (8, ndk),
                                "M209_E3012572950": (9, ndk), "M209_E3012572953": (9, ndk)})
        self.assertFalse(any(self.nums[eid]["conditional"] for eid in nums))
        self.assertEqual(sum(1 for x in self.nums.values() if x["conditional"]), 13)
        diffs = {(d["file"], d["exit"]): (d["article"], d["map"]) for g in self.report for d in g["mapDiffers"]}
        self.assertEqual(len(diffs), 18)
        self.assertEqual(diffs[(su, "езеро Ариана")], (11, 13))
        self.assertEqual(diffs[("3D-layout-tsentralna-gara-metrostation.svg", "Паметник „Майка“")], (14, None))
        # където картата и таблицата се различават, важи таблицата
        by_name = {}
        for s in self.core["stations"]:
            for e in s["entrances"]:
                by_name[(s["id"], e["name"])] = self.nums[e["id"]]["num"]
        self.assertEqual(by_name[("OMSt", "езеро Ариана")], 11)
        self.assertEqual(by_name[("M206St", "Изход ул. Братя Миладинови")], 9)

    def test_report_is_current(self):
        with open(os.path.join(ROOT, "docs", "wikipedia-exits.md"), encoding="utf-8") as f:
            self.assertEqual(f.read(), W.report_md(self.report, self.core["stations"]))


if __name__ == "__main__":
    unittest.main()

"""Проверки на изграждането на разписанието срещу истинския GTFS фийд.

Изпълнение: python3 -m unittest discover -s tests
Изграждането се пуска веднъж във временна папка (около 5 секунди).
"""
import collections, csv, datetime, json, os, sys, tempfile, unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import build_data  # noqa: E402
import names  # noqa: E402

FEED = os.path.join(ROOT, "sources", "gtfs-static", "feed")


def rows(name):
    with open(os.path.join(FEED, name + ".txt"), encoding="utf-8-sig") as f:
        yield from csv.DictReader(f)


def hms(t):
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


@unittest.skipUnless(os.path.isdir(FEED), "няма GTFS фийд в sources/gtfs-static/feed")
class BuildAgainstFeed(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = cls.tmp.name
        cls.summary = build_data.build(FEED, cls.out)
        with open(os.path.join(cls.out, "core.json"), encoding="utf-8") as f:
            cls.core = json.load(f)
        with open(os.path.join(cls.out, "services.json"), encoding="utf-8") as f:
            cls.svc = json.load(f)
        cls.info = next(rows("feed_info"))
        # суровите данни, прочетени независимо от изграждането
        cls.cal = collections.defaultdict(set)
        for r in rows("calendar_dates"):
            if r["exception_type"] == "1":
                cls.cal[r["service_id"]].add(r["date"])
        cls.trips = {t["trip_id"]: t for t in rows("trips")}
        cls.stop_times = collections.defaultdict(list)
        for r in rows("stop_times"):
            cls.stop_times[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"], hms(r["departure_time"])))
        for v in cls.stop_times.values():
            v.sort()

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def stop_file(self, sid):
        p = os.path.join(self.out, "stop", sid + ".json")
        if not os.path.exists(p):
            return {"g": []}
        with open(p, encoding="utf-8") as f:
            return json.load(f)

    def active(self, sv_index, date):
        i = self.core["dates"].index(date)
        return int(self.svc["bits"][sv_index], 16) >> i & 1

    def built_departures(self, sid, date):
        """(линия, посока, секунди) за спирката в деня, както ги вижда сайтът."""
        out = []
        for g in self.stop_file(sid)["g"]:
            route = self.core["routes"][g["r"]]["id"]
            head = self.core["heads"][g["h"]]["bg"]
            for sv, ts in g["s"].items():
                if self.active(int(sv), date):
                    out.extend((route, head, t) for t in ts)
        return sorted(out)

    def raw_departures(self, date):
        """Същото, изчислено направо от суровия фийд: всяка спирка без последната в курса."""
        per = collections.defaultdict(list)
        for tid, seq in self.stop_times.items():
            t = self.trips[tid]
            if date not in self.cal[t["service_id"]]:
                continue
            head = names.nice(t["trip_headsign"])
            for _, sid, dep in (seq[:-1] if len(seq) > 1 else seq):
                per[sid].append((t["route_id"], head, dep))
        return {k: sorted(v) for k, v in per.items()}

    # ------------------------------------------------------------------ дати
    def test_dates_are_the_validity_period(self):
        start, end = self.info["feed_start_date"], self.info["feed_end_date"]
        self.assertEqual((start, end), ("20261129", "20271129"))
        d0 = datetime.date(2026, 11, 29)
        every_day = [(d0 + datetime.timedelta(n)).strftime("%Y%m%d") for n in range(366)]
        self.assertEqual(self.core["dates"], every_day)
        self.assertEqual(self.svc["n"], 366)

    def test_feed_metadata_carries_the_recorded_download_moment(self):
        # sources/gtfs-static/static.zip.txt записва изтеглянето; датата идва оттам, не от часовника
        self.assertEqual(self.core["feed"], {"version": "1.2", "start": "20261129", "end": "20271129",
                                             "fetched": "2026-11-29T20:39:00Z"})

    def test_service_bits_match_calendar_dates(self):
        # услугите в services.json са в реда на първата им поява в trips.txt
        order = []
        for t in rows("trips"):
            sv = t["service_id"]
            if sv not in order and self.cal[sv] & set(self.core["dates"]):
                order.append(sv)
        self.assertEqual(len(order), len(self.svc["bits"]))
        idx = {d: i for i, d in enumerate(self.core["dates"])}
        for k, sv in enumerate(order):
            want = 0
            for d in self.cal[sv]:
                if d in idx:
                    want |= 1 << idx[d]
            self.assertEqual(int(self.svc["bits"][k], 16), want, sv)

    # -------------------------------------------------------------- тип ден
    def test_day_types(self):
        dt = dict(zip(self.core["dates"], self.core["dayType"]))
        for d in ("20261224", "20261225", "20261228", "20270101"):
            self.assertEqual(dt[d], "rest", d)
        for d in ("20261130", "20261201", "20261223", "20261229", "20270104"):
            self.assertEqual(dt[d], "work", d)
        for d, t in dt.items():
            if build_data.weekday(d) == 6:
                self.assertEqual(t, "rest", d)
        self.assertEqual(self.summary["work_weekend_days"], [])
        self.assertTrue({"20261224", "20261225", "20261228", "20270101"} <= set(self.summary["rest_weekdays"]))
        self.assertLess(len(self.summary["rest_weekdays"]), 20)

    def test_summary_counts_every_trip_with_stop_times(self):
        with_times = {r["trip_id"] for r in rows("stop_times")}
        trips = {r["trip_id"] for r in rows("trips")} & with_times
        self.assertEqual(self.summary["trips"] + self.summary["trips_dropped_out_of_range"], len(trips))

    def test_excursion_lines_are_the_dark_green_buses(self):
        # отговор 12: излетните линии са тъмнозелени; в данните ги отличава само цветът
        raw = {r["route_id"]: r for r in rows("routes")}
        exc = sorted(r["short"] for r in self.core["routes"] if r["excursion"])
        self.assertEqual(exc, sorted(r["route_short_name"] for r in raw.values()
                                     if r["route_type"] == "3" and r["route_color"].upper() == "006838"))
        self.assertEqual(exc, ["X43", "X50"])
        self.assertFalse(any(r["excursion"] for r in self.core["routes"] if r["short"] in ("X1", "X9", "X10")))
        self.assertFalse(any(r["excursion"] and r["night"] for r in self.core["routes"]))

    def test_integrity_shares_of_the_real_feed(self):
        # В истинския файл всички връзки между файловете са цели; refresh.py изисква поне 0,999.
        self.assertEqual(self.summary["integrity"], {"tripTimes": 1.0, "timeTrips": 1.0, "timeStops": 1.0,
                                                     "tripServices": 1.0})
        stops = {r["stop_id"] for r in rows("stops")}
        self.assertTrue(all(len(v) >= 2 for v in self.stop_times.values()))
        self.assertTrue(set(self.stop_times) <= set(self.trips))
        self.assertTrue(all(sid in stops for v in self.stop_times.values() for _, sid, _ in v))
        self.assertTrue(all(t["service_id"] in self.cal for t in self.trips.values()))

    def test_classify_days_synthetic(self):
        # 2026-11-30 е понеделник
        dates = ["20261130", "20261201", "20261202", "20261203", "20261204", "20261205", "20261206"]
        n = dict(zip(dates, [1000, 1000, 1000, 1000, 600, 990, 600]))
        got = build_data.classify_days(dates, n)
        self.assertEqual([got[d] for d in dates], ["work"] * 4 + ["rest", "work", "rest"])

    # -------------------------------------------------- тръгвания от спирките
    def test_m1_slivnitsa_monday(self):
        dep = self.built_departures("M1", "20261130")
        by = collections.defaultdict(list)
        for r, h, t in dep:
            by[(r, h)].append(t)
        fmt = lambda s: "%02d:%02d:%02d" % (s // 3600, s // 60 % 60, s % 60)
        got = {k: (len(v), fmt(min(v)), fmt(max(v))) for k, v in by.items()}
        self.assertEqual(got, {("M1", "Бизнес парк"): (129, "05:03:00", "23:24:30"),
                               ("M4", "Летище София"): (129, "04:55:00", "23:03:00")})

    def test_every_stop_matches_raw_feed(self):
        for date in ("20261130", "20261227", "20261228"):
            raw = self.raw_departures(date)
            sids = {s["id"] for s in self.core["stops"]}
            self.assertTrue(set(raw) <= sids)
            for sid in sids:
                self.assertEqual(self.built_departures(sid, date), raw.get(sid, []), (date, sid))


class Names(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if os.path.isdir(FEED):
            names.learn([s["stop_name"] for s in rows("stops")] + [t["trip_headsign"] for t in rows("trips")]
                        + [r["route_long_name"] for r in rows("routes")])

    @unittest.skipUnless(os.path.isdir(FEED), "имената се учат от sources/gtfs-static/feed (малките букви и жилищните комплекси), а фийдът липсва")
    def test_bulgarian(self):
        cases = {
            "СУ СВ.КЛИМЕНТ ОХРИДСКИ": "СУ Св. Климент Охридски",
            "БУЛ. ЦАР БОРИС ІІІ": "бул. Цар Борис III",
            "УЛ. ЛЕСНОВСКА РЕКА": "ул. Лесновска река",
            "НУ ЗА ТАНЦОВО ИЗКУСТВО": "НУ за танцово изкуство",
            "ПЛ. ОРЛОВ МОСТ": "пл. Орлов мост",
            "Ж.К. ДРУЖБА-2": "ж.к. Дружба II",
            "БЛ. 206 Ж.К. ДРУЖБА-2": "бл. 206 ж.к. Дружба II",
            "МЕТРОСТАНЦИЯ СЛИВНИЦА": "МС Сливница",
            "УЛ. Г. ИЗМИРЛИЕВ": "ул. Г. Измирлиев",
            "117 - ТО СОУ - ПО ЖЕЛАНИЕ": "117-то СОУ – по желание",
            "Княжеска градина": "Княжеска градина",
            'СУ "Св. Климент Охридски"': "СУ „Св. Климент Охридски“",
        }
        for raw, want in cases.items():
            self.assertEqual(names.nice(raw), want, raw)

    @unittest.skipUnless(os.path.isdir(FEED), "имената се учат от sources/gtfs-static/feed (малките букви и жилищните комплекси), а фийдът липсва")
    def test_english(self):
        cases = {
            "ПЛ. ОРЛОВ МОСТ": "Orlov most Sq",
            "Ж.К. ДРУЖБА-2": "Druzhba II",
            "БЛ. 206 Ж.К. ДРУЖБА-2": "bl. 206 Druzhba II",
            "МЕТРОСТАНЦИЯ СЛИВНИЦА": "Slivnitsa metro station",
            "УЛ. Г. ИЗМИРЛИЕВ": "G. Izmirliev St",
            "БУЛ. ЦАР БОРИС ІІІ": "Tsar Boris III Blvd",
            "УЛ. ЛЕСНОВСКА РЕКА": "Lesnovska reka St",
        }
        for raw, want in cases.items():
            self.assertEqual(names.nice_en(names.nice(raw)), want, raw)
        # Приложение № 1 към Наредбата за именуване и преименуване на общински обекти
        annex = {
            "кв. Орландовци": "Orlandovtsi",
            "кв. Модерно предградие": "Moderno predgradie",
            "Толева махала": "Toleva mahala",
            "алея Ани и Явор": "Ani i Yavor Alley",
            "Гара Подуяне": "Poduyane Railway Station",
            "жп спирка Искърско шосе": "Iskarsko shose Railway Station",
            "кв. Гара Искър": "Gara Iskar",
            "Автогара Юг": "Yug Bus Station",
            "Централна жп гара": "Central Railway Station",
            "МС Опълченска": "Opalchenska metro station",
            "пл. Сточна гара": "Stochna gara Sq",
            "ул. Пиротска": "Pirotska St",
            "бул. Цариградско шосе": "Tsarigradsko shose Blvd",
        }
        for bg, want in annex.items():
            self.assertEqual(names.nice_en(bg), want, bg)
        # правило от приложението има превес над превода в GTFS
        self.assertEqual(names.nice_en("Автогара Юг", "Yug Bus station"), "Yug Bus Station")
        # истинският превод от GTFS се запазва, транслитерацията от GTFS се заменя
        self.assertEqual(names.nice_en("Летище София", "Sofia Airport"), "Sofia Airport")
        self.assertEqual(names.nice_en("ул. Хемус", "UL. HEMUS"), "Hemus St")

    def test_transliteration_law(self):
        # Закон за транслитерацията, чл. 4 и чл. 5
        self.assertEqual(names.translit("Щастливец"), "Shtastlivets")
        self.assertEqual(names.translit("Джумая"), "Dzhumaya")
        self.assertEqual(names.translit("София"), "Sofia")
        self.assertEqual(names.translit("Йордан"), "Yordan")


class FetchedRecord(unittest.TestCase):
    """Моментът на изтегляне се чете само от записа до архива; без запис полето липсва."""

    def write(self, text):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        os.makedirs(os.path.join(tmp.name, "feed"))
        if text is not None:
            with open(os.path.join(tmp.name, "static.zip.txt"), "w", encoding="utf-8") as f:
                f.write(text)
        return os.path.join(tmp.name, "feed")

    def test_reads_the_fetched_line(self):
        feed = self.write("File: static.zip\nFetched: 2026-11-29T20:39:00Z\nFetched (Sofia time): x\n")
        self.assertEqual(build_data.fetched_at(feed), "2026-11-29T20:39:00Z")

    def test_missing_record_gives_no_date(self):
        self.assertIsNone(build_data.fetched_at(self.write(None)))

    def test_malformed_or_absent_line_gives_no_date(self):
        self.assertIsNone(build_data.fetched_at(self.write("Fetched: 29 November 2026\n")))
        self.assertIsNone(build_data.fetched_at(self.write("File: static.zip\n")))


if __name__ == "__main__":
    unittest.main()

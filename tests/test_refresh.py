"""Проверки на pipeline/refresh.py без мрежа: броенето, проверките преди публикуване,
разархивирането, записът до архива и решението да не се публикува отново.

Изпълнение: python3 -m unittest discover -s tests
"""
import copy, datetime, http.client, io, json, os, shutil, sys, tempfile, unittest, warnings, zipfile
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import refresh as R  # noqa: E402


def dump(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f)


def tiny_data(d):
    """Три дни (пн работен, вт работен, нд почивен), две услуги: 0 в работните дни, 1 в неделя.
    Курсове: услуга 0 има 3 (два от спирка a, един от b), услуга 1 има 1; метро: един курс на услуга 0."""
    dump(os.path.join(d, "core.json"), {
        "feed": {"version": "9", "start": "20261130", "end": "20261206", "fetched": "2026-11-30T03:00:00Z"},
        "dates": ["20261130", "20261201", "20261206"], "dayType": ["work", "work", "rest"],
        "stops": [{"id": "a", "code": "1", "name": "а", "nameEn": "a", "lat": 42.7, "lon": 23.3, "routes": [1]},
                  {"id": "b", "code": "2", "name": "б", "nameEn": "b", "lat": 42.71, "lon": 23.31, "routes": [1]},
                  {"id": "c", "routes": []}],
        "routes": [{"short": "M1", "type": "metro", "color": "EB2227", "text": "FFFFFF", "long": "а", "longEn": "a"},
                   {"short": "1", "type": "bus", "color": "BE1E2D", "text": "FFFFFF", "long": "б", "longEn": "b"}],
        "stations": [{"name": "в", "nameEn": "Station", "lat": 42.7, "lon": 23.3,
                      "entrances": [{"name": "Изход 1"}]}],
        "heads": [{"bg": "а", "en": "a"}]})
    dump(os.path.join(d, "route", "1.json"), {"shapes": {"s": [[42.7, 23.3], [42.71, 23.31]]},
                                              "patterns": [{"h": 0, "shape": "s", "stops": [0, 1], "offs": [0, 60], "n": 3}]})
    dump(os.path.join(d, "services.json"), {"n": 3, "bits": [format(0b011, "x"), format(0b100, "x")]})
    dump(os.path.join(d, "stop", "a.json"), {"g": [{"i": 0, "s": {"0": [1, 2], "1": [3]}},
                                                   {"i": 4, "s": {"0": [9, 9, 9, 9]}}]})
    dump(os.path.join(d, "stop", "b.json"), {"g": [{"i": 0, "s": {"0": [5]}}]})
    dump(os.path.join(d, "metro.json"), {"patterns": [{"h": 0, "shape": "m", "stops": [0, 1]}], "shapes": {"m": [[42.7, 23.3], [42.71, 23.31]]},
                                         "trips": [["t", 0, 0, [100, 200], [100, 200]]]})
    dump(os.path.join(d, "connect.json"), {"stations": {
        "X": {"stops": [{}, {}]}, "SU": {"group": ["SU", "OM"], "stops": [{}]}, "OM": {"group": ["SU", "OM"], "stops": [{}]}}})


class Stats(unittest.TestCase):
    def test_counts_from_site_files(self):
        with tempfile.TemporaryDirectory() as d:
            tiny_data(d)
            s = R.data_stats(d, "20261201")
        self.assertEqual(s["trips"], 4)
        self.assertEqual((s["todayInFeed"], s["todayTrips"], s["todayMetroTrips"]), (True, 3, 1))
        self.assertEqual((s["workDayTrips"], s["restDayTrips"]), (3, 1))
        self.assertEqual((s["workDayMetroTrips"], s["restDayMetroTrips"]), (1, 0))
        self.assertEqual(s["byDate"], {"20261130": [3, 1], "20261201": [3, 1], "20261206": [1, 0]})
        self.assertEqual((s["stops"], s["routes"], s["stations"], s["metroTrips"]), (2, 2, 1, 1))
        self.assertEqual(s["connections"], 3)   # групата SU/OM се брои веднъж
        self.assertEqual(s["translatedNames"], 1)   # Station не е транслитерация на „в“
        self.assertEqual(s["content"], {k: 1.0 for k in R.CONTENT_MIN})

    def test_sunday_has_no_metro_and_missing_day(self):
        with tempfile.TemporaryDirectory() as d:
            tiny_data(d)
            self.assertEqual(R.data_stats(d, "20261206")["todayMetroTrips"], 0)
            s = R.data_stats(d, "20261203")
        self.assertEqual((s["todayInFeed"], s["todayTrips"]), (False, 0))

    def test_no_stop_files_gives_zero_instead_of_an_error(self):
        # stop_times.txt само със заглавен ред: build_data.py не пише нито един stop/<id>.json
        with tempfile.TemporaryDirectory() as d:
            tiny_data(d)
            shutil.rmtree(os.path.join(d, "stop"))
            s = R.data_stats(d, "20261201")
        self.assertEqual((s["trips"], s["todayTrips"]), (0, 0))
        self.assertTrue(R.guard(s, None))

    @unittest.skipUnless(os.path.exists(os.path.join(ROOT, "site", "data", "core.json")), "няма site/data")
    def test_repository_snapshot(self):
        s = R.data_stats(os.path.join(ROOT, "site", "data"), "20261201")
        # build_data.py отчита 29482 курса за снимката от 29.11.2026 г.
        self.assertEqual(s["trips"], 29482)
        self.assertGreater(s["todayMetroTrips"], 1000)


GOOD = {"today": "20261201", "todayInFeed": True, "todayTrips": 100, "todayMetroTrips": 10, "feedStart": "1",
        "feedEnd": "2", "trips": 1000, "workDayTrips": 100, "restDayTrips": 60, "workDayMetroTrips": 20,
        "restDayMetroTrips": 12, "stops": 50, "routes": 20, "stations": 5, "metroTrips": 40, "connections": 30,
        "translatedNames": 150, "content": {k: 1.0 for k in R.CONTENT_MIN},
        "integrity": {k: 1.0 for k in R.INTEGRITY_MIN}}


class Guard(unittest.TestCase):
    def test_good_data_passes(self):
        self.assertEqual(R.guard(GOOD, GOOD), [])
        self.assertEqual(R.guard(dict(GOOD, workDayTrips=95), GOOD), [])   # точно 95 %

    def test_drop_below_ratio_fails_unless_allowed(self):
        new = dict(GOOD, workDayTrips=94, connections=0)
        bad = R.guard(new, GOOD)
        self.assertEqual([b.split(":")[0] for b in bad], ["workDayTrips", "connections"])
        self.assertEqual(R.guard(new, GOOD, allow_drop=True), [])

    def test_trips_of_the_whole_file_are_not_compared(self):
        # Курсовете за целия файл падат, когато началото на периода мине последната дата на една
        # версия на разписанието (3,8 % на 22.03.2027 г. във файла от 29.11.2026 г.); те не спират.
        self.assertNotIn("trips", R.COMPARED)
        self.assertNotIn("metroTrips", R.COMPARED)
        self.assertEqual(R.guard(dict(GOOD, trips=500, metroTrips=10), GOOD), [])

    def test_a_cut_of_15_percent_fails(self):
        self.assertTrue(R.guard(dict(GOOD, workDayTrips=85), GOOD))
        self.assertTrue(R.guard(dict(GOOD, restDayMetroTrips=10), GOOD))

    def test_creeping_drops_stop_at_the_baseline(self):
        # Всеки ден 4 % по-малко минава сравнението с предишния ден, но не и с базата.
        prev = dict(GOOD, workDayTrips=1000)
        base = dict(prev)
        days = 0
        while not R.guard(dict(prev, workDayTrips=int(prev["workDayTrips"] * 0.96)), prev, baseline=base):
            prev = dict(prev, workDayTrips=int(prev["workDayTrips"] * 0.96))
            days += 1
        self.assertEqual(days, 5)   # 1000 → 814; шестият спад слиза под 800
        last = R.guard(dict(prev, workDayTrips=int(prev["workDayTrips"] * 0.96)), prev, baseline=base)
        self.assertEqual(len(last), 1)
        self.assertIn("базата", last[0])
        self.assertEqual(R.guard(dict(prev, workDayTrips=500), prev, allow_drop=True, baseline=base), [])

    def test_a_cut_accepted_once_becomes_the_baseline(self):
        # След реален спад от 50 %, приет с --allow-drop, следващите дни минават без него.
        base, _ = R.choose_baseline({}, GOOD)
        cut = dict(GOOD, workDayTrips=50)
        self.assertTrue(R.guard(cut, GOOD, baseline=base))
        self.assertEqual(R.guard(cut, GOOD, allow_drop=True, baseline=base), [])
        accepted = {"stats": cut, "allowDrop": True, "baseline": {k: cut[k] for k in R.COMPARED}}
        base, where = R.choose_baseline(accepted, GOOD)
        self.assertEqual(where, "базата на предишното публикуване")
        self.assertEqual(R.guard(dict(cut), accepted["stats"], baseline=base), [])

    def test_baseline_fills_each_missing_key_from_the_snapshot(self):
        # базата от по-стара версия на кода може да няма някои броеве; те идват от снимката
        base, where = R.choose_baseline({"baseline": {"workDayTrips": 90, "trips": 1}}, GOOD)
        self.assertEqual(sorted(base), sorted(R.COMPARED))
        self.assertEqual((base["workDayTrips"], base["stops"]), (90, 50))
        self.assertIn("допълнена от снимката", where)
        self.assertEqual(R.choose_baseline({"baseline": "x"}, GOOD), ({k: GOOD[k] for k in R.COMPARED},
                                                                     "снимката в site/data/"))

    def test_counts_that_multiply_fail(self):
        # всички спирки в една точка: връзките между станциите и спирките растат от 351 на 4217
        self.assertIn("connections", R.guard(dict(GOOD, connections=46), GOOD)[0])
        self.assertEqual(R.guard(dict(GOOD, connections=45), GOOD), [])   # точно 150 %
        self.assertEqual(R.guard(dict(GOOD, connections=46), GOOD, allow_drop=True), [])

    def test_content_and_integrity_hold_even_with_allow_drop(self):
        for field, limits in (("content", R.CONTENT_MIN), ("integrity", R.INTEGRITY_MIN)):
            for key, least in limits.items():
                bad = R.guard(dict(GOOD, **{field: dict(GOOD[field], **{key: least - 0.001})}), GOOD, allow_drop=True)
                self.assertEqual(len(bad), 1, key)
                self.assertIn(key, bad[0])
                self.assertEqual(R.guard(dict(GOOD, **{field: dict(GOOD[field], **{key: least})}), GOOD), [], key)
            self.assertTrue(R.guard({k: v for k, v in GOOD.items() if k != field}, GOOD, allow_drop=True))

    def test_missing_translations_fail(self):
        self.assertIn("translatedNames", R.guard(dict(GOOD, translatedNames=0), GOOD)[0])

    def test_previous_without_new_keys_is_filled_from_the_snapshot(self):
        prev = {k: v for k, v in GOOD.items() if k not in ("translatedNames", "restDayMetroTrips")}
        self.assertEqual(R.fill_missing(prev, GOOD), ["restDayMetroTrips", "translatedNames"])
        self.assertEqual((prev["translatedNames"], prev["restDayMetroTrips"]), (150, 12))
        self.assertEqual(R.fill_missing(prev, GOOD), [])

    def test_today_checks_hold_even_with_allow_drop(self):
        self.assertTrue(R.guard(dict(GOOD, todayInFeed=False), GOOD, allow_drop=True))
        self.assertTrue(R.guard(dict(GOOD, todayTrips=0), GOOD, allow_drop=True))
        self.assertTrue(R.guard(dict(GOOD, todayMetroTrips=0), GOOD, allow_drop=True))

    def test_missing_previous_values_are_not_compared(self):
        self.assertEqual(R.guard(dict(GOOD, workDayTrips=1), {"workDayTrips": None}), [])
        self.assertEqual(R.guard(dict(GOOD, workDayTrips=1), None), [])


class NewYearDay(unittest.TestCase):
    """Тясно изключение само за 01.01.2027: 8687 курса от run #25."""
    def setUp(self):
        self.ref = dict(GOOD, today="20261231", feedStart="20261231", feedEnd="20270102",
                        todayTrips=16319, todayMetroTrips=1262,
                        workDayTrips=16319, restDayTrips=10305,
                        workDayMetroTrips=1262, restDayMetroTrips=829,
                        byDate={"20261231": [16319, 1262], "20270101": [10246, 829],
                                "20270102": [10246, 829]})
        self.new = copy.deepcopy(self.ref)
        self.new["byDate"]["20270101"][0] = 8687

    def check(self):
        return R.guard(self.new, self.ref, baseline=self.ref)

    def test_observed_reduced_total_passes(self):
        self.assertEqual(self.check(), [])

    def test_lower_total_on_jan_1_still_fails(self):
        self.new["byDate"]["20270101"][0] = 8686
        self.assertTrue(any("твърде малко курса:" in b and "20270101" in b for b in self.check()))

    def test_same_drop_on_jan_2_fails(self):
        self.new["byDate"]["20270102"][0] = 8687
        self.assertTrue(any("твърде малко курса:" in b and "20270102" in b for b in self.check()))

    def test_missing_or_zero_on_jan_1_fails(self):
        for value in (None, [0, 829], [8687, 0]):
            with self.subTest(value=value):
                if value is None:
                    self.new["byDate"].pop("20270101", None)
                else:
                    self.new["byDate"]["20270101"] = value
                self.assertTrue(self.check())

    def test_metro_drop_on_jan_1_fails(self):
        self.new["byDate"]["20270101"][1] = 400
        self.assertTrue(any("твърде малко курса на метрото" in b and "20270101" in b for b in self.check()))

    def test_high_total_on_jan_1_fails(self):
        self.new["byDate"]["20270101"][0] = 30000
        self.assertTrue(any("твърде много курса:" in b and "20270101" in b for b in self.check()))

    def test_aggregate_and_horizon_guards_still_apply(self):
        self.new["workDayTrips"] = 10000
        self.new["feedEnd"] = "20270101"
        bad = self.check()
        self.assertTrue(any("workDayTrips" in b for b in bad))
        self.assertTrue(any("вече не се предлагат" in b and "20270102" in b for b in bad))


SNAPSHOT = os.path.join(ROOT, "site", "data")


@unittest.skipUnless(os.path.exists(os.path.join(SNAPSHOT, "core.json")), "няма site/data")
class Days(unittest.TestCase):
    """Проверката на всеки предлаган ден. Предишното публикуване са броят на снимката
    (файлът на града от 29.11.2026 г.); новите данни са същите броеве с повредата, която
    би дал повреден calendar_dates.txt: build_data.py маха от датите ден без нито една
    услуга, а ден с по-малко редове има по-малко курсове."""

    TODAY = "20261201"

    @classmethod
    def setUpClass(cls):
        cls.ref = R.data_stats(SNAPSHOT, cls.TODAY)
        cls.ref["integrity"] = {k: 1.0 for k in R.INTEGRITY_MIN}   # от build_data.py; в снимката всички са 1,0

    def damaged(self, change):
        new = copy.deepcopy(self.ref)
        change(new["byDate"])
        new["todayTrips"], new["todayMetroTrips"] = new["byDate"].get(self.TODAY, [0, 0])
        new["todayInFeed"] = self.TODAY in new["byDate"]
        return new

    def check(self, change, allow_drop=False):
        return R.guard(self.damaged(change), self.ref, allow_drop)

    def offered(self):
        return R.offered_dates(self.ref["feedStart"], self.ref["feedEnd"], self.TODAY)

    def work_days(self, first, n, last="99999999"):
        days = [d for d in self.offered() if first <= d <= last]
        return [d for d in days if self.ref["byDate"][d][0] >= 0.9 * self.ref["workDayTrips"]][:n]

    def scale(self, days, total=1.0, metro=1.0):
        def cut(b):
            for d in days:
                b[d] = [round(b[d][0] * total), round(b[d][1] * metro)]
        return cut

    def test_offered_window_matches_the_site(self):
        days = R.offered_dates("20261129", "20271129", "20261130")
        self.assertEqual((days[0], days[-1], len(days)), ("20261130", "20270228", 91))
        self.assertEqual(R.horizon_end("20271130"), "20280229")
        self.assertEqual(R.offered_dates("20261129", "20261210", "20261201")[-1], "20261210")
        self.assertEqual(R.offered_dates("20261129", "20271129", "20271130"), [])

    def test_the_real_file_passes_with_margin(self):
        self.assertEqual(R.guard(self.ref, self.ref), [])
        # Всеки предлаган ден е на 0,988–1,0 от нивото на своя вид ден, а като дата е равен на
        # себе си (1,0 ≥ DAY_MIN_RATIO).
        for d in self.offered():
            t, m = self.ref["byDate"][d]
            level = min(abs(t / self.ref["workDayTrips"] - 1), abs(t / self.ref["restDayTrips"] - 1))
            self.assertLess(level, 0.02, d)
            self.assertIn(m, (self.ref["workDayMetroTrips"], self.ref["restDayMetroTrips"]), d)

    def test_one_row_in_forty_for_today(self):
        def cut(b):
            b[self.TODAY] = [274, 32]   # 1 от 40 реда за днес; така е изглеждал повреденият файл
        bad = self.check(cut)
        self.assertTrue(any("твърде малко" in x and self.TODAY in x for x in bad), bad)
        self.assertTrue(self.check(cut, allow_drop=True) == [], "с --allow-drop спадът се приема")

    def test_one_row_in_forty_for_every_day(self):
        def cut(b):
            for d in b:
                b[d] = [b[d][0] // 40, b[d][1] // 40]
        self.assertTrue(self.check(cut))

    def test_two_weeks_of_dates_removed(self):
        def cut(b):
            for n in range(2, 16):
                b.pop("202612%02d" % n)
        bad = self.check(cut)
        self.assertTrue(any("14 от предлаганите дни липсват" in x for x in bad), bad)
        self.assertTrue(self.check(cut, allow_drop=True), "липсващите дни не се приемат и с --allow-drop")

    def test_one_date_removed_or_without_metro(self):
        self.assertTrue(self.check(lambda b: b.pop("20270115")))
        def no_metro(b):
            b["20261222"][1] = 0
        self.assertTrue(self.check(no_metro, allow_drop=True))
        def last_day(b):
            b.pop(R.horizon_end(self.TODAY))
        self.assertTrue(self.check(last_day))

    def test_validity_cut_short(self):
        # краят на разписанието е преместен на 15.12.: дните след него вече не се предлагат
        new = dict(copy.deepcopy(self.ref), feedEnd="20261215")
        bad = R.guard(new, self.ref)
        self.assertTrue(any("вече не се предлагат" in x and "20261216" in x for x in bad), bad)
        self.assertEqual(R.guard(new, self.ref, allow_drop=True), [])
        later = dict(copy.deepcopy(self.ref), feedEnd="20281129")   # по-късен край минава
        self.assertEqual(R.guard(later, self.ref), [])

    def test_partial_cuts_of_a_work_day(self):
        # Между нивото на неделя и на работен ден денят минава (съкратено разписание); под 90 %
        # от неделята, например половин ден (8170 курса), не минава.
        day = self.work_days("20261210", 1)
        for share in (0.63, 0.7, 0.8, 0.88):
            self.assertEqual(self.check(self.scale(day, share)), [], share)
        bad = self.check(self.scale(day, 0.5))
        self.assertTrue(any("твърде малко курса:" in x for x in bad), bad)

    def test_reduced_timetable_on_many_days_passes(self):
        # празнично или лятно разписание: 80 % от курсовете във всички работни дни от 21.12. до 08.01.
        days = self.work_days("20261221", 99, "20270108")
        self.assertGreater(len(days), 8)
        self.assertEqual(self.check(self.scale(days, 0.8)), [])
        self.assertEqual(self.check(self.scale(self.work_days("20270201", 20, "20270228"), 0.85)), [])

    def test_many_work_days_at_rest_level_fail(self):
        # 0,63 от работния ден е на нивото на неделя: четири такива дни не са нови празници
        bad = self.check(self.scale(self.work_days("20261210", 4), 0.63))
        self.assertTrue(any("станали почивни по курса (" in x for x in bad), bad)

    def test_metro_cut_alone(self):
        day = self.work_days("20261210", 1)
        self.assertEqual(self.check(self.scale(day, metro=0.8)), [])
        bad = self.check(self.scale(day, metro=0.5))
        self.assertTrue(any("твърде малко курса на метрото" in x for x in bad), bad)

    def test_metro_at_sunday_level_on_work_days_fails(self):
        # всички работни дни през декември с 830 вместо 1262 курса на метрото; общият брой
        # пада с под 3 % и сам не би спрял
        dec = [d for d in self.offered() if d <= "20261231" and self.ref["byDate"][d][1] == self.ref["workDayMetroTrips"]]
        def cut(b):
            for d in dec:
                b[d][1] = 830
        bad = self.check(cut)
        self.assertTrue(any("станали почивни по курса на метрото" in x for x in bad), bad)
        three = dec[:3]
        def holiday(b):
            for d in three:
                b[d][1] = 830
        self.assertEqual(self.check(holiday), [])

    def test_too_many_trips_on_a_day_fail(self):
        day = self.work_days("20261216", 1)[0]
        for total in (26000, 40000):
            def more(b):
                b[day][0] = total
            bad = self.check(more)
            self.assertTrue(any("твърде много курса:" in x and day in x for x in bad), (total, bad))
        def metro(b):
            b[day][1] = 2 * b[day][1]
        self.assertTrue(any("твърде много курса на метрото" in x for x in self.check(metro)))
        # празник, който отново става работен ден, минава
        sunday = "20261206" if "20261206" in self.offered() else "20261213"
        def back(b):
            b[sunday] = list(b[day])
        self.assertEqual(self.check(back), [])

    def test_new_holidays_pass(self):
        # Градът обявява до три нови почивни дни: работните дни взимат разписанието на неделя.
        days = self.work_days("20261210", 3)
        def holiday(b):
            for d in days:
                b[d] = list(b["20261213"])
        self.assertEqual(self.check(holiday), [])
        more = self.work_days("20261210", 4)
        def holidays(b):
            for d in more:
                b[d] = list(b["20261213"])
        self.assertTrue(any("станали почивни" in x for x in self.check(holidays)))

    def test_a_cut_accepted_once_passes_the_next_day(self):
        days = self.work_days("20261210", 10)
        new = self.damaged(self.scale(days, 0.5, 0.5))
        self.assertTrue(R.guard(new, self.ref))
        self.assertEqual(R.guard(new, self.ref, allow_drop=True), [])
        self.assertEqual(R.guard(copy.deepcopy(new), new), [])   # следващият ден: предишното е приетото

    def test_previous_without_day_counts_is_filled_from_the_snapshot(self):
        keys = ("workDayMetroTrips", "restDayMetroTrips", "byDate")
        prev = {k: v for k, v in self.ref.items() if k not in keys}
        self.assertEqual(R.fill_missing(prev, self.ref), list(keys))
        self.assertEqual(prev["byDate"], self.ref["byDate"])


@unittest.skipUnless(os.path.exists(os.path.join(SNAPSHOT, "core.json")), "няма site/data")
class Content(unittest.TestCase):
    """Дяловете на съдържанието върху копие на снимката, в което е развалено едно нещо
    така, както би го развалил празен или повреден файл на града."""

    @classmethod
    def setUpClass(cls):
        cls.core = R.read_json(os.path.join(SNAPSHOT, "core.json"))
        cls.metro = R.read_json(os.path.join(SNAPSHOT, "metro.json"))

    def stats(self, core=None, metro=None, route=None, departures=(10, 10)):
        with tempfile.TemporaryDirectory() as d:
            shutil.copytree(os.path.join(SNAPSHOT, "route"), os.path.join(d, "route"))
            if route:
                for name in os.listdir(os.path.join(d, "route")):
                    path = os.path.join(d, "route", name)
                    r = R.read_json(path)
                    route(r)
                    dump(path, r)
            return R.content_stats(d, core or self.core, metro or self.metro, departures)

    def failing(self, content):
        return sorted(k for k, least in R.CONTENT_MIN.items() if content[k] < least)

    def test_snapshot_passes(self):
        content, translated = self.stats()
        self.assertEqual(self.failing(content), [])
        self.assertEqual(translated, 153)

    def test_shapes_txt_with_only_its_header(self):
        def no_shapes(r):
            r["shapes"] = {}
        metro = dict(self.metro, shapes={})
        self.assertEqual(self.failing(self.stats(metro=metro, route=no_shapes)[0]), ["metroShapes", "routeShapes", "shapePointsInArea"])

    def test_shapes_cut_to_their_two_ends(self):
        def ends(r):
            r["shapes"] = {k: [v[0], v[-1]] for k, v in r["shapes"].items()}
        metro = copy.deepcopy(self.metro)
        metro["shapes"] = {k: [v[0], v[-1]] for k, v in metro["shapes"].items()}
        content = self.stats(metro=metro, route=ends)[0]
        self.assertEqual(self.failing(content), ["metroShapes", "routeShapes"])
        self.assertLess(content["routeShapes"], 0.2)

    def test_stops_on_one_longitude_or_one_point(self):
        for keys in (("lon",), ("lat",), ("lat", "lon")):
            core = copy.deepcopy(self.core)
            for s in core["stops"]:
                for k in keys:
                    s[k] = 23.3 if k == "lon" else 42.7
            content = self.stats(core=core)[0]
            self.assertIn("stopSpread", self.failing(content), keys)
            self.assertEqual(content["stopSpread"], round(1 / sum(1 for s in core["stops"] if s["routes"]), 4))

    def test_line_colour_equal_to_text_colour(self):
        core = copy.deepcopy(self.core)
        for r in core["routes"]:
            if r["type"] != "metro":
                r["text"] = r["color"]   # бяло на бяло: 203 от 207 линии
        self.assertEqual(self.failing(self.stats(core=core)[0]), ["lineColours"])

    def test_empty_stop_names(self):
        core = copy.deepcopy(self.core)
        for s in core["stops"] + core["stations"] + [e for st in core["stations"] for e in st["entrances"]]:
            s["name"], s["nameEn"] = "", ""
        self.assertEqual(self.failing(self.stats(core=core)[0]),
                         ["entranceNames", "stationNames", "stopNames", "stopNamesEn"])

    def test_empty_codes_and_zero_coordinates(self):
        core = copy.deepcopy(self.core)
        for s in core["stops"]:
            s["code"], s["lat"], s["lon"] = "", 0.0, 0.0
        # нулевите координати отделят и спирките от линиите на картата
        self.assertEqual(self.failing(self.stats(core=core)[0]),
                         ["metroShapes", "routeShapes", "stopCodes", "stopSpread", "stopsInArea"])
        core = copy.deepcopy(self.core)
        for s in core["stations"]:
            s["lat"], s["lon"] = s["lon"], s["lat"]   # разменени колони
        self.assertEqual(self.failing(self.stats(core=core)[0]), ["stationsInArea"])

    def test_empty_headsigns_and_flat_times(self):
        core = copy.deepcopy(self.core)
        for h in core["heads"]:
            h["bg"] = ""
        self.assertEqual(self.failing(self.stats(core=core)[0]), ["headsigns", "metroHeadsigns"])

        def flat(r):
            for p in r["patterns"]:
                p["offs"] = [0] * len(p["offs"])
        metro = copy.deepcopy(self.metro)
        for t in metro["trips"]:
            t[3] = [t[4][0]] * len(t[3])
        self.assertEqual(self.failing(self.stats(metro=metro, route=flat)[0]), ["metroTimes", "patternTimes"])
        self.assertEqual(self.failing(self.stats(departures=(0, 10))[0]), ["departureTimes"])

    def test_line_numbers_and_colours(self):
        core = copy.deepcopy(self.core)
        for r in core["routes"]:
            r["short"] = ""
        self.assertEqual(self.failing(self.stats(core=core)[0]), ["lineNumbers", "metroLines"])
        core = copy.deepcopy(self.core)
        for r in core["routes"]:
            r["color"] = ""
        self.assertEqual(self.failing(self.stats(core=core)[0]), ["lineColours", "metroLines"])
        core = copy.deepcopy(self.core)
        for r in core["routes"]:
            if r["type"] == "metro":
                r["color"] = "EB2227"   # всички линии на метрото в един цвят
        self.assertEqual(self.failing(self.stats(core=core)[0]), ["metroLines"])

    def test_missing_translations_lower_the_count(self):
        import names
        core = copy.deepcopy(self.core)
        for s in core["stops"]:
            s["nameEn"] = names.nice_en(s["name"])
        self.assertLess(self.stats(core=core)[1], 151 - 90)


class Body(io.BytesIO):
    """Отговор на urlopen: тяло и заглавни редове."""

    def __init__(self, data, length=None):
        super().__init__(data)
        self.headers = {} if length is None else {"Content-Length": str(length)}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class Download(unittest.TestCase):
    def test_short_body_is_retried(self):
        # сървърът обявява 100 байта, а връзката се затваря след 7
        calls = []

        def urlopen(req, timeout):
            calls.append(1)
            return Body(b"PK data", 100 if len(calls) == 1 else 7)
        with tempfile.TemporaryDirectory() as d, mock.patch("urllib.request.urlopen", urlopen), redirect() as out:
            R.download("https://example.invalid/static", os.path.join(d, "z"), attempts=2, wait=0)
            with open(os.path.join(d, "z"), "rb") as f:
                self.assertEqual(f.read(), b"PK data")
        self.assertEqual(len(calls), 2)
        self.assertIn("получени 7 от обявените 100 байта", out.getvalue())
        calls.clear()
        with tempfile.TemporaryDirectory() as d, mock.patch("urllib.request.urlopen",
                                                            lambda req, timeout: Body(b"PK", 100)), redirect():
            with self.assertRaisesRegex(R.RefreshError, "получени 2 от обявените 100"):
                R.download("https://example.invalid/static", os.path.join(d, "z"), attempts=2, wait=0)
            self.assertFalse(os.path.exists(os.path.join(d, "z")))

    def test_incomplete_read_is_retried(self):
        calls = []

        def urlopen(req, timeout):
            calls.append(1)
            if len(calls) == 1:
                raise http.client.IncompleteRead(b"x", 100)
            return Body(b"PK data")
        with tempfile.TemporaryDirectory() as d, mock.patch("urllib.request.urlopen", urlopen), redirect():
            R.download("https://example.invalid/static", os.path.join(d, "z"), attempts=2, wait=0)
            with open(os.path.join(d, "z"), "rb") as f:
                self.assertEqual(f.read(), b"PK data")
        self.assertEqual(len(calls), 2)


def make_zip(path, members, extra=None):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name in members:
            if name not in (extra or {}):
                z.writestr(name, "id\n1\n")
        for name, data in (extra or {}).items():
            z.writestr(name, data)


FULL = [n + ".txt" for n in R.REQUIRED]


class Unpack(unittest.TestCase):
    def test_content_hash_ignores_zip_timestamps_and_skips_foreign_names(self):
        with tempfile.TemporaryDirectory() as d:
            make_zip(os.path.join(d, "a.zip"), FULL, {"../evil.txt": "x", "dir/stops.txt": "x", "README.md": "x"})
            h1 = R.unpack(os.path.join(d, "a.zip"), os.path.join(d, "f1"))
            self.assertEqual(sorted(os.listdir(os.path.join(d, "f1"))), sorted(FULL))
            self.assertFalse(os.path.exists(os.path.join(d, "evil.txt")))
            with zipfile.ZipFile(os.path.join(d, "b.zip"), "w") as z:   # други дати, друг ред
                for name in reversed(FULL):
                    z.writestr(zipfile.ZipInfo(name, (2030, 1, 1, 0, 0, 0)), "id\n1\n")
            self.assertEqual(R.unpack(os.path.join(d, "b.zip"), os.path.join(d, "f2")), h1)
            make_zip(os.path.join(d, "c.zip"), FULL[1:], {FULL[0]: "id\n2\n"})
            self.assertNotEqual(R.unpack(os.path.join(d, "c.zip"), os.path.join(d, "f3")), h1)

    def test_rejects_missing_member_truncated_and_non_zip(self):
        with tempfile.TemporaryDirectory() as d:
            make_zip(os.path.join(d, "m.zip"), FULL[:-1])
            with self.assertRaisesRegex(R.RefreshError, "липсват"):
                R.unpack(os.path.join(d, "m.zip"), os.path.join(d, "f"))
            make_zip(os.path.join(d, "ok.zip"), FULL, {"stop_times.txt": os.urandom(200000).hex()})
            with open(os.path.join(d, "ok.zip"), "rb") as f:
                data = f.read()
            with open(os.path.join(d, "t.zip"), "wb") as f:
                f.write(data[: len(data) // 2])
            with self.assertRaises(R.RefreshError):
                R.unpack(os.path.join(d, "t.zip"), os.path.join(d, "f"))
            with open(os.path.join(d, "h.zip"), "w") as f:
                f.write("<html>Just a moment...</html>")
            with self.assertRaisesRegex(R.RefreshError, "не се отваря"):
                R.unpack(os.path.join(d, "h.zip"), os.path.join(d, "f"))
            with zipfile.ZipFile(os.path.join(d, "dup.zip"), "w") as z:
                for name in FULL + ["trips.txt"]:
                    with warnings.catch_warnings():
                        warnings.simplefilter("ignore")
                        z.writestr(name, "id\n1\n")
            with self.assertRaisesRegex(R.RefreshError, "еднакви имена"):
                R.unpack(os.path.join(d, "dup.zip"), os.path.join(d, "f"))

    def test_rejects_corrupted_member(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "c.zip")
            make_zip(p, FULL, {"trips.txt": "trip_id\n" + "x" * 5000})
            with open(p, "rb") as f:
                data = bytearray(f.read())
            with zipfile.ZipFile(p) as z:
                info = z.getinfo("trips.txt")
            start = info.header_offset + 30 + len(info.filename) + len(info.extra)
            data[start + 5] ^= 0xFF   # повреда в компресираните данни; CRC вече не съвпада
            with open(p, "wb") as f:
                f.write(data)
            with self.assertRaisesRegex(R.RefreshError, "trips.txt"):
                R.unpack(p, os.path.join(d, "f"))


class RecordAndPrevious(unittest.TestCase):
    def test_record_is_read_by_build_data(self):
        import build_data
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, "feed"))
            when = datetime.datetime(2026, 12, 1, 2, 47, 5, tzinfo=datetime.timezone.utc)
            R.write_record(os.path.join(d, "static.zip.txt"), "https://x/static", when, "ab", 7, "test")
            self.assertEqual(build_data.fetched_at(os.path.join(d, "feed")), "2026-12-01T02:47:05Z")

    def test_previous_manifest_from_file_and_fallback(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "refresh.json")
            dump(p, {"contentSha256": "c", "commit": "k", "stats": {"trips": 5}})
            prev, where = R.load_previous(p, "20261201")
            self.assertEqual((prev["stats"]["trips"], where), (5, p))
            dump(p, {"something": "else"})
            if os.path.exists(os.path.join(ROOT, "site", "data", "core.json")):
                with redirect():
                    prev, where = R.load_previous(p, "20261201")
                self.assertIn("хранилището", where)
                self.assertGreater(prev["stats"]["trips"], 0)

    @unittest.skipUnless(os.path.exists(os.path.join(ROOT, "site", "data", "core.json")), "няма site/data")
    def test_previous_over_a_dropped_connection_falls_back(self):
        def urlopen(req, timeout):
            raise http.client.RemoteDisconnected("Remote end closed connection without response")
        with mock.patch("urllib.request.urlopen", urlopen), redirect():
            prev, where = R.load_previous("https://example.invalid/data/refresh.json", "20261201")
        self.assertIn("хранилището", where)

    def test_unexpected_error_still_reports_the_stop(self):
        with tempfile.TemporaryDirectory() as d:
            summary = os.path.join(d, "summary")
            with mock.patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": summary, "GITHUB_OUTPUT": os.path.join(d, "o")}), \
                    mock.patch.object(R, "refresh", side_effect=FileNotFoundError("stop")), \
                    mock.patch("sys.stderr", io.StringIO()), redirect() as out:
                rc = R.main([])
            self.assertEqual(rc, 1)
            self.assertIn("ОБНОВЯВАНЕТО СПРЯ: неочаквана грешка: FileNotFoundError", out.getvalue())
            with open(summary, encoding="utf-8") as f:
                self.assertIn("Обновяването спря", f.read())
            with open(os.path.join(d, "o")) as f:
                self.assertEqual(f.read(), "publish=false\n")


class SkipUnchanged(unittest.TestCase):
    """С --skip-unchanged, еднакво съдържание и еднаква версия на кода: нищо не се пише."""

    def test_skip_writes_publish_false_and_touches_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            z = os.path.join(d, "s.zip")
            make_zip(z, FULL)
            content = R.unpack(z, os.path.join(d, "probe"))
            prev = os.path.join(d, "prev.json")
            dump(prev, {"contentSha256": content, "commit": "abc", "stats": dict(GOOD)})
            out, gho = os.path.join(d, "out"), os.path.join(d, "gho")
            os.makedirs(out)
            with open(os.path.join(out, "keep"), "w") as f:
                f.write("old")
            env = os.environ.get("GITHUB_OUTPUT")
            os.environ["GITHUB_OUTPUT"] = gho
            try:
                with redirect():
                    rc = R.main(["--zip", z, "--work", os.path.join(d, "w"), "--out", out, "--previous", prev,
                                 "--commit", "abc", "--skip-unchanged"])
            finally:
                if env is None:
                    del os.environ["GITHUB_OUTPUT"]
                else:
                    os.environ["GITHUB_OUTPUT"] = env
            self.assertEqual(rc, 0)
            with open(gho) as f:
                self.assertEqual(f.read(), "publish=false\n")
            self.assertEqual(os.listdir(out), ["keep"])
            self.assertFalse(os.path.exists(os.path.join(d, "w", "stage")))

    def test_failure_leaves_out_alone(self):
        with tempfile.TemporaryDirectory() as d:
            z = os.path.join(d, "s.zip")
            make_zip(z, FULL)   # пълен по имена, но без колоните, които build_data.py чете
            out = os.path.join(d, "out")
            os.makedirs(out)
            with open(os.path.join(out, "keep"), "w") as f:
                f.write("old")
            with redirect():
                rc = R.main(["--zip", z, "--work", os.path.join(d, "w"), "--out", out,
                             "--previous", os.path.join(d, "none.json")])
            self.assertEqual(rc, 1)
            self.assertEqual(os.listdir(out), ["keep"])


class Workflow(unittest.TestCase):
    """Fixed-form checks of .github/workflows/pages.yml: only the keepalive job
    may write to the repository, and only on the scheduled run."""

    def jobs(self):
        with open(os.path.join(ROOT, ".github", "workflows", "pages.yml"), encoding="utf-8") as f:
            text = f.read()
        self.assertIn("\npermissions: {}\n", text)
        body = text.split("\njobs:\n", 1)[1]
        out, name = {}, None
        for line in body.splitlines():
            if line.startswith("  ") and not line.startswith("   ") and line.rstrip().endswith(":") and not line.lstrip().startswith("#"):
                name = line.strip()[:-1]
                out[name] = []
            elif name:
                out[name].append(line)
        return {k: "\n".join(v) for k, v in out.items()}

    def test_only_keepalive_writes_and_only_on_schedule(self):
        jobs = self.jobs()
        self.assertEqual(set(jobs), {"build", "deploy", "keepalive"})
        for name, body in jobs.items():
            self.assertEqual("contents: write" in body, name == "keepalive", name)
        keep = jobs["keepalive"]
        self.assertIn("if: github.event_name == 'schedule'", keep)
        self.assertIn("timeout-minutes:", keep)
        self.assertIn("--allow-empty", keep)
        self.assertIn('-ge 45 ]', keep)

    def test_tests_do_not_need_the_snapshot_archive(self):
        self.assertIn("if [ -f sources/gtfs-static/static.zip ]; then", self.jobs()["build"])


class redirect:
    """Скрива отпечатаното от refresh.py по време на проверката."""

    def __enter__(self):
        self.old, sys.stdout = sys.stdout, io.StringIO()
        return sys.stdout

    def __exit__(self, *a):
        sys.stdout = self.old


if __name__ == "__main__":
    unittest.main()

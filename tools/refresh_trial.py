"""Повтаряеми опити с pipeline/refresh.py върху архива GTFS Schedule на града.

Употреба (архивът се чете с python3 -I; РАБОТНА е папка извън хранилището):
  python3 -I -B tools/refresh_trial.py chain   АРХИВ РАБОТНА [--from 20261201] [--to 20270531] [--repo ХРАНИЛИЩЕ]
  python3 -I -B tools/refresh_trial.py reissue АРХИВ РАБОТНА [--repo ХРАНИЛИЩЕ]
  python3 -I -B tools/refresh_trial.py damage  АРХИВ РАБОТНА [ИМЕ ...] [--repo ХРАНИЛИЩЕ]

chain    Верига от ежедневни обновявания: за всеки ден от --from до --to началото на
         разписанието в feed_info.txt се мести на този ден, refresh.py се пуска с
         --today този ден и --previous refresh.json от последното успешно обновяване.
         Така началото на периода минава последните дати на версиите на разписанието,
         както става всеки ден при истинския файл на града.
reissue  Същата верига от 01.12. до 15.12.2026 г. върху копие, в което услуги с около
         2500 курса са издадени наново с нови идентификатори за 07.–11.12.2026 г.
         (курсовете по дни не се променят).
damage   Повредени копия и истински промени, всяко с --today 20261201 и --previous
         refresh.json от обновяване с непроменения архив. За всяко копие е записано
         очакването (refused или published); несъвпаденията се отпечатват накрая.

За всяко обновяване се записват изходът и запасите на проверките спрямо праговете в
refresh.py: най-малкото отношение на дата към същата дата преди, най-малкият запас на
датата спрямо по-доброто от двете правила (≥ 1 минава), най-голямото отношение към тавана
на деня, новите почивни дни, най-малкото и най-голямото отношение на броевете в COMPARED
към предишните, най-малкото към базата и най-малкият дял на съдържанието и на
съгласуваността. Резултатът е в РАБОТНА/<опит>/runs.jsonl и в таблицата накрая.
--repo посочва друго копие на кода (например по-стара версия) за сравнение.
"""
import argparse, collections, concurrent.futures, csv, datetime, io, json, os, shutil, subprocess, sys, zipfile, zlib

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# ------------------------------------------------------------------ архив
class Feed:
    """Членовете на архива като байтове и помощни функции за промени, които връщат
    {име: нови байтове}."""

    def __init__(self, path):
        with zipfile.ZipFile(path) as z:
            self.raw = {i.filename: z.read(i) for i in z.infolist()}
        self._cache = {}

    def table(self, name):
        if name not in self._cache:
            r = list(csv.reader(io.StringIO(self.raw[name].decode("utf-8-sig"))))
            self._cache[name] = (r[0], r[1:])
        h, b = self._cache[name]
        return h, [list(x) for x in b]

    @staticmethod
    def out(head, body):
        s = io.StringIO()
        w = csv.writer(s, lineterminator="\n")
        w.writerow(head)
        w.writerows(body)
        return s.getvalue().encode("utf-8")

    def write(self, path, changes=None):
        changes = changes or {}
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
            for n, data in self.raw.items():
                if changes.get(n, data) is not None:
                    z.writestr(n, changes.get(n, data))

    # --- изведени таблици
    def service_dates(self):
        h, b = self.table("calendar_dates.txt")
        s, d, e = h.index("service_id"), h.index("date"), h.index("exception_type")
        out = collections.defaultdict(set)
        for r in b:
            if r[e] == "1":
                out[r[s]].add(r[d])
        return out

    def metro_routes(self):
        h, b = self.table("routes.txt")
        return {r[h.index("route_id")] for r in b if r[h.index("route_type")] == "1"}

    def trips_per_service(self, metro=None):
        h, b = self.table("trips.txt")
        sv, rid = h.index("service_id"), h.index("route_id")
        m = self.metro_routes()
        return collections.Counter(r[sv] for r in b if metro is None or (r[rid] in m) == metro)

    def services_on(self, date):
        return {s for s, ds in self.service_dates().items() if date in ds}

    def trips_on(self, date, metro=None):
        tc = self.trips_per_service(metro)
        return sum(tc[s] for s in self.services_on(date))


def plus(d, n):
    x = datetime.date(int(d[:4]), int(d[4:6]), int(d[6:])) + datetime.timedelta(days=n)
    return x.strftime("%Y%m%d")


def days_between(a, b):
    out, d = [], a
    while d <= b:
        out.append(d)
        d = plus(d, 1)
    return out


def set_start(feed, start):
    h, b = feed.table("feed_info.txt")
    b[0][h.index("feed_start_date")] = start
    return {"feed_info.txt": feed.out(h, b)}


# ------------------------------------------------------------------ обновяване и запаси
def load_refresh(repo):
    sys.path.insert(0, os.path.join(repo, "pipeline"))
    import refresh
    return refresh


def run_refresh(repo, zip_path, today, out, work, previous=None):
    cmd = [sys.executable, "-I", "-B", os.path.join(repo, "pipeline", "refresh.py"), "--zip", zip_path,
           "--today", today, "--out", out, "--work", work]
    if previous:
        cmd += ["--previous", previous]
    p = subprocess.run(cmd, capture_output=True, text=True, cwd=os.path.dirname(work))
    text = p.stdout + p.stderr
    why = ""
    if "ОБНОВЯВАНЕТО СПРЯ:" in text:
        why = text.split("ОБНОВЯВАНЕТО СПРЯ:", 1)[1].split("Публикуваният сайт")[0].strip()
    elif p.returncode:
        why = text.strip().splitlines()[-1] if text.strip() else "?"
    return p.returncode, why, text


def margins(R, new, prev, base):
    """Запасите на проверките за новите броеве спрямо предишните и базата."""
    m = {}
    days = R.offered_dates(new.get("feedStart"), new.get("feedEnd"), new["today"])
    by, ref = new.get("byDate") or {}, prev.get("byDate") or {}
    rest_days = set()
    for col, name, wk, rk in ((0, "курсове", "workDayTrips", "restDayTrips"),
                              (1, "метро", "workDayMetroTrips", "restDayMetroTrips")):
        work, rest = prev.get(wk) or 0, prev.get(rk) or 0
        same, passing, top, new_rest = [], [], [], []
        for d in days:
            if d not in by:
                continue
            x, before = by[d][col], (ref.get(d) or [None, None])[col]
            if before:
                same.append((x / before, d))
            passing.append((max(x / before / R.DAY_MIN_RATIO if before else 0,
                                x / (R.DAY_FLOOR * rest) if rest else 0), d))
            t = max(before or 0, work)
            if t:
                top.append((x / t, d))
            if (before is not None and x < R.DAY_MIN_RATIO * before and work and before >= R.DAY_FLOOR * work
                    and x <= R.REST_LEVEL_TOP * rest):
                new_rest.append(d)
        if same:
            m["%s: дата/преди, най-малко" % name] = min(same)
        if passing:
            m["%s: запас на датата (≥1 минава), най-малко" % name] = min(passing)
        if top:
            m["%s: дата/основа на тавана (спира над %s), най-много" % (name, R.DAY_MAX_RATIO)] = max(top)
        m["%s: нови почивни дни" % name] = (len(new_rest), ",".join(new_rest[:3]))
        rest_days |= set(new_rest)
    ratios = [(new[k] / prev[k], k) for k in R.COMPARED if isinstance(prev.get(k), (int, float)) and prev[k]]
    if ratios:
        m["COMPARED: ново/предишно, най-малко"] = min(ratios)
        m["COMPARED: ново/предишно, най-много"] = max(ratios)
    bratios = [(new[k] / base[k], k) for k in R.COMPARED if isinstance(base.get(k), (int, float)) and base[k]]
    if bratios:
        m["COMPARED: ново/база, най-малко"] = min(bratios)
    for field, limits in (("content", R.CONTENT_MIN), ("integrity", getattr(R, "INTEGRITY_MIN", {}))):
        shares = new.get(field) or {}
        diffs = [(shares[k] - least, k) for k, least in limits.items() if isinstance(shares.get(k), (int, float))]
        if diffs:
            m["%s: дял − праг, най-малко" % field] = min(diffs)
    old_trips = prev.get("trips")
    if old_trips:
        m["trips за целия файл: ново/предишно (не се сравнява)"] = (new["trips"] / old_trips, "trips")
    return m


def record(path, row):
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


def summarize(rows):
    """Таблица: брой обновявания, изходи и крайните стойности на всеки запас."""
    codes = collections.Counter(r["exit"] for r in rows)
    print("\nобновявания: %d; изходи: %s" % (len(rows), ", ".join("%s × %d" % kv for kv in sorted(codes.items()))))
    keys = []
    for r in rows:
        for k in r.get("margins", {}):
            if k not in keys:
                keys.append(k)
    print("| запас | крайна стойност | при обновяване | за |")
    print("|---|---|---|---|")
    for k in keys:
        vals = [(r["margins"][k], r["date"]) for r in rows if k in r.get("margins", {})]
        biggest = "най-много" in k or "нови почивни" in k
        (v, what), date = (max if biggest else min)(vals, key=lambda x: x[0][0])
        print("| %s | %s | %s | %s |" % (k, round(v, 4) if isinstance(v, float) else v, date, what))
    for r in rows:
        if r["exit"]:
            print("спря %s: %s" % (r["date"], r["why"].replace("\n", " ")[:400]))


def chain(R, repo, feed, work, first, last, changes=None, name="chain"):
    d = os.path.join(work, name)
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    log = os.path.join(d, "runs.jsonl")
    prev_file, rows = None, []
    snap = R.snapshot_stats(first)
    prev, base = snap, R.choose_baseline({}, snap)[0]
    for day in days_between(first, last):
        z = os.path.join(d, "day.zip")
        feed.write(z, dict(changes or {}, **set_start(feed, day)))
        rc, why, text = run_refresh(repo, z, day, os.path.join(d, "site"), os.path.join(d, "work"), prev_file)
        row = {"date": day, "exit": rc, "why": why}
        if rc == 0:
            man = R.read_json(os.path.join(d, "site", "data", "refresh.json"))
            if prev_file is None:
                prev = R.snapshot_stats(day)
            row["margins"] = margins(R, man["stats"], prev, base)
            shutil.copyfile(os.path.join(d, "site", "data", "refresh.json"), os.path.join(d, "prev.json"))
            prev_file, prev, base = os.path.join(d, "prev.json"), man["stats"], man["baseline"]
        else:
            with open(os.path.join(d, "run-%s.log" % day), "w", encoding="utf-8") as f:
                f.write(text)
        record(log, row)
        rows.append(row)
        print("%s изход %d %s" % (day, rc, why.replace("\n", " ")[:200]), flush=True)
    summarize(rows)
    return rows


# ------------------------------------------------------------------ наново издадени услуги
def reissue_changes(feed, days=("20261207", "20261208", "20261209", "20261210", "20261211"), limit=2500):
    """Услуги без метро, активни във всички days, с общо около limit курса, получават нови
    идентификатори (…-T) за тези дни; старите губят тези дати. Курсовете по дни остават."""
    metro_sv = set(feed.trips_per_service(metro=True))
    tc = feed.trips_per_service()
    on = feed.service_dates()
    pick, acc = set(), 0
    for s in sorted(tc):
        if s not in metro_sv and all(d in on[s] for d in days) and acc < limit:
            pick.add(s)
            acc += tc[s]
    hc, rc = feed.table("calendar_dates.txt")
    cs, cd, ce = hc.index("service_id"), hc.index("date"), hc.index("exception_type")
    cal = [x for x in rc if not (x[cs] in pick and x[cd] in days)]
    for s in sorted(pick):
        for d in days:
            y = [""] * len(hc)
            y[cs], y[cd], y[ce] = s + "-T", d, "1"
            cal.append(y)
    ht, rt = feed.table("trips.txt")
    sv, tid = ht.index("service_id"), ht.index("trip_id")
    copies = {}
    for x in list(rt):
        if x[sv] in pick:
            y = list(x)
            y[sv] += "-T"
            y[tid] += "-T"
            copies[x[tid]] = y[tid]
            rt.append(y)
    hs, rs = feed.table("stop_times.txt")
    st = hs.index("trip_id")
    rs += [[copies[x[st]] if i == st else v for i, v in enumerate(x)] for x in rs if x[st] in copies]
    print("наново издадени: %d услуги, %d курса за %s–%s" % (len(pick), acc, days[0], days[-1]), flush=True)
    return {"calendar_dates.txt": feed.out(hc, cal), "trips.txt": feed.out(ht, rt), "stop_times.txt": feed.out(hs, rs)}


# ------------------------------------------------------------------ повреди и истински промени
TODAY = "20261201"


def damage_cases(feed):
    """[(име, очакване, функция → {член: байтове} или ("raw", байтове))]."""
    def setcol(name, col, fn, every=1, where=None):
        h, b = feed.table(name)
        k = h.index(col)
        rows = [r for r in b if where is None or where(dict(zip(h, r)))]
        for i, r in enumerate(rows):
            if i % every == 0:
                r[k] = fn(r)
        return {name: feed.out(h, b)}

    # спирка на наземния транспорт: не е станция, изход или перон на метрото
    ground_stop = lambda r: r["location_type"] in ("", "0") and not r["parent_station"]

    def header_only(name):
        h, _ = feed.table(name)
        return {name: feed.out(h, [])}

    def keep(name, pred):
        h, b = feed.table(name)
        return {name: feed.out(h, [r for r in b if pred(dict(zip(h, r)))])}

    def head_bytes(name, frac):
        data = feed.raw[name]
        return {name: data[:data.rfind(b"\n", 0, int(len(data) * frac)) + 1]}

    def stable(s, n):
        return zlib.crc32(s.encode()) % 100 < n

    def calendar(edit):
        h, b = feed.table("calendar_dates.txt")
        return {"calendar_dates.txt": feed.out(h, edit(h, b))}

    def replace_services(dates, source, metro_only=False):
        """Услугите на dates стават услугите на датата source (всички или само на метрото)."""
        msv = set(feed.trips_per_service(metro=True))
        src = sorted(s for s in feed.services_on(source) if not metro_only or s in msv)

        def edit(h, b):
            s, d, e = h.index("service_id"), h.index("date"), h.index("exception_type")
            out = [r for r in b if not (r[d] in dates and (not metro_only or r[s] in msv))]
            for day in dates:
                for sv in src:
                    y = [""] * len(h)
                    y[s], y[d], y[e] = sv, day, "1"
                    out.append(y)
            return out
        return calendar(edit)

    def work_days(first, n, last="20270301"):
        level = 0.9 * feed.trips_on("20261202")
        return [d for d in days_between(first, last) if feed.trips_on(d) >= level][:n]

    def reduce_days(dates, share, metro=False):
        """На dates отпадат услуги (без метро), докато курсовете паднат с около share;
        услугите остават в другите си дати, затова файловете остават съгласувани."""
        tc = feed.trips_per_service()
        msv = set(feed.trips_per_service(metro=True))
        total = feed.trips_on(dates[0])
        drop, acc = set(), 0
        for s in sorted(feed.services_on(dates[0])):
            if s not in msv and acc + tc[s] <= share * total:
                drop.add(s)
                acc += tc[s]

        def edit(h, b):
            s, d = h.index("service_id"), h.index("date")
            return [r for r in b if not (r[s] in drop and r[d] in dates)]
        return calendar(edit)

    def drop_route(route_short):
        hr, br = feed.table("routes.txt")
        rid = {r[hr.index("route_id")] for r in br if r[hr.index("route_short_name")] == route_short
               and r[hr.index("route_type")] == "3"}
        ht, bt = feed.table("trips.txt")
        gone = {r[ht.index("trip_id")] for r in bt if r[ht.index("route_id")] in rid}
        out = keep("trips.txt", lambda r: r["trip_id"] not in gone)
        out.update(keep("stop_times.txt", lambda r: r["trip_id"] not in gone))
        return out

    def renumber_route(route_short, new_short):
        hr, br = feed.table("routes.txt")
        i, n = hr.index("route_id"), hr.index("route_short_name")
        old = [r for r in br if r[n] == route_short and r[hr.index("route_type")] == "3"][0]
        new = list(old)
        new[i], new[n] = old[i] + "-NEW", new_short
        ht, bt = feed.table("trips.txt")
        for r in bt:
            if r[ht.index("route_id")] == old[i]:
                r[ht.index("route_id")] = new[i]
        return {"routes.txt": feed.out(hr, br + [new]), "trips.txt": feed.out(ht, bt)}

    def add_copy_of_day(date):
        """Всички курсове на date още веднъж, с нови идентификатори и нова услуга само за тази дата."""
        on = feed.services_on(date)
        ht, bt = feed.table("trips.txt")
        sv, tid = ht.index("service_id"), ht.index("trip_id")
        copies = {r[tid]: r[tid] + "-D" for r in bt if r[sv] in on}
        bt += [[r[tid] + "-D" if j == tid else ("DUP" if j == sv else v) for j, v in enumerate(r)]
               for r in bt if r[tid] in copies]
        hs, bs = feed.table("stop_times.txt")
        st = hs.index("trip_id")
        bs += [[copies[r[st]] if j == st else v for j, v in enumerate(r)] for r in bs if r[st] in copies]
        hc, bc = feed.table("calendar_dates.txt")
        y = [""] * len(hc)
        y[hc.index("service_id")], y[hc.index("date")], y[hc.index("exception_type")] = "DUP", date, "1"
        return {"trips.txt": feed.out(ht, bt), "stop_times.txt": feed.out(hs, bs), "calendar_dates.txt": feed.out(hc, bc + [y])}

    def feed_dates(start=None, end=None):
        h, b = feed.table("feed_info.txt")
        if start:
            b[0][h.index("feed_start_date")] = start
        if end:
            b[0][h.index("feed_end_date")] = end
        return {"feed_info.txt": feed.out(h, b)}

    def metro_same_colour():
        h, b = feed.table("routes.txt")
        for r in b:
            if r[h.index("route_type")] == "1":
                r[h.index("route_color")], r[h.index("route_text_color")] = "FFFFFF", "000000"
        return {"routes.txt": feed.out(h, b)}

    def white_on_white():
        h, b = feed.table("routes.txt")
        for r in b:
            if r[h.index("route_type")] != "1":
                r[h.index("route_color")] = r[h.index("route_text_color")] = "FFFFFF"
        return {"routes.txt": feed.out(h, b)}

    def shapes_two_points():
        h, b = feed.table("shapes.txt")
        seen = collections.Counter()
        out = []
        for r in b:
            if seen[r[0]] < 2:
                out.append(r)
            seen[r[0]] += 1
        return {"shapes.txt": feed.out(h, out)}

    def times_constant():
        h, b = feed.table("stop_times.txt")
        ia, idp, it = h.index("arrival_time"), h.index("departure_time"), h.index("trip_id")
        first = {}
        for r in b:
            r[ia] = r[idp] = first.setdefault(r[it], r[idp])
        return {"stop_times.txt": feed.out(h, b)}

    def shift30(r, h):
        t = r[h]
        return "%02d%s" % (int(t[:2]) + 30, t[2:]) if t else t

    def swap_lat_lon():
        h, b = feed.table("stops.txt")
        la, lo = h.index("stop_lat"), h.index("stop_lon")
        for r in b:
            r[la], r[lo] = r[lo], r[la]
        return {"stops.txt": feed.out(h, b)}

    def raw_zip_half():
        data = open(ARCHIVE, "rb").read()
        return ("raw", data[: len(data) // 2])

    metro = feed.metro_routes()
    one_in_40 = lambda h, b: [r for i, r in enumerate(b) if r[h.index("date")] != TODAY or i % 40 == 0]
    dec_work = [d for d in days_between(TODAY, "20261231") if feed.trips_on(d, metro=True) >= 1200]
    st_h = feed.table("stop_times.txt")[0]
    dep = st_h.index("departure_time")
    return [
        # --- истински промени и допустими пропуски: трябва да се публикуват
        ("unchanged", "published", lambda: {}),
        ("three_new_holidays", "published", lambda: replace_services(work_days("20261208", 3), "20261206")),
        ("reduced_timetable_80pc_21dec_to_8jan", "published",
         lambda: reduce_days([d for d in days_between("20261221", "20270108") if d in set(work_days("20261221", 30))], 0.2)),
        ("reduced_timetable_85pc_february", "published",
         lambda: reduce_days(work_days("20270201", 20, "20270228"), 0.15)),
        ("metro_one_day_80pc", "published",
         lambda: reduce_metro(feed, work_days("20261210", 1), 0.8, calendar)),
        ("bus_line_suspended", "published", lambda: drop_route("10")),
        ("bus_line_renumbered", "published", lambda: renumber_route("10", "110")),
        ("ground_stop_names_empty_every_200th", "published",
         lambda: setcol("stops.txt", "stop_name", lambda r: "", 200, ground_stop)),
        ("calendar_dates_after_june_removed", "published",
         lambda: calendar(lambda h, b: [r for r in b if r[h.index("date")] <= "20270630"])),
        # --- повреди: трябва да спрат
        ("today_1_row_in_40", "refused", lambda: calendar(one_in_40)),
        ("dates_2_to_15_dec_removed", "refused",
         lambda: calendar(lambda h, b: [r for r in b if not ("20261202" <= r[h.index("date")] <= "20261215")])),
        ("one_date_removed", "refused", lambda: calendar(lambda h, b: [r for r in b if r[h.index("date")] != "20270115"])),
        ("christmas_dates_removed", "refused",
         lambda: calendar(lambda h, b: [r for r in b if not ("20261224" <= r[h.index("date")] <= "20261226")])),
        ("half_of_a_day", "refused", lambda: reduce_days(["20261210"], 0.5)),
        ("whole_calendar_1_in_2", "refused", lambda: calendar(lambda h, b: b[::2])),
        ("no_metro_on_a_day", "refused", lambda: reduce_metro(feed, ["20261222"], 0.0, calendar)),
        ("four_new_holidays", "refused", lambda: replace_services(work_days("20261208", 4), "20261206")),
        ("metro_december_work_days_at_sunday_level", "refused",
         lambda: replace_services(dec_work, "20261206", metro_only=True)),
        ("sunday_services_added_to_a_work_day", "refused",
         lambda: calendar(lambda h, b: b + [[x if j != h.index("date") else "20261216" for j, x in enumerate(r)]
                                            for r in b if r[h.index("date")] == "20261220"])),
        ("one_day_trips_doubled", "refused", lambda: add_copy_of_day("20261216")),
        ("stop_times_tail_3pc_cut", "refused", lambda: head_bytes("stop_times.txt", 0.97)),
        ("stop_times_tail_half_pc_cut", "refused", lambda: head_bytes("stop_times.txt", 0.995)),
        ("stop_times_first_half", "refused", lambda: head_bytes("stop_times.txt", 0.5)),
        ("trips_tail_3pc_cut", "refused", lambda: head_bytes("trips.txt", 0.97)),
        ("calendar_dates_tail_3pc_cut", "refused", lambda: head_bytes("calendar_dates.txt", 0.97)),
        ("stops_tail_3pc_cut", "refused", lambda: head_bytes("stops.txt", 0.97)),
        ("trips_3pc_removed", "refused", lambda: keep("trips.txt", lambda r: not stable(r["trip_id"], 3))),
        ("trips_10pc_removed", "refused", lambda: keep("trips.txt", lambda r: not stable(r["trip_id"], 10))),
        ("metro_trips_removed", "refused", lambda: keep("trips.txt", lambda r: r["route_id"] not in metro)),
        ("feed_end_moved_to_15_dec", "refused", lambda: feed_dates(end="20261215")),
        ("feed_ended_yesterday", "refused", lambda: feed_dates("20251129", "20261130")),
        ("feed_starts_tomorrow", "refused", lambda: feed_dates(start="20261202")),
        ("shapes_header_only", "refused", lambda: header_only("shapes.txt")),
        ("shapes_zero_latitude", "refused", lambda: setcol("shapes.txt", "shape_pt_lat", lambda r: "0.0")),
        ("shapes_two_points_each", "refused", shapes_two_points),
        ("shapes_first_half", "refused", lambda: head_bytes("shapes.txt", 0.5)),
        ("stop_names_empty", "refused", lambda: setcol("stops.txt", "stop_name", lambda r: "")),
        ("stop_names_empty_every_20th", "refused", lambda: setcol("stops.txt", "stop_name", lambda r: "", 20)),
        # всеки 200-тен ред на stops.txt засяга и станции и изходи на метрото, а те трябва
        # да имат име без изключение (stationNames и entranceNames в CONTENT_MIN)
        ("stop_names_empty_every_200th", "refused", lambda: setcol("stops.txt", "stop_name", lambda r: "", 200)),
        ("stop_names_question_marks", "refused", lambda: setcol("stops.txt", "stop_name", lambda r: "?????")),
        ("stop_names_latin_only", "refused", lambda: setcol("stops.txt", "stop_name", lambda r: "STOP")),
        ("stop_codes_empty", "refused", lambda: setcol("stops.txt", "stop_code", lambda r: "")),
        ("stops_lat_lon_swapped", "refused", swap_lat_lon),
        ("stops_latitude_zero", "refused", lambda: setcol("stops.txt", "stop_lat", lambda r: "0.0")),
        ("stops_one_longitude", "refused", lambda: setcol("stops.txt", "stop_lon", lambda r: "23.32")),
        ("stops_header_only", "refused", lambda: header_only("stops.txt")),
        ("headsigns_empty", "refused", lambda: setcol("trips.txt", "trip_headsign", lambda r: "")),
        ("departure_times_empty", "refused", lambda: setcol("stop_times.txt", "departure_time", lambda r: "")),
        ("times_constant_per_trip", "refused", times_constant),
        ("departure_times_plus_30h", "refused", lambda: setcol("stop_times.txt", "departure_time", lambda r: shift30(r, dep))),
        ("stop_times_header_only", "refused", lambda: header_only("stop_times.txt")),
        ("calendar_dates_header_only", "refused", lambda: header_only("calendar_dates.txt")),
        ("translations_header_only", "refused", lambda: header_only("translations.txt")),
        ("translations_first_half", "refused", lambda: head_bytes("translations.txt", 0.5)),
        ("route_numbers_empty", "refused", lambda: setcol("routes.txt", "route_short_name", lambda r: "")),
        ("route_colours_empty", "refused", lambda: setcol("routes.txt", "route_color", lambda r: "")),
        ("route_text_colours_empty", "refused", lambda: setcol("routes.txt", "route_text_color", lambda r: "")),
        ("route_colours_white_on_white", "refused", white_on_white),
        ("metro_lines_same_colour", "refused", metro_same_colour),
        ("stop_times_member_missing", "refused", lambda: {"stop_times.txt": None}),
        ("archive_first_half_of_bytes", "refused", raw_zip_half),
        ("html_page_instead_of_archive", "refused", lambda: ("raw", b"<html><body>Just a moment...</body></html>")),
    ]


def reduce_metro(feed, dates, share, calendar):
    """На dates услугите на метрото отпадат, докато курсовете на метрото станат около share
    от предишните (0 = без метро)."""
    tc = feed.trips_per_service(metro=True)
    msv = sorted(s for s in feed.services_on(dates[0]) if tc[s])
    total = sum(tc[s] for s in msv)
    drop, acc = set(), 0
    for s in msv:
        if acc + tc[s] <= (1 - share) * total + 1e-9:
            drop.add(s)
            acc += tc[s]
    if share == 0:
        drop = set(msv)

    def edit(h, b):
        s, d = h.index("service_id"), h.index("date")
        return [r for r in b if not (r[s] in drop and r[d] in dates)]
    return calendar(edit)


def damage(R, repo, feed, work, only):
    d = os.path.join(work, "damage")
    os.makedirs(d, exist_ok=True)
    good = os.path.join(d, "good")
    shutil.rmtree(good, ignore_errors=True)
    os.makedirs(good)
    z = os.path.join(good, "a.zip")
    feed.write(z)
    rc, why, _ = run_refresh(repo, z, TODAY, os.path.join(good, "site"), os.path.join(good, "work"))
    if rc:
        sys.exit("обновяването с непроменения архив спря: " + why)
    prev_file = os.path.join(good, "refresh.json")
    shutil.copyfile(os.path.join(good, "site", "data", "refresh.json"), prev_file)
    shutil.rmtree(os.path.join(good, "site"), ignore_errors=True)
    shutil.rmtree(os.path.join(good, "work"), ignore_errors=True)
    man = R.read_json(prev_file)
    cases = [c for c in damage_cases(feed) if not only or c[0] in only]

    def one(case):
        name, expect, fn = case
        cd = os.path.join(d, name)
        shutil.rmtree(cd, ignore_errors=True)
        os.makedirs(cd)
        zp = os.path.join(cd, "d.zip")
        ch = fn()
        if isinstance(ch, tuple):
            with open(zp, "wb") as f:
                f.write(ch[1])
        else:
            feed.write(zp, ch)
        rc, why, text = run_refresh(repo, zp, TODAY, os.path.join(cd, "site"), os.path.join(cd, "work"), prev_file)
        row = {"date": name, "expect": expect, "exit": rc, "why": why}
        if rc == 0:
            new = R.read_json(os.path.join(cd, "site", "data", "refresh.json"))
            row["margins"] = margins(R, new["stats"], man["stats"], man["baseline"])
        with open(os.path.join(cd, "log.txt"), "w", encoding="utf-8") as f:
            f.write(text)
        for sub in ("site", "work", "d.zip"):
            p = os.path.join(cd, sub)
            shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else (os.remove(p) if os.path.exists(p) else None)
        return row

    rows = []
    with concurrent.futures.ThreadPoolExecutor(4) as ex:
        for row in ex.map(one, cases):
            got = "published" if row["exit"] == 0 else "refused"
            row["ok"] = got == row["expect"]
            rows.append(row)
            record(os.path.join(d, "runs.jsonl"), row)
            first = row["why"].replace("\n", " ")[:230]
            print("%-45s очаквано %-9s получено %-9s %s %s" % (row["date"], row["expect"], got,
                                                                "" if row["ok"] else "НЕСЪВПАДЕНИЕ", first), flush=True)
    bad = [r for r in rows if not r["ok"]]
    print("\nслучаи: %d; съвпадат с очакването: %d; несъвпадения: %s" % (
        len(rows), len(rows) - len(bad), ", ".join(r["date"] for r in bad) or "няма"))
    return rows


ARCHIVE = None


def main(argv=None):
    global ARCHIVE
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("trial", choices=("chain", "reissue", "damage"))
    p.add_argument("archive")
    p.add_argument("work")
    p.add_argument("names", nargs="*")
    p.add_argument("--from", dest="first", default="20261201")
    p.add_argument("--to", dest="last", default="20270531")
    p.add_argument("--repo", default=HERE)
    a = p.parse_args(argv)
    ARCHIVE = os.path.abspath(a.archive)
    work, repo = os.path.abspath(a.work), os.path.abspath(a.repo)
    if work.startswith(repo + os.sep):
        sys.exit("работната папка трябва да е извън хранилището")
    os.makedirs(work, exist_ok=True)
    R = load_refresh(repo)
    feed = Feed(ARCHIVE)
    if a.trial == "chain":
        rows = chain(R, repo, feed, work, a.first, a.last)
    elif a.trial == "reissue":
        rows = chain(R, repo, feed, work, "20261201", "20261215", reissue_changes(feed), "reissue")
    else:
        rows = damage(R, repo, feed, work, set(a.names))
        return 0 if all(r["ok"] for r in rows) else 1
    return 0 if all(r["exit"] == 0 for r in rows) else 1


if __name__ == "__main__":
    sys.exit(main())

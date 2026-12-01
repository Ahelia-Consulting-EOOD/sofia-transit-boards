"""Превръща GTFS Schedule на София в статични файлове за сайта.

Употреба: python3 -I pipeline/build_data.py <feed_dir> <site_data_dir>

Изход:
  core.json      маршрути, спирки, станции, дати, тип на всеки ден, крайни спирки
  services.json  за всяка услуга: в кои дати е активна (шестнадесетичен битов низ)
  stop/<id>.json тръгванията от спирката, групирани по линия, посока и услуга
  route/<id>.json последователностите от спирки на линията и геометрията им
  metro.json     всички курсове на метрото със секунди на всяка станция
"""
import collections, csv, datetime, json, os, shutil, statistics, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import names  # noqa: E402
import council  # noqa: E402
from names import nice, nice_en  # noqa: E402

TYPE = {"0": "tram", "1": "metro", "3": "bus", "11": "trolley"}
# Излетните автобусни линии (X43 до Банкя и X50 до Врана) се отличават в данните на
# града само по цвета си: route_type е 3 като на всеки автобус, route_desc е празно, а
# X1, X9 и X10 също започват с X, но са в червения цвят на автобусите. Отговор 12 на
# Гергин Борисов от 1 декември 2026 г. ги иска в тъмнозелено.
EXCURSION_COLOR = "006838"


def rows(feed, name):
    with open(os.path.join(feed, name + ".txt"), encoding="utf-8-sig") as f:
        yield from csv.DictReader(f)


def secs(t):
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def dump(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def fetched_at(feed, record=None):
    """Моментът на изтегляне на фийда според записа до архива (UTC, ISO 8601), или None.

    Записът е sources/gtfs-static/static.zip.txt, т.е. ../static.zip.txt спрямо папката
    на разархивирания фийд. Датата не се измисля: без запис или без ред „Fetched:“ във
    вид YYYY-MM-DDTHH:MM:SSZ полето липсва и сайтът казва, че датата не е записана.
    """
    record = record or os.path.join(os.path.dirname(os.path.abspath(feed)), "static.zip.txt")
    try:
        with open(record, encoding="utf-8") as f:
            for line in f:
                if line.startswith("Fetched:"):
                    value = line.split(":", 1)[1].strip()
                    datetime.datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ")
                    return value
    except (OSError, ValueError):
        return None
    return None


def share(ok, total):
    return round(ok / total, 4) if total else 0.0


def decimate(pts, step=0.00012):
    """Пропуска точки, които са на по-малко от около 10 м от предишната запазена."""
    out = [pts[0]]
    for p in pts[1:-1]:
        if abs(p[0] - out[-1][0]) + abs(p[1] - out[-1][1]) >= step:
            out.append(p)
    if len(pts) > 1:
        out.append(pts[-1])
    return out


def weekday(d):
    return datetime.date(int(d[:4]), int(d[4:6]), int(d[6:])).weekday()


def feed_dates(feed_start, feed_end, active):
    """Датите, които избирачът на ден предлага: всеки ден от периода на валидност в
    feed_info.txt, в който има поне една активна услуга. Датите извън периода (в
    разписанието има и стари дати от 2024–2025 г. с по 32 курса) не се предлагат."""
    return sorted(d for d in active if feed_start <= d <= feed_end)


def classify_days(dates, trips_per_date):
    """Работен или почивен ден според броя курсове в самите данни.

    Денят е почивен, когато броят на курсовете му е по-близо до типичната неделя
    (медианата на неделите), отколкото до типичния вторник–четвъртък (медианата им).
    Медианите се смятат само върху подадените дати, затова трябва да се подават само
    датите от периода на валидност. Делниците не се приемат за работни и съботите не се
    приемат за почивни по подразбиране: празниците и работните съботи се разпознават
    от броя курсове, без списък с празници.
    """
    mid = [trips_per_date[d] for d in dates if weekday(d) in (1, 2, 3)]
    sun = [trips_per_date[d] for d in dates if weekday(d) == 6]
    work, rest = statistics.median(mid), statistics.median(sun)
    return {d: "rest" if abs(trips_per_date[d] - rest) < abs(trips_per_date[d] - work) else "work"
            for d in dates}


def build(feed, out):
    tr = {}
    for r in rows(feed, "translations"):
        if r["language"] == "en":
            tr[(r["table_name"], r["field_name"], r["field_value"])] = r["translation"]
    en = lambda table, field, v: nice_en(nice(v), tr.get((table, field, v), ""))

    # речникът за главните и малките букви се учи от имената, писани от човек
    raw_stops = list(rows(feed, "stops"))
    raw_trips = list(rows(feed, "trips"))
    raw_routes = list(rows(feed, "routes"))
    names.learn([s["stop_name"] for s in raw_stops] + [t["trip_headsign"] for t in raw_trips]
                + [r["route_long_name"] for r in raw_routes])

    routes, ridx = [], {}
    for r in raw_routes:
        ridx[r["route_id"]] = len(routes)
        short = r["route_short_name"]
        routes.append({"id": r["route_id"], "short": short, "long": nice(r["route_long_name"]),
                       "longEn": en("routes", "route_long_name", r["route_long_name"]),
                       "type": TYPE.get(r["route_type"], "bus"), "night": short.upper().startswith("N"),
                       "excursion": r["route_type"] == "3" and r["route_color"].upper() == EXCURSION_COLOR,
                       "color": r["route_color"], "text": r["route_text_color"]})

    stops, sidx, stations = [], {}, {}
    for s in raw_stops:
        if s["location_type"] == "1":
            stations[s["stop_id"]] = {"id": s["stop_id"], "name": nice(s["stop_name"]),
                                      "nameEn": en("stops", "stop_name", s["stop_name"]),
                                      "lat": round(float(s["stop_lat"]), 6), "lon": round(float(s["stop_lon"]), 6),
                                      "platforms": [], "entrances": []}
    for s in raw_stops:
        lt, parent = s["location_type"], s["parent_station"]
        if lt == "2" and parent in stations:
            stations[parent]["entrances"].append({"id": s["stop_id"], "name": nice(s["stop_name"]),
                                                  "nameEn": en("stops", "stop_name", s["stop_name"]),
                                                  "lat": round(float(s["stop_lat"]), 6),
                                                  "lon": round(float(s["stop_lon"]), 6)})
        if lt not in ("", "0"):
            continue
        sidx[s["stop_id"]] = len(stops)
        if parent in stations:
            stations[parent]["platforms"].append(s["stop_id"])
        stops.append({"id": s["stop_id"], "code": s["stop_code"], "name": nice(s["stop_name"]),
                      "nameEn": en("stops", "stop_name", s["stop_name"]),
                      "lat": round(float(s["stop_lat"]), 6), "lon": round(float(s["stop_lon"]), 6),
                      "station": parent if parent in stations else "", "routes": []})

    svc_dates = collections.defaultdict(set)
    cal_services = set()   # всички услуги, които calendar_dates.txt назовава
    for r in rows(feed, "calendar_dates"):
        cal_services.add(r["service_id"])
        if r["exception_type"] == "1":
            svc_dates[r["service_id"]].add(r["date"])
    info = next(rows(feed, "feed_info"))
    dates = feed_dates(info["feed_start_date"], info["feed_end_date"], {d for v in svc_dates.values() for d in v})
    dset = set(dates)
    svc_dates = {sv: ds & dset for sv, ds in svc_dates.items()}
    svc_dates = {sv: ds for sv, ds in svc_dates.items() if ds}
    didx = {d: i for i, d in enumerate(dates)}

    trips, heads, hidx = {}, [], {}
    trips_per_date = collections.Counter()
    services, svidx = [], {}
    dropped = 0
    for t in raw_trips:
        sv = t["service_id"]
        if sv not in svc_dates:   # услугата няма нито една дата в периода
            dropped += 1
            continue
        h = t["trip_headsign"]
        if h not in hidx:
            hidx[h] = len(heads)
            heads.append({"bg": nice(h), "en": en("trips", "trip_headsign", h)})
        if sv not in svidx:
            svidx[sv] = len(services)
            services.append(sv)
        trips[t["trip_id"]] = (ridx[t["route_id"]], hidx[h], svidx[sv], t["shape_id"])
        for d in svc_dates[sv]:
            trips_per_date[d] += 1

    st = collections.defaultdict(list)
    raw_ids = {t["trip_id"] for t in raw_trips}
    n_times = n_times_trip = n_times_stop = 0
    for r in rows(feed, "stop_times"):
        n_times += 1
        if r["trip_id"] in raw_ids:
            n_times_trip += 1
            n_times_stop += r["stop_id"] in sidx
        if r["trip_id"] in trips and r["stop_id"] in sidx:
            st[r["trip_id"]].append((int(r["stop_sequence"]), sidx[r["stop_id"]],
                                     secs(r["arrival_time"]), secs(r["departure_time"])))

    # последователности от спирки (patterns) по линия
    patterns = collections.defaultdict(list)   # route idx -> [pattern]
    pkey = {}
    per_stop = collections.defaultdict(lambda: collections.defaultdict(lambda: collections.defaultdict(list)))
    metro_trips, metro_pats, mpkey = [], [], {}
    for tid, seq in st.items():
        seq.sort()
        r, h, sv, shape = trips[tid]
        key = (r, h, shape, tuple(x[1] for x in seq))
        if key not in pkey:
            pkey[key] = len(patterns[r])
            patterns[r].append({"h": h, "shape": shape, "stops": [x[1] for x in seq],
                                "offs": [x[2] - seq[0][3] for x in seq], "n": 0})
        p = pkey[key]
        patterns[r][p]["n"] += 1
        for i, (_, s, arr, dep) in enumerate(seq[:-1] if len(seq) > 1 else seq):
            per_stop[s][(r, h, p, i)][sv].append(dep)
        for x in seq:
            if r not in stops[x[1]]["routes"]:
                stops[x[1]]["routes"].append(r)
        if routes[r]["type"] == "metro":
            if key not in mpkey:
                mpkey[key] = len(metro_pats)
                metro_pats.append({"r": r, "h": h, "shape": shape, "stops": [x[1] for x in seq]})
            metro_trips.append([tid, mpkey[key], sv, [x[2] for x in seq], [x[3] for x in seq]])

    shapes = collections.defaultdict(list)
    need = {p["shape"] for ps in patterns.values() for p in ps}
    for r in rows(feed, "shapes"):
        if r["shape_id"] in need:
            shapes[r["shape_id"]].append((int(r["shape_pt_sequence"]), round(float(r["shape_pt_lat"]), 5),
                                          round(float(r["shape_pt_lon"]), 5)))
    for k in shapes:
        shapes[k] = [[a, b] for _, a, b in sorted(shapes[k])]

    daytype = classify_days(dates, trips_per_date)
    # основна геометрия на линията: най-честата последователност във всяка посока
    for r, ps in patterns.items():
        routes[r]["terminals"] = sorted({heads[p["h"]]["bg"] for p in ps})

    feed_meta = {"version": info["feed_version"], "start": info["feed_start_date"], "end": info["feed_end_date"]}
    fetched = fetched_at(feed)
    if fetched:
        feed_meta["fetched"] = fetched
    # новите имена на спирките при метростанциите (Решение № 284 на СОС, Приложение № 2)
    cfg, annex, overrides = council.load()
    renamed = council.apply_names(stops, council.resolve(cfg, annex, overrides, stops, list(stations.values())))
    dump(os.path.join(out, "core.json"), {
        "feed": feed_meta,
        "dates": dates, "dayType": [daytype[d] for d in dates], "routes": routes, "stops": stops,
        "stations": list(stations.values()), "heads": heads})
    bits = []
    for sv in services:
        n = 0
        for d in svc_dates[sv]:
            n |= 1 << didx[d]
        bits.append(format(n, "x"))
    dump(os.path.join(out, "services.json"), {"n": len(dates), "bits": bits})

    for sub in ("stop", "route"):   # без остатъци от предишни изграждания
        shutil.rmtree(os.path.join(out, sub), ignore_errors=True)
    for s, groups in per_stop.items():
        g = [{"r": r, "h": h, "p": p, "i": i, "s": {str(sv): sorted(t) for sv, t in svs.items()}}
             for (r, h, p, i), svs in sorted(groups.items())]
        dump(os.path.join(out, "stop", stops[s]["id"] + ".json"), {"g": g})
    # Спирка с линии, която е само последна спирка на курсовете си, няма заминавания;
    # празният файл казва това, вместо сайтът да получи 404. Спирките без линии нямат
    # файл; сайтът вижда в core.json, че нямат линии, и не пита за файл.
    for s, stop in enumerate(stops):
        if s not in per_stop and stop["routes"]:
            dump(os.path.join(out, "stop", stop["id"] + ".json"), {"g": []})

    for r, ps in patterns.items():
        used = {p["shape"] for p in ps}
        dump(os.path.join(out, "route", routes[r]["id"] + ".json"), {
            "patterns": ps,
            "shapes": {k: decimate(shapes[k]) for k in sorted(used) if k in shapes}})

    dump(os.path.join(out, "metro.json"), {
        "patterns": metro_pats,
        "shapes": {p["shape"]: decimate(shapes[p["shape"]], 0.00005) for p in metro_pats if p["shape"] in shapes},
        "trips": metro_trips})
    return {"routes": len(routes), "stops": len(stops), "stations": len(stations), "dates": len(dates),
            "councilNames": renamed,
            "first_date": dates[0], "last_date": dates[-1],
            "services": len(services), "trips": len(st), "trips_dropped_out_of_range": dropped,
            "metro_trips": len(metro_trips),
            # Съгласуваност между файловете (дял 0–1). Отрязан или непълен stop_times.txt,
            # trips.txt, calendar_dates.txt или stops.txt оставя курсове без спирки, редове без
            # курс или курсове без услуга; build_data.py ги пропуска мълчаливо, затова
            # refresh.py проверява дяловете (INTEGRITY_MIN).
            "integrity": {
                "tripTimes": share(sum(1 for tid in trips if len(st.get(tid, ())) >= 2), len(trips)),
                "timeTrips": share(n_times_trip, n_times),
                "timeStops": share(n_times_stop, n_times_trip),
                "tripServices": share(sum(1 for t in raw_trips if t["service_id"] in cal_services), len(raw_trips)),
            },
            "work_days": sum(1 for d in dates if daytype[d] == "work"),
            "rest_days": sum(1 for d in dates if daytype[d] == "rest"),
            "rest_weekdays": [d for d in dates if daytype[d] == "rest" and weekday(d) < 5],
            "work_weekend_days": [d for d in dates if daytype[d] == "work" and weekday(d) >= 5]}


if __name__ == "__main__":
    print(json.dumps(build(sys.argv[1], sys.argv[2]), ensure_ascii=False))

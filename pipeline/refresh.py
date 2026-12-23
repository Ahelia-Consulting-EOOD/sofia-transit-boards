"""Ежедневно обновяване на разписанието: изтегля GTFS Schedule на града, изгражда данните
на сайта, проверява ги и пише цял сайт, готов за публикуване.

Употреба:
  python3 -I pipeline/refresh.py [--out ПАПКА] [--work ПАПКА] [--url АДРЕС | --zip ФАЙЛ]
                                 [--previous АДРЕС_ИЛИ_ФАЙЛ] [--commit SHA] [--today ГГГГММДД]
                                 [--skip-unchanged] [--allow-drop] [--attempts N] [--retry-wait S]

Работи еднакво на машината на разработчика и в GitHub Actions. Не пише в site/:
сайтът се сглобява във --work/stage и се премества в --out (по подразбиране
out/refresh/site) само когато всички стъпки и проверки са минали. При всяка грешка
изходът е различен от 0 и --out остава такъв, какъвто е бил.

Стъпки:
  1. Изтегляне от --url (по подразбиране адресът в sources/gtfs-static/static.zip.txt) в
     --work/download/static.zip с до --attempts опита, или файл от --zip. Записът
     static.zip.txt до архива носи реда „Fetched:“, който build_data.py чете.
  2. Разархивиране само на познатите файлове *.txt, с проверка на контролните суми и
     на общия размер. Отпечатъкът на съдържанието (contentSha256) не зависи от датите
     на файловете в архива, защото градът прави архива наново всяка нощ.
  3. Предишното публикуване: data/refresh.json на публикувания сайт (--previous). Ако
     той липсва или не се чете, сравнението е с данните в site/data/ на хранилището.
  4. С --skip-unchanged обновяването спира без да пише нищо, когато и съдържанието на
     архива, и версията на кода (--commit) са същите като при предишното публикуване.
  5. pipeline/build_data.py и pipeline/connectivity.py (от извадката на мрежата) пишат
     данните в --work/stage/data; останалите файлове на сайта се копират от site/.
  6. Проверки (guard):
     - Всеки ден, който сайтът предлага (от днес в Europe/Sofia до три месеца напред, но
       не след края на разписанието), е в данните и има курсове и курсове на метрото.
     - Броят на курсовете и на курсовете на метрото във всеки от тези дни е поне
       DAY_MIN_RATIO от броя за същата дата при предишното публикуване или поне
       DAY_FLOOR от обикновения почивен ден; най-много MAX_NEW_REST_DAYS дати могат да
       паднат от нивото на работен до нивото на почивен ден (нов празник). Никой ден няма
       повече от DAY_MAX_RATIO от по-голямото между броя за датата и обикновения работен
       ден. Всеки ден, който предишното публикуване предлага днес, се предлага и сега.
     - Съдържанието, което сайтът показва (имена, кодове, координати и разпръснатостта
       им, направления, линии на картата близо до спирките, времена, номера и цветове
       на линиите), е попълнено поне до праговете в CONTENT_MIN, а файловете на архива
       са съгласувани помежду си поне до праговете в INTEGRITY_MIN.
     - Медианите на курсовете в работен и почивен ден (общо и на метрото) и броят на
       спирките, линиите, станциите, връзките и преведените имена са между MIN_RATIO и
       MAX_RATIO от предишното публикуване и поне MIN_RATIO_BASELINE от базата (полето
       baseline в refresh.json; в началото това са броят на снимката в site/data/).
     С --allow-drop броят и броят по дни могат да са извън границите; проверките за
     липсващи дни, дни без курсове, съдържанието и съгласуваността остават. Публикуване
     с --allow-drop записва собствените си броеве като нова база, за да минават
     следващите обновявания; всяко друго публикуване пренася базата непроменена.
  7. data/refresh.json се записва в сайта и сайтът се премества в --out.

В GitHub Actions скриптът пише publish=true или publish=false в $GITHUB_OUTPUT и кратко
обобщение в $GITHUB_STEP_SUMMARY.
"""
import argparse, datetime, hashlib, http.client, json, os, re, shutil, statistics, sys, time, urllib.error
import urllib.request, zipfile, zlib, zoneinfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_data  # noqa: E402
import connectivity  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = {"User-Agent": "pt-prototype/0.1"}
TZ = zoneinfo.ZoneInfo("Europe/Sofia")
# Броят, които се сравняват с предишното публикуване и с базата (COMPARED), не зависят от
# това докъде е стигнало началото на разписанието. Курсовете за целия файл (trips,
# metroTrips) зависят: в тях влиза всяка услуга с поне една дата в периода, затова когато
# началото на периода мине последната дата на една версия на разписанието, курсовете ѝ
# излизат от броя за един ден (във файла от 29.11.2026 г. – 3,8 % на 22.03.2027 г.). Те
# остават в refresh.json за сведение, но не се сравняват: всеки предлаган ден се
# проверява поотделно (day_check), а медианите на работния и почивния ден пазят от спад
# по цялата година, който проверката по дни не вижда, защото гледа само три месеца.
# Медианите се местят само ако се промени повече от половината година; между файловете
# от 29.11.2026 г. и 01.12.2026 г. те не се различават.
# Всеки от тези броеве може да спадне най-много с 5 % спрямо предишното публикуване
# (MIN_RATIO) и най-много с 20 % спрямо базата (MIN_RATIO_BASELINE; в началото това е
# снимката в site/data/ на хранилището). Втората граница
# спира поредица от малки спадове, всеки от които минава първата. Горната граница
# MAX_RATIO хваща данни, които са се умножили, например връзки между спирки, събрани в
# една точка (351 връзки стават 4217).
MIN_RATIO = 0.95
MAX_RATIO = 1.5
MIN_RATIO_BASELINE = 0.8
# Дните, които сайтът предлага: днес и до HORIZON_MONTHS месеца напред (както
# HORIZON_MONTHS в site/js/schedule.js).
HORIZON_MONTHS = 3
# Проверка по дни, поотделно за всички курсове и за курсовете на метрото. Във файла от
# 29.11.2026 г. годината е равна: всеки месец, и летните, работните дни имат 16 262–16 339
# курса (метро 1262), а почивните 10 211–10 339 (метро 829); 24, 25 и 28.12.2026 г. са на
# нивото на почивен ден. Между файловете от 29.11. и 01.12.2026 г. никоя дата от 1.12.2026 г.
# нататък не пада, а броят расте с най-много 0,16 %. Градът сменя разписание, като променя дати, които вече са във файла
# (празник, лятно или празнично разписание), а ако съкрати един ден, той не пада под
# нивото на неделя. Затова:
#  - дата с поне DAY_MIN_RATIO от курсовете си при предишното публикуване минава;
#  - дата, която пада повече, минава, ако има поне DAY_FLOOR от обикновения почивен ден
#    при предишното публикуване. Лятно или празнично разписание между нивото на неделя и
#    на работен ден минава; 1 от 40 реда в calendar_dates.txt (288 курса днес) или
#    половин ден (8139 курса) не минава. Отрязани файлове хваща INTEGRITY_MIN;
#  - най-много MAX_NEW_REST_DAYS дати могат да паднат от нивото на работен ден (поне
#    DAY_FLOOR от обикновения работен) до нивото на почивен (най-много REST_LEVEL_TOP от
#    обикновения почивен), отделно във всяка колона; повече дати наведнъж е повреда, а не
#    нов празник;
#  - никоя дата няма повече от DAY_MAX_RATIO от по-голямото между броя си при предишното
#    публикуване и обикновения работен ден: удвоени редове или услуги на неделя, добавени
#    към работен ден (26 567 курса), не минават, а празник, станал отново работен ден, минава;
#  - всяка дата, която предишното публикуване предлага днес, се предлага и сега, иначе
#    краят на разписанието е преместен по-рано (по-ранен край приема само --allow-drop).
DAY_MIN_RATIO = 0.95
DAY_FLOOR = 0.9
REST_LEVEL_TOP = 1.1
DAY_MAX_RATIO = 1.5
MAX_NEW_REST_DAYS = 3
# файловете, които build_data.py чете; без тях архивът е непълен
REQUIRED = ("agency", "calendar_dates", "feed_info", "routes", "shapes", "stop_times", "stops", "trips",
            "translations")
MAX_UNPACKED = 2 * 1024 ** 3   # разархивираният фийд от 29.11.2026 г. е около 100 MB
# файловете в site/data/, които обновяването пише; всичко друго се копира от site/
GENERATED = ("core.json", "services.json", "metro.json", "connect.json", "editor.json", "refresh.json", "stop", "route")
# броят, които не бива да спаднат под MIN_RATIO от предишното публикуване
COMPARED = ("workDayTrips", "restDayTrips", "workDayMetroTrips", "restDayMetroTrips", "stops", "routes", "stations",
            "connections", "translatedNames")
# Съгласуваност на файловете в архива (build_data.py, полето integrity): курсове с поне две
# спирки, редове от stop_times.txt с познат курс и с позната спирка, курсове с услуга в
# calendar_dates.txt. И в двата файла на града (29.11.2026 г. и 01.12.2026 г.) всички дялове
# са 1,0. Отрязан файл разкъсва тези връзки: 3 % по-малко от края на stop_times.txt във файла
# от 29.11.2026 г. оставят 734 от 29 563 курса без две спирки, а на 01.12.2026 г. махат
# 19–100 % от курсовете на пет линии (288, 30, 73, 11 и 13), докато денят пада само с 3,3 %. Затова праговете са близо до 1 и важат и с --allow-drop. Проверка по линии
# няма: градът спира, сменя и преномерира линии без предупреждение, а праг по линия не
# различава това от повреда; отрязаните файлове, които дават загуба по няколко линии,
# хваща тази проверка.
INTEGRITY_MIN = {
    "tripTimes": 0.999,
    "timeTrips": 0.999,
    "timeStops": 0.999,
    "tripServices": 0.999,
}
# Съдържание, без което сайтът е празен или грешен, макар че броят са наред. Всяко число е
# дял (0–1) от нещата, които сайтът показва, и трябва да е поне посочения праг, независимо от
# предишното публикуване и от --allow-drop. И в двата файла на града (29.11.2026 г. и
# 01.12.2026 г.) всички дялове са 1,0; праговете под 1 оставят място за единични пропуски.
CONTENT_MIN = {
    "stopNames": 0.99,          # спирки с линии и непразно име
    "stopNamesEn": 0.99,        # … и непразно име на латиница
    "stopCodes": 0.99,          # … и код (без код спирката не се избира; в данните без код са 2 от 3265)
    "stopsInArea": 0.99,        # … с координати в района на София (AREA)
    "stationNames": 1.0,        # станции на метрото с име на кирилица и на латиница
    "stationsInArea": 1.0,
    "entranceNames": 1.0,       # изходи на станциите с име
    "headsigns": 0.99,          # маршрути на наземни линии с направление
    "stopSpread": 0.2,          # по-малкият от двата дяла на различните ширини и дължини на
                                # спирките (до 4 знака); в данните 0,44 и 0,54, а спирки на
                                # една линия по дължина дават 0
    "routeShapes": 0.99,        # маршрути на наземни линии с линия на картата, от която
                                # никоя спирка на маршрута не е по-далеч от SHAPE_NEAR
    "shapePointsInArea": 0.99,  # точки от линиите на картата в района
    "patternTimes": 0.99,       # маршрути с ненамаляващи времена между спирките и ненулев край
    "departureTimes": 0.99,     # тръгвания от спирките между 00:00 и 36:00 (GTFS допуска след 24:00)
    "lineNumbers": 0.99,        # линии с номер
    "lineColours": 0.99,        # линии с цвят и цвят на текста RRGGBB, различни помежду си
    "metroHeadsigns": 1.0,      # маршрути на метрото с направление
    "metroShapes": 1.0,         # маршрути на метрото с линия на картата близо до спирките
    "metroTimes": 1.0,          # курсове на метрото с ненамаляващи времена и ненулева продължителност
    "metroLines": 1.0,          # линии на метрото с номер M1…M9, различни цветове и текст в друг цвят
}
# Широка рамка около София (градът е около 42,48–42,86 с. ш. и 23,08–23,61 и. д.): хваща
# нулеви, разменени или отрязани координати, но не и спирка в съседно село.
AREA = (42.3, 43.1, 22.8, 23.9)
# Най-далечната спирка от линията на своя маршрут е на 47 м в данните от 29.11. и
# 01.12.2026 г. (на метрото 10 м). Линия, отрязана до двете крайни точки, минава далеч от
# междинните спирки.
SHAPE_NEAR = 100
HEX = re.compile(r"[0-9A-Fa-f]{6}")


class RefreshError(Exception):
    """Обновяването спира, а публикуваният сайт остава какъвто е."""


def log(msg):
    print(msg, flush=True)


# ------------------------------------------------------------------ изтегляне
def default_url():
    with open(os.path.join(ROOT, "sources", "gtfs-static", "static.zip.txt"), encoding="utf-8") as f:
        for line in f:
            if line.startswith("URL:"):
                return line.split(":", 1)[1].strip()
    raise RefreshError("в sources/gtfs-static/static.zip.txt няма ред URL:")


def download(url, path, attempts=3, wait=60, timeout=120):
    """Сваля url в path през временен файл. Връща момента на края на изтеглянето (UTC)."""
    last = None
    for n in range(1, attempts + 1):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r, open(path + ".part", "wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
                declared = r.headers.get("Content-Length")
            got = os.path.getsize(path + ".part")
            if got == 0:
                raise RefreshError("празен отговор")
            if declared and declared.strip().isdigit() and got != int(declared):
                raise RefreshError("получени %d от обявените %s байта" % (got, declared.strip()))
            os.replace(path + ".part", path)
            return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
        # HTTPError е URLError; IncompleteRead (прекъсната връзка по средата) е HTTPException
        except (OSError, urllib.error.URLError, http.client.HTTPException, RefreshError) as e:
            last = e
            log("опит %d от %d за %s: %s" % (n, attempts, url, e))
            if n < attempts:
                time.sleep(wait)
    raise RefreshError("адресът %s не отговаря след %d опита: %s" % (url, attempts, last))


def write_record(path, url, fetched, sha256, size, how):
    """Записът до архива във вида на sources/gtfs-static/static.zip.txt."""
    with open(path, "w", encoding="utf-8") as f:
        f.write("File: static.zip\nURL: %s\nFetched: %s\n" % (url, fetched.strftime("%Y-%m-%dT%H:%M:%SZ")))
        f.write("How: %s, %d bytes.\nSHA-256: %s\n" % (how, size, sha256))
        f.write("Use: pipeline/build_data.py reads the \"Fetched:\" line and writes it to core.json as feed.fetched.\n")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def unpack(zip_path, feed_dir):
    """Разархивира фийда в празна папка. Взема само файлове с имена като stops.txt, без
    папки, проверява контролните суми и общия размер. Връща отпечатъка на съдържанието."""
    try:
        zf = zipfile.ZipFile(zip_path)
    except (zipfile.BadZipFile, OSError) as e:
        raise RefreshError("архивът не се отваря: %s" % e)
    with zf:
        members = [i for i in zf.infolist() if re.fullmatch(r"[a-z_]+\.txt", i.filename)]
        names = {i.filename[:-4] for i in members}
        if len(names) != len(members):
            raise RefreshError("в архива има файлове с еднакви имена")
        missing = [n for n in REQUIRED if n not in names]
        if missing:
            raise RefreshError("в архива липсват %s" % ", ".join(n + ".txt" for n in missing))
        if sum(i.file_size for i in members) > MAX_UNPACKED:
            raise RefreshError("разархивираният фийд е над %d байта" % MAX_UNPACKED)
        shutil.rmtree(feed_dir, ignore_errors=True)
        os.makedirs(feed_dir)
        whole = hashlib.sha256()
        for i in sorted(members, key=lambda i: i.filename):
            h, written = hashlib.sha256(), 0
            try:
                with zf.open(i) as src, open(os.path.join(feed_dir, i.filename), "wb") as dst:
                    for chunk in iter(lambda: src.read(1 << 20), b""):
                        written += len(chunk)
                        if written > i.file_size:
                            raise RefreshError("%s е по-голям от обявения размер" % i.filename)
                        h.update(chunk)
                        dst.write(chunk)
            except (zipfile.BadZipFile, OSError, EOFError, zlib.error) as e:
                raise RefreshError("%s в архива е повреден: %s" % (i.filename, e))
            whole.update(("%s %s\n" % (i.filename, h.hexdigest())).encode())
        return whole.hexdigest()


# ------------------------------------------------------------------ броене
def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def share(good, total):
    """Дял на добрите; без нито едно нещо за проверка делът е 0, защото сайтът е празен."""
    return round(good / total, 4) if total else 0.0


def in_area(lat, lon):
    return isinstance(lat, (int, float)) and isinstance(lon, (int, float)) \
        and AREA[0] <= lat <= AREA[1] and AREA[2] <= lon <= AREA[3]


def ordered(times):
    return all(b >= a for a, b in zip(times, times[1:]))


def near_shape(points, shape, limit=SHAPE_NEAR):
    """Дали всяка от точките (ширина, дължина) е на не повече от limit метра от
    начупената линия shape. Плоско приближение около София; линия с под 2 точки не става."""
    if len(shape) < 2:
        return False
    kx, ky = 111320.0 * 0.7344, 111320.0   # метра на градус дължина (cos 42,7°) и ширина
    xy = [(lon * kx, lat * ky) for lat, lon in (pt[:2] for pt in shape)]
    for lat, lon in points:
        x, y = lon * kx, lat * ky
        best = float("inf")
        for (x1, y1), (x2, y2) in zip(xy, xy[1:]):
            dx, dy = x2 - x1, y2 - y1
            ll = dx * dx + dy * dy
            t = 0.0 if ll == 0 else max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / ll))
            best = min(best, (x1 + t * dx - x) ** 2 + (y1 + t * dy - y) ** 2)
        if best > limit * limit:
            return False
    return True


def content_stats(data_dir, core=None, metro=None, departures=None):
    """Дяловете от CONTENT_MIN и броят на преведените имена за една папка с данни на сайта.
    departures е двойка (в рамките на деня, общо) от data_stats, за да не се четат
    файловете на спирките втори път."""
    import names   # pipeline/names.py: транслитерацията, с която се разпознава превод
    core = core or read_json(os.path.join(data_dir, "core.json"))
    metro = metro or read_json(os.path.join(data_dir, "metro.json"))
    used = [s for s in core["stops"] if s.get("routes")]
    stations = core["stations"]
    exits = [e for st in stations for e in st.get("entrances", [])]
    text = lambda v: isinstance(v, str) and v.strip() != ""
    heads = core["heads"]
    head_ok = lambda h: 0 <= h < len(heads) and text(heads[h].get("bg"))
    pats = pat_shape = pat_head = pat_time = points = points_in = 0
    all_stops = core["stops"]

    def where(idx):
        pos = []
        for i in idx:
            s = all_stops[i] if isinstance(i, int) and 0 <= i < len(all_stops) else {}
            if not in_area(s.get("lat"), s.get("lon")):
                return None
            pos.append((s["lat"], s["lon"]))
        return pos

    def shape_ok(stop_idx, shape):
        pos = where(stop_idx or [])
        return bool(pos) and isinstance(shape, list) and near_shape(pos, shape)

    route_dir = os.path.join(data_dir, "route")
    for name in sorted(os.listdir(route_dir)) if os.path.isdir(route_dir) else ():
        r = read_json(os.path.join(route_dir, name))
        shapes = r.get("shapes", {})
        for sh in shapes.values():
            points += len(sh)
            points_in += sum(1 for pt in sh if in_area(*pt[:2]))
        for p in r["patterns"]:
            pats += 1
            pat_shape += shape_ok(p.get("stops"), shapes.get(p.get("shape"), []))
            pat_head += head_ok(p["h"])
            offs = p.get("offs") or [0]
            pat_time += ordered(offs) and offs[-1] > 0
    mshapes = metro.get("shapes", {})
    mpats = metro["patterns"]
    mtrips = metro["trips"]
    lines = core["routes"]
    mlines = [r for r in lines if r.get("type") == "metro"]
    mcolours = [r.get("color") for r in mlines]
    metro_ok = sum(1 for r in mlines if re.fullmatch(r"[MМ][1-9]", r.get("short") or "")
                   and HEX.fullmatch(r.get("color") or "") and HEX.fullmatch(r.get("text") or "")
                   and r["color"].upper() != r["text"].upper() and mcolours.count(r["color"]) == 1)
    dep_ok, dep_all = departures if departures else (1, 1)
    translated = (sum(1 for s in used if s["nameEn"] != names.nice_en(s["name"]))
                  + sum(1 for s in stations if s["nameEn"] != names.nice_en(s["name"]))
                  + sum(1 for h in heads if h["en"] != names.nice_en(h["bg"]))
                  + sum(1 for r in lines if r.get("longEn", "") != names.nice_en(r.get("long", ""))))
    lats = {round(s["lat"], 4) for s in used if in_area(s.get("lat"), s.get("lon"))}
    lons = {round(s["lon"], 4) for s in used if in_area(s.get("lat"), s.get("lon"))}
    content = {
        "stopNames": share(sum(1 for s in used if text(s.get("name"))), len(used)),
        "stopNamesEn": share(sum(1 for s in used if text(s.get("nameEn"))), len(used)),
        "stopCodes": share(sum(1 for s in used if text(s.get("code"))), len(used)),
        "stopsInArea": share(sum(1 for s in used if in_area(s.get("lat"), s.get("lon"))), len(used)),
        "stopSpread": share(min(len(lats), len(lons)), len(used)),
        "stationNames": share(sum(1 for s in stations if text(s.get("name")) and text(s.get("nameEn"))), len(stations)),
        "stationsInArea": share(sum(1 for s in stations if in_area(s.get("lat"), s.get("lon"))), len(stations)),
        "entranceNames": share(sum(1 for e in exits if text(e.get("name"))), len(exits)),
        "headsigns": share(pat_head, pats),
        "routeShapes": share(pat_shape, pats),
        "shapePointsInArea": share(points_in, points),
        "patternTimes": share(pat_time, pats),
        "departureTimes": share(dep_ok, dep_all),
        "lineNumbers": share(sum(1 for r in lines if text(r.get("short"))), len(lines)),
        "lineColours": share(sum(1 for r in lines if HEX.fullmatch(r.get("color") or "")
                                 and HEX.fullmatch(r.get("text") or "")
                                 and r["color"].upper() != r["text"].upper()), len(lines)),
        "metroHeadsigns": share(sum(1 for p in mpats if head_ok(p["h"])), len(mpats)),
        "metroShapes": share(sum(1 for p in mpats if shape_ok(p.get("stops"), mshapes.get(p.get("shape"), []))),
                             len(mpats)),
        "metroTimes": share(sum(1 for t in mtrips if t[3] and t[4] and ordered(t[3]) and ordered(t[4])
                                and t[3][-1] > t[4][0]), len(mtrips)),
        "metroLines": share(metro_ok, len(mlines)),
    }
    return content, translated


def data_stats(data_dir, today):
    """Броят в една папка с данни на сайта, смятани само от файловете, които сайтът чете.

    Курсовете на услуга се броят от групите с i = 0 във файловете stop/<id>.json: всеки
    курс има точно едно тръгване от първата си спирка (build_data.py). Курсовете на ден
    са сборът по услугите, активни в този ден според services.json."""
    core = read_json(os.path.join(data_dir, "core.json"))
    bits = [int(b, 16) for b in read_json(os.path.join(data_dir, "services.json"))["bits"]]
    per_service = [0] * len(bits)
    dep_ok = dep_all = 0
    stop_dir = os.path.join(data_dir, "stop")
    # без файлове на спирките (например празен stop_times.txt) броят са 0 и проверките спират
    for name in sorted(os.listdir(stop_dir)) if os.path.isdir(stop_dir) else ():
        for g in read_json(os.path.join(stop_dir, name))["g"]:
            for sv, deps in g["s"].items():
                dep_all += len(deps)
                dep_ok += sum(1 for t in deps if 0 <= t < 36 * 3600)
                if g["i"] == 0:
                    per_service[int(sv)] += len(deps)
    metro = read_json(os.path.join(data_dir, "metro.json"))
    metro_per_service = [0] * len(bits)
    for t in metro["trips"]:
        metro_per_service[t[2]] += 1
    dates = core["dates"]

    def on(k, counts):
        return sum(c for i, c in enumerate(counts) if bits[i] >> k & 1)

    by_date = [on(k, per_service) for k in range(len(dates))]
    metro_by_date = [on(k, metro_per_service) for k in range(len(dates))]
    kinds = core["dayType"]

    def median(counts, kind):
        return round(statistics.median([c for c, d in zip(counts, kinds) if d == kind] or [0]))

    k_today = dates.index(today) if today in dates else -1
    connect = read_json(os.path.join(data_dir, "connect.json"))
    content, translated = content_stats(data_dir, core, metro, (dep_ok, dep_all))
    return {
        "feedVersion": core["feed"]["version"], "feedStart": core["feed"]["start"], "feedEnd": core["feed"]["end"],
        "fetched": core["feed"].get("fetched"),
        "today": today, "todayInFeed": k_today >= 0,
        "todayTrips": by_date[k_today] if k_today >= 0 else 0,
        "todayMetroTrips": metro_by_date[k_today] if k_today >= 0 else 0,
        "trips": sum(per_service),
        "workDayTrips": median(by_date, "work"), "restDayTrips": median(by_date, "rest"),
        "workDayMetroTrips": median(metro_by_date, "work"), "restDayMetroTrips": median(metro_by_date, "rest"),
        # курсове и курсове на метрото за всяка дата от разписанието, за проверката по дни
        "byDate": {d: [t, m] for d, t, m in zip(dates, by_date, metro_by_date)},
        "stops": sum(1 for s in core["stops"] if s["routes"]),
        "routes": len(core["routes"]), "stations": len(core["stations"]),
        "metroTrips": len(metro["trips"]),
        "connections": sum(len(v["stops"]) for k, v in connect["stations"].items()
                           if "group" not in v or v["group"][0] == k),
        "translatedNames": translated,
        "content": content,
    }


def horizon_end(today, months=HORIZON_MONTHS):
    """Последният предлаган ден: същото число months месеца по-късно или последният ден на
    по-краткия месец (30.11 + 3 месеца = 28.02 или 29.02), както horizonEnd в schedule.js."""
    y, m, d = int(today[:4]), int(today[4:6]) - 1 + months, int(today[6:8])
    y, m = y + m // 12, m % 12 + 1
    nxt = datetime.date(y + (m == 12), m % 12 + 1, 1)
    last = (nxt - datetime.timedelta(days=1)).day
    return "%04d%02d%02d" % (y, m, min(d, last))


def offered_dates(start, end, today):
    """Всички календарни дни, които сайтът предлага днес, ако разписанието е start–end."""
    if not (start and end and start <= today <= end):
        return []
    last = min(horizon_end(today), end)
    day, out = datetime.date(int(today[:4]), int(today[4:6]), int(today[6:8])), []
    while day.strftime("%Y%m%d") <= last:
        out.append(day.strftime("%Y%m%d"))
        day += datetime.timedelta(days=1)
    return out


def day_check(new, ref, allow_drop=False):
    """Причините, поради които предлаганите дни не минават. ref са броят на предишното
    публикуване (с byDate и медианите на метрото)."""
    bad, by_date = [], new.get("byDate") or {}
    days = offered_dates(new.get("feedStart"), new.get("feedEnd"), new["today"])
    missing = [d for d in days if d not in by_date]
    empty = [d for d in days if d in by_date and not (by_date[d][0] > 0 and by_date[d][1] > 0)]
    if missing:
        bad.append("%d от предлаганите дни липсват в разписанието: %s" % (len(missing), short_list(missing)))
    if empty:
        bad.append("%d от предлаганите дни нямат курсове или курсове на метрото: %s" % (len(empty), short_list(empty)))
    if allow_drop or not ref:
        return bad
    # дни, които предишното публикуване предлага днес, а новото не: краят на разписанието
    # е преместен по-рано (например на 20261205 вместо на 20271129)
    lost = [d for d in offered_dates(ref.get("feedStart"), ref.get("feedEnd"), new["today"]) if d not in days]
    if lost:
        bad.append("%d дни, които предишното публикуване предлага, вече не се предлагат (краят на разписанието "
                   "е %s): %s" % (len(lost), new.get("feedEnd"), short_list(lost)))
    ref_by_date = ref.get("byDate") or {}
    for col, what, work_key, rest_key in ((0, "курса", "workDayTrips", "restDayTrips"),
                                          (1, "курса на метрото", "workDayMetroTrips", "restDayMetroTrips")):
        work, rest = ref.get(work_key) or 0, ref.get(rest_key) or 0
        low, high, new_rest = [], [], []
        for d in days:
            if d in missing or d in empty:
                continue
            x, before = by_date[d][col], (ref_by_date.get(d) or [None, None])[col]
            levels = "преди %s; обикновен работен ден %s, почивен %s" % (before, work, rest)
            top = max(before or 0, work)
            if top and x > DAY_MAX_RATIO * top:
                high.append("%s: %d %s (%s)" % (d, x, what, levels))
            if before is not None and x >= DAY_MIN_RATIO * before:
                continue
            if before is not None and work and before >= DAY_FLOOR * work and x <= REST_LEVEL_TOP * rest:
                new_rest.append(d)
            # ЦГМ обяви съкратено разписание за 01.01.2027 г.
            # https://www.sofiatraffic.bg/bg/info-center/transport-nova-godina-2026
            # 8687 е броят от обновяването на 23.12.2026 г. (#25), не нормативен
            # минимум на ЦГМ. Приемаме само този спад за общия брой курсове;
            # по-нисък брой остава под обичайните проверки.
            if x < DAY_FLOOR * rest and not (d == "20270101" and col == 0 and x >= 8687):
                low.append("%s: %d %s (%s)" % (d, x, what, levels))
        if low:
            bad.append("%d предлагани дни имат твърде малко %s: %s" % (len(low), what, short_list(low)))
        if high:
            bad.append("%d предлагани дни имат твърде много %s: %s" % (len(high), what, short_list(high)))
        if len(new_rest) > MAX_NEW_REST_DAYS:
            bad.append("%d работни дни са станали почивни по %s (най-много %d): %s"
                       % (len(new_rest), what, MAX_NEW_REST_DAYS, short_list(new_rest)))
    return bad


def short_list(items, n=5):
    return ", ".join(items[:n]) + (" и още %d" % (len(items) - n) if len(items) > n else "")


def guard(new, prev, allow_drop=False, min_ratio=MIN_RATIO, baseline=None, min_ratio_baseline=MIN_RATIO_BASELINE):
    """Списък с причините, поради които новите данни не се публикуват (празен = добре).

    prev са броят на предишното публикуване, baseline – базата (без по-късен спад, приет с
    --allow-drop, това са броят на снимката в site/data/). Проверките за липсващи дни, дни
    без курсове, съдържанието (CONTENT_MIN) и съгласуваността (INTEGRITY_MIN) важат и с
    allow_drop; сравненията на броя с prev и baseline и на броя по дни с prev – само без него."""
    bad = []
    for field, limits, what in (("content", CONTENT_MIN, "съдържание"),
                                ("integrity", INTEGRITY_MIN, "съгласуваност")):
        shares = new.get(field)
        if not isinstance(shares, dict):
            bad.append("липсват дяловете за %s" % what)
            continue
        for key, least in limits.items():
            got = shares.get(key)
            if not isinstance(got, (int, float)) or got < least:
                bad.append("%s %s: %s е под прага %s" % (what, key, got, least))
    if not new["todayInFeed"]:
        bad.append("разписанието (%s–%s) не покрива днешния ден %s" % (new["feedStart"], new["feedEnd"], new["today"]))
    elif new["todayTrips"] == 0:
        bad.append("днес (%s) няма нито един курс" % new["today"])
    elif new["todayMetroTrips"] == 0:
        bad.append("днес (%s) няма нито един курс на метрото" % new["today"])
    if new["todayInFeed"]:
        bad += day_check(new, prev, allow_drop)
    if not allow_drop:
        for base, ratio, what in ((prev, min_ratio, "предишните"), (baseline, min_ratio_baseline, "базата с")):
            for key in COMPARED if base else ():
                if isinstance(base.get(key), (int, float)) and base[key] > 0 and new[key] < ratio * base[key]:
                    bad.append("%s: %s е под %d %% от %s %s" % (key, new[key], round(ratio * 100), what, base[key]))
        for key in COMPARED if prev else ():
            if isinstance(prev.get(key), (int, float)) and prev[key] > 0 and new[key] > MAX_RATIO * prev[key]:
                bad.append("%s: %s е над %d %% от предишните %s" % (key, new[key], round(MAX_RATIO * 100), prev[key]))
    return bad


# ------------------------------------------------------------------ предишно публикуване
def load_previous(where, today):
    """(броят, откъде) за предишното публикуване. Адрес или файл с refresh.json; ако не
    се чете, броят се смятат от site/data/ в хранилището, за да има с какво да се сравни."""
    if where:
        try:
            if re.match(r"https?://", where):
                req = urllib.request.Request(where, headers=UA)
                with urllib.request.urlopen(req, timeout=30) as r:
                    prev = json.loads(r.read().decode("utf-8"))
            else:
                prev = read_json(where)
            if isinstance(prev, dict) and isinstance(prev.get("stats"), dict):
                return prev, where
            log("предишният refresh.json в %s няма поле stats" % where)
        except (OSError, ValueError, urllib.error.URLError, http.client.HTTPException) as e:
            log("предишният refresh.json в %s не се чете: %s" % (where, e))
    return {"stats": snapshot_stats(today)}, "site/data в хранилището"


def snapshot_stats(today):
    """Броят за снимката на данните в site/data/ на хранилището."""
    return data_stats(os.path.join(ROOT, "site", "data"), today)


def fill_missing(prev_stats, snap):
    """Предишно публикуване от по-стара версия на кода може да няма някои от броевете в
    COMPARED или броя по дни; те се вземат от снимката. Връща имената на попълнените."""
    filled = [k for k in COMPARED if not isinstance(prev_stats.get(k), (int, float)) and k in snap]
    if not isinstance(prev_stats.get("byDate"), dict) and isinstance(snap.get("byDate"), dict):
        filled.append("byDate")
    for k in filled:
        prev_stats[k] = snap[k]
    return filled


def choose_baseline(prev, snap):
    """(база, откъде): полето baseline на предишното публикуване; броевете, които в него
    липсват (например записани от по-стара версия на кода), се вземат от снимката в site/data/."""
    base = prev.get("baseline")
    base = base if isinstance(base, dict) else {}
    have = [k for k in COMPARED if isinstance(base.get(k), (int, float))]
    out = {k: base[k] if k in have else snap[k] for k in COMPARED}
    if len(have) == len(COMPARED):
        return out, "базата на предишното публикуване"
    if have:
        return out, "базата на предишното публикуване, допълнена от снимката в site/data/"
    return out, "снимката в site/data/"


# ------------------------------------------------------------------ сглобяване
def stage_site(stage):
    """Копира site/ без генерираните данни в празна папка stage."""
    shutil.rmtree(stage, ignore_errors=True)
    src = os.path.join(ROOT, "site")
    gen = {os.path.join(src, "data", g) for g in GENERATED}
    shutil.copytree(src, stage, ignore=lambda d, names: [n for n in names if os.path.join(d, n) in gen
                                                         or n in (".DS_Store", "__pycache__")])


def install(stage, out):
    """Слага сглобения сайт на мястото на out; старият out се маха чак след това."""
    out = os.path.abspath(out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    old = out + ".old"
    shutil.rmtree(old, ignore_errors=True)
    if os.path.exists(out):
        os.replace(out, old)
    shutil.move(stage, out)
    shutil.rmtree(old, ignore_errors=True)


def gh_output(**kv):
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            for k, v in kv.items():
                f.write("%s=%s\n" % (k, v))


def gh_summary(lines):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")


def sofia_today():
    return datetime.datetime.now(TZ).strftime("%Y%m%d")


def refresh(args):
    work = os.path.abspath(args.work)
    dl = os.path.join(work, "download")
    os.makedirs(dl, exist_ok=True)
    zip_path = os.path.join(dl, "static.zip")
    url = args.url or default_url()
    if args.zip:
        try:
            shutil.copyfile(args.zip, zip_path)
        except OSError as e:
            raise RefreshError("архивът %s не се чете: %s" % (args.zip, e))
        fetched = datetime.datetime.fromtimestamp(os.path.getmtime(args.zip), datetime.timezone.utc).replace(microsecond=0)
        how = "local file %s (modification time used as the download moment)" % os.path.basename(args.zip)
        url = "file:" + os.path.basename(args.zip)
    else:
        fetched = download(url, zip_path, args.attempts, args.retry_wait)
        how = "pipeline/refresh.py, User-Agent %s" % UA["User-Agent"]
    size, zsha = os.path.getsize(zip_path), sha256_file(zip_path)
    write_record(os.path.join(dl, "static.zip.txt"), url, fetched, zsha, size, how)
    log("архив: %d байта, SHA-256 %s, изтеглен %s" % (size, zsha, fetched.strftime("%Y-%m-%dT%H:%M:%SZ")))

    feed = os.path.join(dl, "feed")
    content = unpack(zip_path, feed)
    log("съдържание: SHA-256 %s" % content)

    today = args.today or sofia_today()
    prev, prev_from = load_previous(args.previous, today)
    log("сравнение с: %s" % prev_from)
    if (args.skip_unchanged and prev.get("contentSha256") == content
            and args.commit and prev.get("commit") == args.commit):
        log("архивът и кодът са същите като при предишното публикуване; нищо не се публикува")
        gh_output(publish="false")
        gh_summary(["Разписанието и кодът не са се променили от предишното публикуване; сайтът не е публикуван отново."])
        return 0

    stage = os.path.join(work, "stage")
    stage_site(stage)
    data = os.path.join(stage, "data")
    try:
        built = build_data.build(feed, data)
    except Exception as e:   # повреден фийд: липсващи колони, непълни редове, празни дни
        raise RefreshError("изграждането на разписанието спря: %s: %s" % (type(e).__name__, e))
    log("build_data: " + json.dumps({k: built[k] for k in ("routes", "stops", "trips", "first_date", "last_date",
                                                          "work_days", "rest_days")}, ensure_ascii=False))
    with open(os.path.join(ROOT, "pipeline", "connectivity.json"), encoding="utf-8") as f:
        cfg = json.load(f)
    try:
        conn = connectivity.run(cfg, read_json(os.path.join(data, "core.json")), os.path.join(data, "connect.json"))
    except (ValueError, KeyError, OSError) as e:
        raise RefreshError("пешеходните връзки не се изчисляват: %s" % e)
    log("connectivity: " + json.dumps(conn, ensure_ascii=False))
    if conn["unattachedExits"]:
        log("внимание: изходи без връзка с пешеходната мрежа: %s" % ", ".join(conn["unattachedExits"]))

    try:
        stats = data_stats(data, today)
    except (OSError, ValueError, KeyError, IndexError, TypeError) as e:
        raise RefreshError("изградените данни не се четат: %s: %s" % (type(e).__name__, e))
    stats["integrity"] = built.get("integrity")
    snap = snapshot_stats(today)
    filled = fill_missing(prev["stats"], snap)
    if filled:
        log("предишното публикуване няма %s; взети са от site/data в хранилището" % ", ".join(filled))
    baseline, base_from = choose_baseline(prev, snap)
    brief = lambda st: {k: v for k, v in st.items() if k != "byDate"}
    log("нови данни: " + json.dumps(brief(stats), ensure_ascii=False))
    log("предишни:   " + json.dumps(brief(prev["stats"]), ensure_ascii=False))
    log("база (%s): %s" % (base_from, json.dumps(baseline, ensure_ascii=False)))
    bad = guard(stats, prev["stats"], args.allow_drop, baseline=baseline)
    if bad:
        raise RefreshError("данните не минават проверките:\n  - " + "\n  - ".join(bad))
    if args.allow_drop:
        # приетият спад става новата база, иначе всяко следващо обновяване би спряло
        baseline = {k: stats[k] for k in COMPARED}
        log("--allow-drop: броят на това публикуване стават базата за следващите")

    manifest = {"format": 1, "built": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "commit": args.commit or "", "url": url, "zipSha256": zsha, "contentSha256": content,
                "allowDrop": bool(args.allow_drop), "stats": stats, "baseline": baseline,
                "unattachedExits": conn["unattachedExits"], "mapDate": conn["mapDate"]}
    with open(os.path.join(data, "refresh.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
    install(stage, args.out)
    log("сайтът е готов в %s" % os.path.abspath(args.out))
    gh_output(publish="true")
    gh_summary(["Разписание %s, валидно %s–%s, изтеглено %s." % (stats["feedVersion"], stats["feedStart"],
                                                               stats["feedEnd"], stats["fetched"]),
                "", "| Брой | Нови | Предишни |", "|---|---|---|"]
               + ["| %s | %s | %s |" % (k, stats[k], prev["stats"].get(k, "")) for k in ("todayTrips",) + COMPARED]
               + ["", "Всички дялове на съдържанието и на съгласуваността са над праговете: " + ", ".join(
                   ["%s %s" % (k, stats["content"][k]) for k in CONTENT_MIN]
                   + ["%s %s" % (k, stats["integrity"][k]) for k in INTEGRITY_MIN]) + "."])
    return 0


def main(argv=None):
    p = argparse.ArgumentParser(description="Ежедневно обновяване на разписанието на сайта.")
    p.add_argument("--out", default=os.path.join(ROOT, "out", "refresh", "site"))
    p.add_argument("--work", default=os.path.join(ROOT, "out", "refresh"))
    p.add_argument("--url")
    p.add_argument("--zip", help="локален архив вместо изтегляне")
    p.add_argument("--previous", help="адрес или файл на refresh.json от предишното публикуване")
    p.add_argument("--commit", default="")
    p.add_argument("--today", help="ГГГГММДД вместо днешния ден в Europe/Sofia")
    p.add_argument("--skip-unchanged", action="store_true")
    p.add_argument("--allow-drop", action="store_true")
    p.add_argument("--attempts", type=int, default=3)
    p.add_argument("--retry-wait", type=float, default=60)
    args = p.parse_args(argv)
    try:
        return refresh(args)
    except Exception as e:   # и неочаквана грешка дава съобщението и обобщението по-долу
        if not isinstance(e, RefreshError):
            import traceback
            traceback.print_exc()
            e = RefreshError("неочаквана грешка: %s: %s" % (type(e).__name__, e))
        log("ОБНОВЯВАНЕТО СПРЯ: %s" % e)
        log("Публикуваният сайт не се променя.")
        gh_output(publish="false")
        gh_summary(["**Обновяването спря.** " + str(e).replace("\n", "<br>"), "", "Публикуваният сайт не е променен."])
        return 1


if __name__ == "__main__":
    sys.exit(main())

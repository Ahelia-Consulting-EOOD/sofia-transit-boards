"""Пътят пеша между метростанциите и наземните им спирки по решения Р-1 и Р-2 (docs/decisions.md).

Кои спирки са към коя станция и буквите им идват от Приложение № 2 към Решение № 284 на
Столичния общински съвет и от поправките (pipeline/council.py, Р-2). Тук се смятат само
метрите, времето и изходът.

Употреба (една команда преизчислява всичко):
  python3 -I pipeline/connectivity.py [config] [core.json] [connect.json]
По подразбиране: pipeline/connectivity.json, site/data/core.json, site/data/connect.json.

Стъпки:
  1. Пешеходната мрежа се чете от извадката на мрежата в хранилището (networkFile,
     sources/osm/walk-network.json.gz), направена от файла PBF на Geofabrik (osmFile) с
     pipeline/walk_extract.py, и се реже до правоъгълник около всички изходи плюс
     searchM + 100 м, както при четене направо от PBF.
  2. Всеки изход (location_type 2) и всяка наземна спирка се закачат за най-близкия
     участък от най-голямата свързана част на мрежата.
  3. От всеки изход се пуска алгоритъмът на Дейкстра до searchM.
  4. Пътят до спирката е пътят от най-близкия изход на станцията или групата. Времето е
     път / walkSpeed + baseSeconds. Спирка, до която мрежата не стига в searchM, получава
     разстоянието по права до най-близкия изход и знак "straight". maxWalkM вече не избира
     спирки; отчетът показва спирките от списъка, които са по-далеч.
  5. Номерата на изходите са от Уикипедия (pipeline/wikipedia.py, решение Р-3); входовете
     без номер оттам получават условен номер. При голяма станция спирката получава и други
     изходи по правилото на Р-3 (exitSpreadM, exitGainM, maxExits).
  6. Изходите от поправките (pipeline/overrides.json) заменят изчислените, които остават в
     полето "auto". До connect.json се пише и editor.json с данните на редактора
     site/editor.html.
"""
import gzip, heapq, json, math, os, re, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import osm_pbf  # noqa: E402
import council  # noqa: E402
import wikipedia  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
R_EARTH = 6371008.8
LAT0 = 42.7   # София; проекцията е равноъгълно-правоъгълна, грешката е под 0,1 % на 20 км
KX = math.cos(math.radians(LAT0)) * math.pi / 180 * R_EARTH
KY = math.pi / 180 * R_EARTH

# ---------------------------------------------------------- пешеходен филтър
WALK = {"footway", "pedestrian", "path", "steps", "living_street", "residential", "service",
        "unclassified", "tertiary", "tertiary_link", "secondary", "secondary_link", "primary",
        "primary_link", "track", "corridor", "platform", "road", "cycleway", "elevator"}
NEEDS_FOOT = {"trunk", "trunk_link", "bridleway"}   # само с изрично разрешение или тротоар
FOOT_OK = {"yes", "designated", "permissive"}


def walkable(tags):
    """Дали линия от OSM е пешеходна. Изключват се магистралите, строящите се и
    проектните пътища, foot=no/private/use_sidepath и access=no/private без разрешение
    за пешеходци. Пътищата клас trunk се приемат само с foot=yes или с тротоар."""
    hw = tags.get("highway", "")
    foot = tags.get("foot", "")
    if foot in ("no", "private", "use_sidepath"):
        return False
    if tags.get("access") in ("no", "private") and foot not in FOOT_OK:
        return False
    if hw in WALK:
        return True
    if hw in NEEDS_FOOT:
        side = {tags.get(k, "") for k in ("sidewalk", "sidewalk:both", "sidewalk:left", "sidewalk:right")}
        return foot in FOOT_OK or bool(side & {"both", "left", "right", "yes", "separate"})
    return False


def snappable(tags):
    """Към кои линии се закачат изходите и спирките: всички пешеходни без подземните
    и закритите (tunnel, indoor, отрицателно level или layer), стълбите, асансьорите
    и коридорите. Иначе спирка над подлез може да се закачи за подлеза под нея."""
    if tags.get("highway") in ("steps", "elevator", "corridor"):
        return False
    if tags.get("tunnel", "no") != "no" or tags.get("indoor", "no") != "no":
        return False
    for k in ("level", "layer"):
        v = tags.get(k, "").split(";")[0].strip()
        try:
            if float(v) < 0:
                return False
        except ValueError:
            pass
    return True


# ------------------------------------------------------------------ геометрия
def xy(lat, lon):
    return ((lon - 23.32) * KX, (lat - LAT0) * KY)


def dist(a, b):
    return math.hypot(a[0] - b[0], a[1] - b[1])


class Graph:
    """Неориентиран граф с дължини в метри и решетъчен индекс на участъците."""

    CELL = 50.0

    def __init__(self, coords, ways):
        """coords: id -> (x, y) в метри; ways: списъци от id на последователни точки или
        двойки (списък, може_да_се_закача). Към участъци с може_да_се_закача = False
        (подлези, стълби, коридори) не се закачат точки, но пътят минава по тях."""
        self.pt = dict(coords)
        self.adj = {}
        seen, self.no_snap = set(), set()
        for w in ways:
            nodes, snap = (w, True) if not isinstance(w, tuple) else w
            for a, b in zip(nodes, nodes[1:]):
                if a == b or (a, b) in seen or (b, a) in seen:
                    continue
                seen.add((a, b))
                if not snap:
                    self.no_snap.add((a, b))
                d = dist(self.pt[a], self.pt[b])
                self.adj.setdefault(a, []).append((b, d))
                self.adj.setdefault(b, []).append((a, d))
        self.edges = sorted(seen)
        self._component()
        self.grid = {}
        for k, (a, b) in enumerate(self.edges):
            if a not in self.main or (a, b) in self.no_snap:
                continue
            (x1, y1), (x2, y2) = self.pt[a], self.pt[b]
            for cx in range(int(math.floor(min(x1, x2) / self.CELL)), int(math.floor(max(x1, x2) / self.CELL)) + 1):
                for cy in range(int(math.floor(min(y1, y2) / self.CELL)), int(math.floor(max(y1, y2) / self.CELL)) + 1):
                    self.grid.setdefault((cx, cy), []).append(k)
        self._next_virtual = -1

    def _component(self):
        """Най-голямата свързана част; закачането става само към нея, за да не се
        хване точка за откъснато парче (напр. недовършен тротоар)."""
        comp, best = set(), set()
        for start in sorted(self.adj):
            if start in comp:
                continue
            part, stack = {start}, [start]
            while stack:
                u = stack.pop()
                for v, _ in self.adj[u]:
                    if v not in part:
                        part.add(v)
                        stack.append(v)
            comp |= part
            if len(part) > len(best):
                best = part
        self.main = best

    def nearest_edge(self, p, max_r=400.0):
        """(отстояние, участък, t) за най-близкия участък на точката p."""
        r = self.CELL
        while r <= max_r * 2:
            cx, cy = int(math.floor(p[0] / self.CELL)), int(math.floor(p[1] / self.CELL))
            n = int(math.ceil(r / self.CELL))
            best = None
            for i in range(cx - n, cx + n + 1):
                for j in range(cy - n, cy + n + 1):
                    for k in self.grid.get((i, j), ()):
                        a, b = self.edges[k]
                        d, t = seg_dist(p, self.pt[a], self.pt[b])
                        if best is None or (d, k) < (best[0], best[1]):
                            best = (d, k, t)
            if best is not None and best[0] <= r:
                return best
            r *= 2
        return None

    def attach(self, points):
        """Закача точки (ключ -> (x, y)) за мрежата. Връща ключ -> (възел, отстояние в м).
        Точките върху един участък се нареждат по t и участъкът се разделя на верига."""
        on_edge, out = {}, {}
        for key, p in sorted(points.items()):
            hit = self.nearest_edge(p)
            if hit is None:
                continue
            d, k, t = hit
            v = self._next_virtual
            self._next_virtual -= 1
            a, b = self.edges[k]
            (x1, y1), (x2, y2) = self.pt[a], self.pt[b]
            self.pt[v] = (x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)
            on_edge.setdefault(k, []).append((t, v))
            out[key] = (v, d)
        for k, vs in on_edge.items():
            a, b = self.edges[k]
            self._unlink(a, b)
            chain = [a] + [v for _, v in sorted(vs)] + [b]
            for u, w in zip(chain, chain[1:]):
                d = dist(self.pt[u], self.pt[w])
                self.adj.setdefault(u, []).append((w, d))
                self.adj.setdefault(w, []).append((u, d))
        return out

    def _unlink(self, a, b):
        self.adj[a] = [(v, d) for v, d in self.adj[a] if v != b]
        self.adj[b] = [(v, d) for v, d in self.adj[b] if v != a]

    def dijkstra(self, src, limit):
        """Най-къси разстояния от src до всички възли не по-далеч от limit метра."""
        best = {src: 0.0}
        heap = [(0.0, src)]
        while heap:
            d, u = heapq.heappop(heap)
            if d > best.get(u, math.inf):
                continue
            for v, w in self.adj.get(u, ()):
                nd = d + w
                if nd <= limit and nd < best.get(v, math.inf):
                    best[v] = nd
                    heapq.heappush(heap, (nd, v))
        return best


def seg_dist(p, a, b):
    """Разстояние от p до отсечката ab и параметърът t в [0, 1] на петата."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    ll = dx * dx + dy * dy
    t = 0.0 if ll == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / ll))
    q = (a[0] + dx * t, a[1] + dy * t)
    return dist(p, q), t


# ------------------------------------------------------------------ правила
def bearing(center, p):
    """Посока от center към p в градуси по часовниковата стрелка от север."""
    return math.degrees(math.atan2(p[0] - center[0], p[1] - center[1])) % 360


def number_exits(stations, groups):
    """Номер на изход: станциите от една група за общо табло се номерират подред
    (в реда от конфигурацията), а изходите на всяка станция — по часовниковата стрелка
    от север около точката на станцията в GTFS. Връща id на изход -> номер."""
    by_id = {s["id"]: s for s in stations}
    order, done = [], set()
    for g in groups:
        order.append([sid for sid in g if sid in by_id])
        done.update(g)
    order += [[s["id"]] for s in stations if s["id"] not in done]
    nums = {}
    for g in order:
        n = 0
        for sid in g:
            st = by_id[sid]
            c = xy(st["lat"], st["lon"])
            for e in sorted(st["entrances"], key=lambda e: (bearing(c, xy(e["lat"], e["lon"])), e["id"])):
                n += 1
                nums[e["id"]] = n
    return nums


def more_exits(by_num, pos, spread, cfg):
    """Изходите на една спирка по правило Р-3. by_num: номер на изход -> метри пеша до
    спирката; pos: номер -> точки на входовете му; spread: най-голямото разстояние между два
    входа на станцията или групата.

    Първият изход е най-близкият. Когато spread е поне exitSpreadM, се добавя всеки друг изход
    e, за който пътникът, излязъл от e, пести поне exitGainM метра пред всеки друг изход f,
    до който би стигнал под земята: път(e) + exitGainM <= път(f) + разстояние(e, f) по права.
    Изходите са най-много maxExits, подредени по пътя пеша."""
    first = min(by_num, key=lambda n: (by_num[n], n))
    out = [first]
    if spread < cfg["exitSpreadM"]:
        return out
    gap = lambda a, b: min(dist(p, q) for p in pos[a] for q in pos[b])
    more = [(w, n) for n, w in by_num.items() if n != first and
            all(w + cfg["exitGainM"] <= wf + gap(n, f) for f, wf in by_num.items() if f != n)]
    return out + [n for _, n in sorted(more)[:cfg["maxExits"] - 1]]


# ------------------------------------------------------------------ изчисление
def exits_bbox(exits_ll, margin_m):
    """Правоъгълникът (юг, запад, север, изток) около всички изходи плюс margin_m метра."""
    lats = [p[0] for p in exits_ll]
    lons = [p[1] for p in exits_ll]
    dlat = margin_m / KY
    dlon = margin_m / KX
    return (min(lats) - dlat, min(lons) - dlon, max(lats) + dlat, max(lons) + dlon)


def load_osm(pbf, exits_ll, margin_m):
    bbox = exits_bbox(exits_ll, margin_m)
    nodes, ways = osm_pbf.extract(pbf, bbox, walkable)
    return nodes, ways, bbox


# Таговете, които walkable и snappable четат; само те се пазят в извадката на мрежата.
NETWORK_TAGS = ("highway", "foot", "access", "sidewalk", "sidewalk:both", "sidewalk:left",
                "sidewalk:right", "tunnel", "indoor", "level", "layer")


def clip(nodes, ways, bbox):
    """Реже вече извлечена мрежа до по-малък правоъгълник по същото правило като
    osm_pbf.extract: точките в bbox, а всяка линия на части от поне две последователни
    точки в bbox. Резултатът е същият, както ако линиите се извлекат от PBF направо с bbox,
    защото всяка част в по-малкия правоъгълник лежи изцяло в една част в по-големия."""
    s, w, n, e = bbox
    inside = {k for k, (la, lo) in nodes.items() if s <= la <= n and w <= lo <= e}
    out = []
    for wid, refs, tags in ways:
        run = []
        for ref in list(refs) + [None]:
            if ref is not None and ref in inside:
                run.append(ref)
                continue
            if len(run) >= 2:
                out.append((wid, run, tags))
            run = []
    out.sort(key=lambda x: (x[0], x[1][0]))
    used = {k for _, rs, _ in out for k in rs}
    return {k: nodes[k] for k in sorted(used)}, out


def read_network(path):
    """Чете извадката на пешеходната мрежа (JSON, компресиран с gzip), която пише
    pipeline/walk_extract.py. Връща (заглавие, nodes, ways) във вида на osm_pbf.extract."""
    with gzip.open(path, "rt", encoding="utf-8") as f:
        net = json.load(f)
    if net.get("format") != 1:
        raise ValueError("непознат формат на извадката %r" % net.get("format"))
    nodes = {k: (la, lo) for k, la, lo in net["nodes"]}
    ways = [(wid, refs, tags) for wid, refs, tags in net["ways"]]
    head = {k: v for k, v in net.items() if k not in ("nodes", "ways")}
    return head, nodes, ways


def load_network(path, exits_ll, margin_m):
    """Същото като load_osm, но от извадката на мрежата. Спира с ValueError, когато
    правоъгълникът около изходите излиза от правоъгълника на извадката, защото тогава
    в извадката може да липсват пътища и връзките няма да са верни."""
    head, nodes, ways = read_network(path)
    bbox = exits_bbox(exits_ll, margin_m)
    s, w, n, e = head["bbox"]
    if not (s <= bbox[0] and w <= bbox[1] and bbox[2] <= n and bbox[3] <= e):
        raise ValueError("изходите на метрото излизат от правоъгълника на извадката %s; "
                         "извадката се прави отново с pipeline/walk_extract.py" % os.path.relpath(path, ROOT))
    nodes, ways = clip(nodes, ways, bbox)
    return nodes, ways, bbox, head


def compute(core, cfg, nodes, ways, plan, numbering=None):
    """Чистото изчисление, без файлове. nodes: osm id -> (lat, lon); ways: (id, refs, tags).

    plan: id на група -> {"stations": [id на станция], "stops": [{"code", "stops", "letter",
    по желание "exits"}]}. Кои спирки са към коя станция и буквите им идват от решението на
    Столичния общински съвет и от поправките (pipeline/council.py). Тук правилото Р-1 дава само
    пътя пеша: метрите, времето и най-близкия изход, а правилото Р-3 дава другите изходи при
    голяма станция. numbering: id на вход -> {"num", "conditional"} (pipeline/wikipedia.py);
    без него входовете се номерират по часовниковата стрелка и всички номера са условни.
    Станция, която не е в plan, няма спирки."""
    search, speed, base = cfg["searchM"], cfg["walkSpeed"], cfg["baseSeconds"]
    g = Graph({n: xy(*ll) for n, ll in nodes.items()}, [(w[1], snappable(w[2])) for w in ways])
    stations = core["stations"]
    stop_by_id = {s["id"]: s for s in core["stops"]}
    group_of = {}
    for gid, grp in plan.items():
        for sid in grp["stations"]:
            group_of[sid] = gid
    groups = [grp["stations"] for grp in plan.values() if len(grp["stations"]) > 1]
    exits = {e["id"]: (st["id"], e) for st in stations for e in st["entrances"]}
    ex_xy = {eid: xy(e["lat"], e["lon"]) for eid, (_, e) in exits.items()}
    wanted = {sid for grp in plan.values() for x in grp["stops"] for sid in x["stops"]}
    near = {sid: xy(stop_by_id[sid]["lat"], stop_by_id[sid]["lon"]) for sid in sorted(wanted)}
    points = {("e", k): v for k, v in ex_xy.items()}
    points.update({("s", k): v for k, v in near.items()})
    att = g.attach(points)
    if numbering is None:
        numbering = {k: {"num": n, "conditional": True} for k, n in number_exits(stations, groups).items()}
    nums = {k: v["num"] for k, v in numbering.items()}

    # пътят пеша от всеки изход на групата до всяка нейна спирка
    walk = {}   # (група, stop id) -> {изход: метри}
    unattached = []
    group_stops = {gid: {sid for x in grp["stops"] for sid in x["stops"]} for gid, grp in plan.items()}
    for eid in sorted(exits):
        if ("e", eid) not in att:
            unattached.append(eid)
            continue
        gid = group_of.get(exits[eid][0])
        if gid is None:
            continue
        v, off = att[("e", eid)]
        dd = g.dijkstra(v, search)
        for stop in group_stops[gid]:
            if ("s", stop) in att and att[("s", stop)][0] in dd:
                u, off2 = att[("s", stop)]
                walk.setdefault((gid, stop), {})[eid] = off + dd[u] + off2

    out_st, out_stops = {}, {}
    for st in stations:
        gid = group_of.get(st["id"])
        key_g = plan[gid]["stations"] if gid else [st["id"]]
        members = [x for x in stations if x["id"] in key_g]
        ex_list = sorted(((nums[e["id"]], e, x["id"]) for x in members for e in x["entrances"]),
                         key=lambda t: t[0])
        entry = {"exits": [dict({"id": e["id"], "num": n, "name": e["name"]},
                                **({"conditional": True} if numbering[e["id"]]["conditional"] else {}),
                                **({"station": sid} if len(key_g) > 1 else {})) for n, e, sid in ex_list],
                 "stops": []}
        pos = {}
        for n, e, _ in ex_list:
            pos.setdefault(n, []).append(ex_xy[e["id"]])
        spread = max((dist(a, b) for ps in pos.values() for qs in pos.values() for a in ps for b in qs), default=0)
        for x in (plan[gid]["stops"] if gid else []):
            for stop in x["stops"]:
                ways_m = walk.get((gid, stop), {})
                if ways_m:
                    by_num = {}
                    for e, m in ways_m.items():
                        by_num[nums[e]] = min(by_num.get(nums[e], math.inf), m)
                    found = more_exits(by_num, pos, spread, cfg)
                    m = by_num[found[0]]
                else:   # няма път в мрежата до границата: разстоянието по права до най-близкия изход
                    p = near[stop]
                    m, num = min((dist(p, ex_xy[e["id"]]), n) for n, e, _ in ex_list) if ex_list else (0, None)
                    found = [num] if num else []
                rec = {"stop": stop, "letter": x["letter"],
                       "exits": list(x["exits"]) if "exits" in x else found,
                       "walkM": round(m), "walkS": round(m / speed + base)}
                if "exits" in x:   # поправка от човек: изчислените изходи остават за редактора
                    bad = [n for n in x["exits"] if n not in pos]
                    if bad:
                        raise ValueError("поправката дава на спирка %s изходи %s, които станция %s няма" % (
                            x.get("code", stop), ", ".join(map(str, bad)), key_g[0]))
                    if rec["exits"] != found:
                        rec["auto"] = found
                if not ways_m:
                    rec["straight"] = True
                entry["stops"].append(rec)
                out_stops.setdefault(stop, [])
                if st["id"] not in out_stops[stop]:
                    out_stops[stop].append(st["id"])
        if len(key_g) > 1:
            entry["group"] = list(key_g)
        if gid and plan[gid].get("setAside"):
            # редовете на приложението, които не стигат до плаката, с причината (pipeline/council.py)
            entry["setAside"] = [dict(x) for x in plan[gid]["setAside"]]
        out_st[st["id"]] = entry
    return out_st, {k: sorted(v) for k, v in sorted(out_stops.items())}, unattached


def future_entries(posters, future):
    """Записите на бъдещите станции с плакат в connect.json (раздел "future"). posters е
    резултатът на council.future_posters, а future е site/data/future.json, откъдето идват
    английското име и линиите. Ключът е английското име с малки букви и тирета; изходи и
    път пеша няма, защото станцията още не е построена."""
    out = {}
    for name, rows in posters.items():
        lines = [l for l in future["lines"] if any(s["name"] == name and not s.get("station") for s in l["stations"])]
        if not lines:
            raise ValueError("бъдещата станция „%s“ я няма в site/data/future.json" % name)
        st = next(s for s in lines[0]["stations"] if s["name"] == name)
        key = re.sub(r"[^a-z0-9]+", "-", st["nameEn"].lower()).strip("-")
        out[key] = {"name": name, "nameEn": st["nameEn"], "lines": [l["id"] for l in lines],
                    "stops": [{"stop": sid, "letter": r["letter"]} for r in rows for sid in r["stops"]]}
    return out


def main(argv):
    cfg_path = argv[1] if len(argv) > 1 else os.path.join(ROOT, "pipeline", "connectivity.json")
    core_path = argv[2] if len(argv) > 2 else os.path.join(ROOT, "site", "data", "core.json")
    out_path = argv[3] if len(argv) > 3 else os.path.join(ROOT, "site", "data", "connect.json")
    with open(cfg_path, encoding="utf-8") as f:
        cfg = json.load(f)
    with open(core_path, encoding="utf-8") as f:
        core = json.load(f)
    print(json.dumps(run(cfg, core, out_path), ensure_ascii=False))


MAP_PAGE = "https://download.geofabrik.de/europe/bulgaria.html"


def run(cfg, core, out_path):
    """Смята връзките от извадката на мрежата (cfg["networkFile"]) и пише connect.json.
    Картата е тази, от която е направена извадката; заглавието ѝ дава датата и файла."""
    t0 = time.time()
    exits_ll = [(e["lat"], e["lon"]) for s in core["stations"] for e in s["entrances"]]
    nodes, ways, _, head = load_network(os.path.join(ROOT, cfg["networkFile"]), exits_ll, cfg["searchM"] + 100)
    ccfg, rows, overrides = council.load()
    plan = council.resolve(ccfg, rows, overrides, core["stops"], core["stations"])["groups"]
    wcfg, pages = wikipedia.load()
    groups = [g["stations"] for g in plan.values() if len(g["stations"]) > 1]
    numbering, _ = wikipedia.exit_numbers(core["stations"], groups, wcfg, pages)
    stations, stops, unattached = compute(core, cfg, nodes, ways, plan, numbering)
    with open(os.path.join(os.path.dirname(out_path), "future.json"), encoding="utf-8") as f:
        future = future_entries(council.future_posters(ccfg, rows, core["stops"]), json.load(f))
    src = head["source"]
    params = {"maxWalkM": cfg["maxWalkM"], "searchM": cfg["searchM"], "walkSpeed": cfg["walkSpeed"], "baseSeconds": cfg["baseSeconds"],
              "exitSpreadM": cfg["exitSpreadM"], "exitGainM": cfg["exitGainM"], "maxExits": cfg["maxExits"],
              "exitSource": wcfg["articles"],
              "mapDate": src["mapDate"], "mapSource": os.path.basename(src["file"]),
              # страницата, от която pipeline/osm_fetch.py сваля извадката; самият файл PBF не е в хранилището
              "mapUrl": MAP_PAGE}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({"params": params, "stations": stations, "stops": stops, "future": future}, f, ensure_ascii=False,
                  separators=(",", ":"))
    # данните на редактора site/editor.html: приложението без поправките и самите поправки
    with open(os.path.join(os.path.dirname(out_path), "editor.json"), "w", encoding="utf-8") as f:
        json.dump(council.editor_data(ccfg, rows, overrides, core["stops"], core["stations"]), f,
                  ensure_ascii=False, separators=(",", ":"))
    pairs = sum(len(v["stops"]) for k, v in stations.items() if "group" not in v or v["group"][0] == k)
    multi = sum(1 for k, v in stations.items() if "group" not in v or v["group"][0] == k
                for x in v["stops"] if len(x["exits"]) > 1)
    wiki = sum(1 for v in numbering.values() if not v["conditional"])
    return {"mapDate": src["mapDate"], "osmNodes": len(nodes), "osmWays": len(ways),
            "entrances": len(numbering), "entrancesFromWikipedia": wiki, "stopsWithSeveralExits": multi,
            "stations": len(stations), "connectedStops": len(stops), "stationStopPairs": pairs,
            "unattachedExits": unattached, "seconds": round(time.time() - t0, 1)}


if __name__ == "__main__":
    main(sys.argv)

"""Отчет за свързаността по Р-1: таблица по станции, сравнение с двете табла на
Гергин Борисов и с transfers.txt.

Употреба: python3 -I pipeline/connectivity_report.py [feed_dir]
Чете site/data/connect.json и site/data/core.json (пускат се преди това
pipeline/build_data.py и pipeline/connectivity.py). За пропуснатите спирки от таблата
пресмята пътя отново с граница DIAG_M, за да покаже на колко метра са.
"""
import csv, json, os, statistics, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import connectivity  # noqa: E402

ROOT = connectivity.ROOT
DIAG_M = 800

# Прочетено от човек от изображенията на таблата (буква, код на спирка, изходи).
# Самите плакати не са част от публичното хранилище.
POSTERS = {
    "Хан Кубрат (плакат 05-han-kubrat.ai на Гергин Борисов)": {
        "stations": ["M204St"],
        "stops": [("A", "2662", [3]), ("B", "2661", [4]), ("C", "2477", [4])]},
    "Орлов мост и СУ (плакат на стр. 18 от Приложение № 1 към Решение № 810 на Столичния общински съвет)": {
        "stations": ["SUSt", "OMSt"],
        "stops": [("A", "1903", [1]), ("B", "1902", [1, 2]), ("C", "1699", [4]), ("D", "1698", [3]),
                  ("E", "1697", [4]), ("F", "1700", [5]), ("G", "1290", [9, 12]), ("H", "1289", [10]),
                  ("I", "1288", [9, 13]), ("J", "1287", [10, 13])]},
}


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def spearman(a, b):
    def ranks(v):
        order = sorted(range(len(v)), key=lambda i: v[i])
        r = [0.0] * len(v)
        i = 0
        while i < len(v):
            j = i
            while j + 1 < len(v) and v[order[j + 1]] == v[order[i]]:
                j += 1
            for k in range(i, j + 1):
                r[order[k]] = (i + j) / 2
            i = j + 1
        return r
    return statistics.correlation(ranks(a), ranks(b))


def main(feed):
    core = load(os.path.join(ROOT, "site", "data", "core.json"))
    conn = load(os.path.join(ROOT, "site", "data", "connect.json"))
    cfg = load(os.path.join(ROOT, "pipeline", "connectivity.json"))
    stops = {s["id"]: s for s in core["stops"]}
    names = {s["id"]: s["name"] for s in core["stations"]}
    p = conn["params"]
    print("Р-1: най-много %s м от най-близкия изход, %s м/с, %s с базово време; карта %s (%s)"
          % (p["maxWalkM"], p["walkSpeed"], p["baseSeconds"], p["mapDate"], p["mapSource"]))
    print()
    print("%-8s %-40s %6s %6s  %s" % ("станция", "име", "изходи", "спирки", "код:метри/секунди/изход"))
    total = 0
    for sid in sorted(conn["stations"], key=lambda k: names[k]):
        v = conn["stations"][sid]
        own = [e for e in v["exits"] if e.get("station", sid) == sid]
        codes = []
        seen = set()
        for s in v["stops"]:
            c = stops[s["stop"]]["code"] or s["stop"]
            if c in seen:
                continue
            seen.add(c)
            codes.append("%s %s:%d/%d/%s" % (s["letter"], c, s["walkM"], s["walkS"], ",".join(map(str, s["exits"]))))
        total += len(codes)
        grp = " (общо табло с %s)" % "+".join(v["group"]) if "group" in v else ""
        print("%-8s %-40s %6d %6d  %s" % (sid, names[sid][:40], len(own), len(codes), " ".join(codes) + grp))
    print()
    print("Станции без нито една свързана спирка:",
          ", ".join(names[k] for k, v in sorted(conn["stations"].items()) if not v["stops"]) or "няма")
    print()

    # ---------------------------------------------------------------- табла
    pbf = os.path.join(ROOT, cfg["osmFile"])
    exits_ll = [(e["lat"], e["lon"]) for s in core["stations"] for e in s["entrances"]]
    nodes, ways, _ = connectivity.load_osm(pbf, exits_ll, DIAG_M + 100)
    diag_cfg = dict(cfg, maxWalkM=DIAG_M)
    diag, _, _ = connectivity.compute(core, diag_cfg, nodes, ways)
    for title, poster in POSTERS.items():
        sid = poster["stations"][0]
        got = {}
        for s in conn["stations"][sid]["stops"]:
            got.setdefault(stops[s["stop"]]["code"], s)
        far = {}
        for s in diag[sid]["stops"]:
            far.setdefault(stops[s["stop"]]["code"], s)
        want = [c for _, c, _ in poster["stops"]]
        hits = [c for c in want if c in got]
        miss = [c for c in want if c not in got]
        extra = [c for c in got if c not in want]
        print("Табло:", title)
        print("  на таблото: %d спирки; правилото ги възпроизвежда %d, пропуска %d, добавя %d"
              % (len(want), len(hits), len(miss), len(extra)))
        for letter, c, ex in poster["stops"]:
            if c in got:
                s = got[c]
                print("  улучена  %s %s: %d м, %d с, изход %s (на таблото буква %s, изход %s; по правилото буква %s)"
                      % (c, stops[s["stop"]]["name"], s["walkM"], s["walkS"], s["exits"][0], letter,
                         "/".join(map(str, ex)), s["letter"]))
            else:
                s = far.get(c)
                d = ("%d м по мрежата" % s["walkM"]) if s else "над %d м или не е закачена" % DIAG_M
                name = next((x["name"] for x in core["stops"] if x["code"] == c), "?")
                print("  пропусната %s %s: %s (на таблото буква %s, изход %s)"
                      % (c, name, d, letter, "/".join(map(str, ex))))
        for c in extra:
            s = got[c]
            print("  добавена %s %s: %d м, %d с, изход %s, буква %s"
                  % (c, stops[s["stop"]]["name"], s["walkM"], s["walkS"], s["exits"][0], s["letter"]))
        same = sum(1 for letter, c, _ in poster["stops"] if c in got and got[c]["letter"] == letter)
        print("  букви, съвпадащи с таблото: %d от %d" % (same, len(want)))
        print()

    # ---------------------------------------------------------- transfers.txt
    # Сравнението е по таблo (станция или група за общо табло) и по код на спирка
    # (един стълб може да има отделни идентификатори за автобус, трамвай и тролейбус).
    # Броят се само идентификаторите, през които минава линия в периода на разписанието.
    board = {}
    for st in core["stations"]:
        g = conn["stations"][st["id"]].get("group", [st["id"]])
        board[st["id"]] = g[0]
    plat = {pid: board[st["id"]] for st in core["stations"] for pid in st["platforms"]}
    bname = {b: " + ".join(names[x] for x in conn["stations"][b].get("group", [b])) for b in set(board.values())}
    tt, unserved = {}, set()
    with open(os.path.join(feed, "transfers.txt"), encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            to = stops.get(r["to_stop_id"])
            if r["from_stop_id"] not in plat or not to or to["station"]:
                continue
            k = (plat[r["from_stop_id"]], to["code"] or to["id"])
            if not to["routes"]:
                unserved.add(k)
                continue
            t = int(r["min_transfer_time"])
            tt[k] = min(t, tt.get(k, t))
    unserved -= set(tt)
    ours = {}
    for sid, v in conn["stations"].items():
        if board[sid] != sid:
            continue
        for s in v["stops"]:
            k = (sid, stops[s["stop"]]["code"] or s["stop"])
            ours.setdefault(k, s)
    far = {}
    for sid, v in diag.items():
        for s in v["stops"]:
            far.setdefault((board[sid], stops[s["stop"]]["code"] or s["stop"]), s)
    both = sorted(set(ours) & set(tt))
    print("transfers.txt: %d двойки табло -> код на наземна спирка с линии в периода "
          "(най-малкото min_transfer_time от пероните); още %d двойки сочат само спирки без линии"
          % (len(tt), len(unserved)))
    print("  двойки по Р-1: %d; от тях имат ред в transfers.txt: %d" % (len(ours), len(both)))
    if both:
        diff = [tt[k] - ours[k]["walkS"] for k in both]
        ratio = [tt[k] / ours[k]["walkS"] for k in both]
        q = statistics.quantiles(diff, n=4)
        print("  min_transfer_time минус времето по Р-1: медиана %+d с, квартили %+d и %+d с, от %+d до %+d с"
              % (statistics.median(diff), q[0], q[2], min(diff), max(diff)))
        print("  отношение min_transfer_time / време по Р-1: медиана %.2f" % statistics.median(ratio))
        print("  ранкова корелация (Спирман) между метрите по Р-1 и min_transfer_time: %.2f"
              % spearman([ours[k]["walkM"] for k in both], [tt[k] for k in both]))
        within = sum(1 for d in diff if abs(d) <= 60)
        print("  разлика до 60 с: %d от %d двойки" % (within, len(both)))
    cut = cfg["maxWalkM"] / cfg["walkSpeed"] + cfg["baseSeconds"]
    short = sorted(k for k, t in tt.items() if t <= cut)
    missed = [k for k in short if k not in ours]
    print("  двойки в transfers.txt с време до %d с (граничното време по Р-1): %d; свързани по Р-1: %d"
          % (cut, len(short), len(short) - len(missed)))
    code_name = {}
    for x in core["stops"]:
        code_name.setdefault(x["code"] or x["id"], x["name"])
    for k in missed:
        s = far.get(k)
        print("    не е свързана: %s -> %s %s, min_transfer_time %d с, път по мрежата %s"
              % (bname[k[0]], k[1], code_name[k[1]], tt[k], ("%d м" % s["walkM"]) if s else "над %d м" % DIAG_M))
    for k in sorted(k for k in ours if k not in tt):
        print("    свързана, но без ред в transfers.txt: %s -> %s %s, %d м"
              % (bname[k[0]], k[1], code_name[k[1]], ours[k]["walkM"]))

    # ------------------------------------------- съмнителни места в мрежата на OSM
    # Спирка на по-малко от половината граница по права линия от изход, която не е
    # свързана: обикновено липсва връзка в OSM (преход, тротоар) или има истинска
    # преграда. Списъкът е за проверка на място, правилото не се променя.
    print()
    print("Близки по права линия, но несвързани спирки (под %d м по права, над %d м по мрежата):"
          % (cfg["maxWalkM"] // 2, cfg["maxWalkM"]))
    seen = set()
    for st in sorted(core["stations"], key=lambda x: x["id"]):
        b = board[st["id"]]
        for x in core["stops"]:
            if x["station"] or not x["routes"]:
                continue
            code = x["code"] or x["id"]
            if (b, code) in ours or (b, code) in seen:
                continue
            px = connectivity.xy(x["lat"], x["lon"])
            dmin = min((connectivity.dist(px, connectivity.xy(e["lat"], e["lon"])) for e in st["entrances"]),
                       default=1e9)
            if dmin <= cfg["maxWalkM"] / 2:
                seen.add((b, code))
                s2 = far.get((b, code))
                print("  %s -> %s %s: %d м по права, %s по мрежата"
                      % (bname[b], code, x["name"], dmin, ("%d м" % s2["walkM"]) if s2 else "над %d м" % DIAG_M))

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "sources", "gtfs-static", "feed"))

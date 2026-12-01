"""Прави извадката на пешеходната мрежа, от която pipeline/connectivity.py смята връзките.

Употреба: python3 -I pipeline/walk_extract.py [config] [core.json]
По подразбиране: pipeline/connectivity.json и site/data/core.json.

Чете файла PBF на Geofabrik (osmFile), взема пешеходните линии по walkable в
правоъгълник около всички изходи на метрото плюс networkMarginM метра и ги записва в
networkFile (JSON, компресиран с gzip), само с таговете, които правилата четат. Така
ежедневното обновяване на сайта смята връзките за новите спирки без да сваля 171 MB от
Geofabrik. Картата се сменя съзнателно: python3 -I pipeline/osm_fetch.py, нов osmFile в
config, тази команда и python3 -I pipeline/connectivity.py.

Накрая проверява, че извадката, отрязана до правоъгълника на connectivity.py, дава
същите точки и линии като четенето направо от PBF, и спира с грешка, ако не дава.
Извадката е производна база данни на OpenStreetMap и е под ODbL 1.0.
"""
import gzip, hashlib, json, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import connectivity as C  # noqa: E402
import osm_pbf  # noqa: E402

ROOT = C.ROOT
LICENCE = ("ODbL 1.0. Данни © сътрудниците на OpenStreetMap, openstreetmap.org/copyright; "
           "извадка от Geofabrik GmbH, download.geofabrik.de. Производна база данни по ODbL.")


def md5(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main(argv):
    cfg_path = argv[1] if len(argv) > 1 else os.path.join(ROOT, "pipeline", "connectivity.json")
    core_path = argv[2] if len(argv) > 2 else os.path.join(ROOT, "site", "data", "core.json")
    with open(cfg_path, encoding="utf-8") as f:
        cfg = json.load(f)
    with open(core_path, encoding="utf-8") as f:
        core = json.load(f)
    pbf = os.path.join(ROOT, cfg["osmFile"])
    ts = osm_pbf.header(pbf).get("replication_timestamp")
    if not ts:
        raise SystemExit("файлът PBF няма дата на репликация в заглавието")
    exits_ll = [(e["lat"], e["lon"]) for s in core["stations"] for e in s["entrances"]]
    bbox = C.exits_bbox(exits_ll, cfg["networkMarginM"])
    nodes, ways = osm_pbf.extract(pbf, bbox, C.walkable)
    net = {"format": 1, "licence": LICENCE,
           "source": {"file": cfg["osmFile"], "md5": md5(pbf),
                      "mapDate": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts))},
           "bbox": list(bbox), "marginM": cfg["networkMarginM"],
           "nodes": [[k, la, lo] for k, (la, lo) in nodes.items()],
           "ways": [[wid, refs, {k: tags[k] for k in C.NETWORK_TAGS if k in tags}] for wid, refs, tags in ways]}
    out = os.path.join(ROOT, cfg["networkFile"])
    os.makedirs(os.path.dirname(out), exist_ok=True)
    tmp = out + ".part"
    # mtime=0, за да дава еднаква карта еднакви байтове
    with open(tmp, "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=9, mtime=0) as f:
        f.write(json.dumps(net, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))

    # проверка: извадката дава точно това, което connectivity.py би прочел от PBF
    margin = cfg["maxWalkM"] + 100
    want_nodes, want_ways, _ = C.load_osm(pbf, exits_ll, margin)
    got_nodes, got_ways, _, _ = C.load_network(tmp, exits_ll, margin)
    strip = lambda ws: [(w, list(r), {k: t[k] for k in C.NETWORK_TAGS if k in t}) for w, r, t in ws]
    if got_nodes != want_nodes or strip(got_ways) != strip(want_ways):
        os.remove(tmp)
        raise SystemExit("извадката не дава същата мрежа като файла PBF; нищо не е записано")
    os.replace(tmp, out)
    print(json.dumps({"networkFile": cfg["networkFile"], "bytes": os.path.getsize(out),
                      "mapDate": net["source"]["mapDate"], "nodes": len(nodes), "ways": len(ways),
                      "checkedNodes": len(want_nodes), "checkedWays": len(want_ways)}, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv)

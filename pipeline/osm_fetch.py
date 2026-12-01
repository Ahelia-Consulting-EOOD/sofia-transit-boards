"""Сваля извадката на OpenStreetMap за България от Geofabrik в sources/osm/geofabrik/.

Употреба: python3 -I pipeline/osm_fetch.py [base_url] [out_dir]
По подразбиране base_url е https://download.geofabrik.de/europe/bulgaria-latest.osm.pbf,
а out_dir е sources/osm/geofabrik.

Сваля файла и контролната му сума .md5, проверява сумата, чете датата на картата от
заглавието на файла и го преименува на bulgaria-ГГММДД.osm.pbf. Не променя
pipeline/connectivity.json: новата карта се включва съзнателно, като се смени osmFile,
се пусне pipeline/walk_extract.py (извадката на пешеходната мрежа, от която се смятат
връзките и при ежедневното обновяване) и след него pipeline/connectivity.py, защото
връзките зависят от датата на картата.
"""
import hashlib, os, sys, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import osm_pbf  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = "https://download.geofabrik.de/europe/bulgaria-latest.osm.pbf"
UA = {"User-Agent": "pt-prototype/0.1"}


def download(url, path):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=120) as r, open(path, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                return
            f.write(chunk)


def md5(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main(argv):
    url = argv[1] if len(argv) > 1 else URL
    out = argv[2] if len(argv) > 2 else os.path.join(ROOT, "sources", "osm", "geofabrik")
    os.makedirs(out, exist_ok=True)
    tmp = os.path.join(out, "download.osm.pbf.part")
    download(url, tmp)
    req = urllib.request.Request(url + ".md5", headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        want = r.read().decode("ascii", "replace").split()[0].lower()
    got = md5(tmp)
    if got != want:
        os.remove(tmp)
        raise SystemExit("контролната сума не съвпада: %s, очаквана %s" % (got, want))
    ts = osm_pbf.header(tmp).get("replication_timestamp")
    if not ts:
        os.remove(tmp)
        raise SystemExit("файлът няма дата на репликация в заглавието")
    name = "bulgaria-%s.osm.pbf" % time.strftime("%y%m%d", time.gmtime(ts))
    final = os.path.join(out, name)
    os.replace(tmp, final)
    with open(final + ".md5", "w", encoding="ascii") as f:
        f.write("%s  %s\n" % (got, name))
    rel = os.path.relpath(final, ROOT)
    print("карта от %s: %s (md5 %s)" % (time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ts)), rel, got))
    print('за да се ползва: "osmFile": "%s" в pipeline/connectivity.json, после pipeline/connectivity.py' % rel)


if __name__ == "__main__":
    main(sys.argv)

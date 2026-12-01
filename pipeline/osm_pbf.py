"""Четец на OpenStreetMap PBF само със стандартната библиотека на Python.

Форматът е описан в https://wiki.openstreetmap.org/wiki/PBF_Format: файлът е поредица
от блокове [4 байта дължина][BlobHeader][Blob]; Blob съдържа компресиран със zlib
PrimitiveBlock (protobuf). Четат се само нужните полета: точките (DenseNodes и Node)
и линиите (Way) с техните тагове.

extract(pbf, bbox, keep_way) прави два прохода, разпределени по ядрата:
  1. всички точки в правоъгълника bbox;
  2. линиите, за които keep_way(tags) е вярно и които минават през поне една от тях.
"""
import itertools, multiprocessing, os, struct, zlib


# ------------------------------------------------------------------ protobuf
def _varint(buf, pos):
    result = shift = 0
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if b < 0x80:
            return result, pos
        shift += 7


def fields(buf):
    """Дава (номер на поле, стойност) за съобщение protobuf. Стойността е int за
    varint и 64/32-битови полета и memoryview за полета с дължина."""
    buf = memoryview(buf)
    pos, n = 0, len(buf)
    while pos < n:
        key, pos = _varint(buf, pos)
        wire = key & 7
        if wire == 0:
            val, pos = _varint(buf, pos)
        elif wire == 2:
            ln, pos = _varint(buf, pos)
            val = buf[pos:pos + ln]
            pos += ln
        elif wire == 1:
            val = int.from_bytes(buf[pos:pos + 8], "little")
            pos += 8
        elif wire == 5:
            val = int.from_bytes(buf[pos:pos + 4], "little")
            pos += 4
        else:
            raise ValueError("непознат тип на поле %d" % wire)
        yield key >> 3, val


def packed(buf):
    """Пакетиран списък от varint."""
    out = []
    append = out.append
    v = shift = 0
    for b in buf:
        if b < 0x80:
            append(v | (b << shift))
            v = shift = 0
        else:
            v |= (b & 0x7F) << shift
            shift += 7
    return out


def zigzag(vals):
    return [(v >> 1) ^ -(v & 1) for v in vals]


def delta(vals):
    return list(itertools.accumulate(zigzag(vals)))


# ------------------------------------------------------------------ блокове
def blobs(path):
    """Дава (тип, отместване, дължина) на всеки Blob във файла, без да го чете."""
    with open(path, "rb") as f:
        pos = 0
        while True:
            head = f.read(4)
            if len(head) < 4:
                return
            hlen = struct.unpack(">I", head)[0]
            htype, size = None, 0
            for k, v in fields(f.read(hlen)):
                if k == 1:
                    htype = bytes(v).decode()
                elif k == 3:
                    size = v
            start = pos + 4 + hlen
            yield htype, start, size
            f.seek(start + size)
            pos = start + size


def _blob_data(path, start, size):
    with open(path, "rb") as f:
        f.seek(start)
        blob = f.read(size)
    raw = zdata = None
    for k, v in fields(blob):
        if k == 1:
            raw = bytes(v)
        elif k == 3:
            zdata = bytes(v)
    if raw is not None:
        return raw
    if zdata is None:
        raise ValueError("непознато компресиране в блока при байт %d" % start)
    return zlib.decompress(zdata)


def header(path):
    """Заглавието на файла: bbox, програма, отметката от времето на репликацията."""
    for htype, start, size in blobs(path):
        if htype != "OSMHeader":
            continue
        out = {}
        for k, v in fields(_blob_data(path, start, size)):
            if k == 1:
                bb = {kk: (vv >> 1) ^ -(vv & 1) for kk, vv in fields(v)}
                out["bbox"] = [bb.get(i, 0) / 1e9 for i in (1, 2, 3, 4)]  # left right top bottom
            elif k == 16:
                out["writingprogram"] = bytes(v).decode()
            elif k == 32:
                out["replication_timestamp"] = v
            elif k == 34:
                out["replication_base_url"] = bytes(v).decode()
        return out
    return {}


def _block(data):
    strings, groups, gran, lat_off, lon_off = [], [], 100, 0, 0
    for k, v in fields(data):
        if k == 1:
            strings = [bytes(s).decode("utf-8", "replace") for kk, s in fields(v) if kk == 1]
        elif k == 2:
            groups.append(v)
        elif k == 17:
            gran = v
        elif k == 19:
            lat_off = (v >> 1) ^ -(v & 1)
        elif k == 20:
            lon_off = (v >> 1) ^ -(v & 1)
    return strings, groups, gran, lat_off, lon_off


# ------------------------------------------------------------- работници
_BBOX = None
_KEEP_IDS = None
_KEEP_WAY = None


def _nodes_job(job):
    path, start, size = job
    strings, groups, gran, lat_off, lon_off = _block(_blob_data(path, start, size))
    s, w, n, e = _BBOX
    # граници в единиците на блока, за да се сравняват цели числа
    lo_lat, hi_lat = (s * 1e9 - lat_off) / gran, (n * 1e9 - lat_off) / gran
    lo_lon, hi_lon = (w * 1e9 - lon_off) / gran, (e * 1e9 - lon_off) / gran
    out, has_ways = [], False
    for g in groups:
        for k, v in fields(g):
            if k == 2:   # DenseNodes
                ids = lats = lons = None
                for kk, vv in fields(v):
                    if kk == 1:
                        ids = delta(packed(vv))
                    elif kk == 8:
                        lats = delta(packed(vv))
                    elif kk == 9:
                        lons = delta(packed(vv))
                for i, la, lo in zip(ids, lats, lons):
                    if lo_lat <= la <= hi_lat and lo_lon <= lo <= hi_lon:
                        out.append((i, (lat_off + gran * la) / 1e9, (lon_off + gran * lo) / 1e9))
            elif k == 1:   # Node
                nid = la = lo = 0
                for kk, vv in fields(v):
                    if kk == 1:
                        nid = (vv >> 1) ^ -(vv & 1)
                    elif kk == 8:
                        la = (vv >> 1) ^ -(vv & 1)
                    elif kk == 9:
                        lo = (vv >> 1) ^ -(vv & 1)
                if lo_lat <= la <= hi_lat and lo_lon <= lo <= hi_lon:
                    out.append((nid, (lat_off + gran * la) / 1e9, (lon_off + gran * lo) / 1e9))
            elif k == 3:
                has_ways = True
    return out, has_ways


def _ways_job(job):
    path, start, size = job
    strings, groups, *_ = _block(_blob_data(path, start, size))
    try:
        hw = strings.index("highway")
    except ValueError:
        return []
    out = []
    for g in groups:
        for k, v in fields(g):
            if k != 3:
                continue
            wid, keys, vals, refs = 0, None, None, None
            for kk, vv in fields(v):
                if kk == 1:
                    wid = vv
                elif kk == 2:
                    keys = vv
                elif kk == 3:
                    vals = vv
                elif kk == 8:
                    refs = vv
            if keys is None:
                continue
            keys = packed(keys)
            if hw not in keys:
                continue
            tags = {strings[a]: strings[b] for a, b in zip(keys, packed(vals))}
            if not _KEEP_WAY(tags):
                continue
            nodes = delta(packed(refs))
            if any(n in _KEEP_IDS for n in nodes):
                out.append((wid, nodes, tags))
    return out


def _init(bbox, keep_ids, keep_way):
    global _BBOX, _KEEP_IDS, _KEEP_WAY
    _BBOX, _KEEP_IDS, _KEEP_WAY = bbox, keep_ids, keep_way


def extract(path, bbox, keep_way, procs=None):
    """bbox = (юг, запад, север, изток) в градуси. keep_way е функция на ниво модул
    (за да може да се предаде на работниците). Връща (nodes, ways): nodes е речник
    id -> (lat, lon) само за точките на запазените линии в bbox; ways е списък от
    (id, [id на последователни точки в bbox], tags), подреден по id."""
    jobs = [(path, st, sz) for t, st, sz in blobs(path) if t == "OSMData"]
    procs = procs or os.cpu_count() or 1
    ctx = multiprocessing.get_context("fork")
    with ctx.Pool(procs, initializer=_init, initargs=(bbox, None, keep_way)) as pool:
        res = pool.map(_nodes_job, jobs, chunksize=8)
    coords = {}
    way_jobs = []
    for job, (nodes, has_ways) in zip(jobs, res):
        for i, la, lo in nodes:
            coords[i] = (la, lo)
        if has_ways:
            way_jobs.append(job)
    keep = frozenset(coords)
    # fork: работниците наследяват множеството, без да се копира през pickle
    _init(bbox, keep, keep_way)
    with ctx.Pool(procs) as pool:
        res = pool.map(_ways_job, way_jobs, chunksize=4)
    ways = []
    for part in res:
        for wid, nodes, tags in part:
            # линия, която излиза от bbox, се реже на части от последователни точки в него
            run = []
            for n in nodes + [None]:
                if n is not None and n in coords:
                    run.append(n)
                    continue
                if len(run) >= 2:
                    ways.append((wid, run, tags))
                run = []
    ways.sort(key=lambda w: (w[0], w[1][0]))
    used = {n for _, ns, _ in ways for n in ns}
    return {n: coords[n] for n in sorted(used)}, ways

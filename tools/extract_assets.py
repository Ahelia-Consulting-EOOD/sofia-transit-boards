#!/usr/bin/env python3
"""Extract vector assets from Gergin Borisov's Illustrator files.

The .ai files are PDF-compatible. Each page is converted with
`pdftocairo -svg`; this script then keeps only the drawing elements that
fall inside a crop rectangle (in PDF points, origin top left) and writes a
small standalone SVG with just the definitions those elements use
(glyph outlines, clip paths, masks). Text stays as glyph outlines, so the
result looks exactly like the artwork and needs no font.

Usage:
    python3 tools/extract_assets.py            # write every asset in ASSETS
    python3 tools/extract_assets.py --list FILE.ai PAGE X Y W H
                                               # print the elements in a box
    python3 tools/extract_assets.py --colors   # print colours per source page

Only the Python standard library and poppler's pdftocairo are used.

The Illustrator files are not part of the public repository, so the script
runs only on a machine that holds them (the folder AI below). The assets it
wrote are in site/assets/.
"""
import math
import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AI = os.path.join(ROOT, "sources", "gergin-ai")
OUT = os.path.join(ROOT, "site", "assets")
SVGNS = "http://www.w3.org/2000/svg"
XLINK = "http://www.w3.org/1999/xlink"
ET.register_namespace("", SVGNS)
ET.register_namespace("xlink", XLINK)
HREF = "{%s}href" % XLINK

# Asset manifest: output path (relative to site/assets), source file, page,
# crop box x, y, w, h in PDF points (top-left origin), options.
# Options: "bg": keep elements that cover the whole crop box (default: drop
# them, they are page backgrounds); "drop": list of hex colours whose
# elements are removed (for example white halo strokes); "within": keep only
# leaf elements that lie wholly inside the crop box (for icons that touch or
# overlap their neighbours); "keep": list of hex colours, only elements of
# these colours are kept (for the white pictogram inside a coloured circle,
# which boards.css recolours as a CSS mask).
FULL = None
ASSETS = [
    # Metro schematic, version 3 (the one the poster uses for other stations), whole page.
    ("schema/metro-schema-v3.svg", "map-schema-source.ai", 3, FULL, {}),
    # Schematic of the poster "Градски транспорт от тук" (Han Kubrat),
    # top part of the A2 page, including the blue title band.
    ("schema/poster-han-kubrat-schema.svg", "05-han-kubrat.ai", 1,
     (0, 0, 1190.55, 960), {"bg": True}),
    # The end of line 1 (Бизнес парк) reaches into the header row of the
    # poster, right of the title; boards.css places this piece at 835, 955.
    ("schema/poster-han-kubrat-schema-end.svg", "05-han-kubrat.ai", 1,
     (835, 955, 355.55, 108), {}),
    # Board header pictograms (01-slivnitsa page 1).
    ("icons/timetable.svg", "01-slivnitsa.ai", 1, (36, 31, 90, 90), {"within": True}),
    ("icons/metro-logo.svg", "01-slivnitsa.ai", 1, (38.5, 183.5, 87, 87), {"within": True}),
    ("icons/clock.svg", "01-slivnitsa.ai", 1, (610, 321, 44, 44), {"within": True}),
    # Mode circles of the poster header (05-han-kubrat page 1).
    ("icons/mode-tram.svg", "05-han-kubrat.ai", 1, (34.4, 964.9, 89.1, 89.1), {"within": True}),
    ("icons/mode-trolleybus.svg", "05-han-kubrat.ai", 1, (102.3, 964.9, 89.1, 89.1), {"within": True}),
    ("icons/mode-bus.svg", "05-han-kubrat.ai", 1, (170.4, 964.9, 88.8, 88.8), {"within": True}),
    # The white vehicle pictograms alone, from the same mode circles; the
    # boards draw the circle in CSS so that one pictogram serves every colour.
    ("icons/pict-tram.svg", "05-han-kubrat.ai", 1, (34.4, 964.9, 89.1, 89.1),
     {"within": True, "keep": ("#FFFFFF",)}),
    ("icons/pict-trolleybus.svg", "05-han-kubrat.ai", 1, (102.3, 964.9, 89.1, 89.1),
     {"within": True, "keep": ("#FFFFFF",)}),
    ("icons/pict-bus.svg", "05-han-kubrat.ai", 1, (170.4, 964.9, 88.8, 88.8),
     {"within": True, "keep": ("#FFFFFF",)}),
]

NUM = re.compile(r"-?\d*\.?\d+(?:[eE][-+]?\d+)?")


def svg_of(ai, page, cache={}):
    key = (ai, page)
    if key not in cache:
        tmp = tempfile.mkdtemp(prefix="ai-svg-")
        out = os.path.join(tmp, "p%d.svg" % page)
        subprocess.run(["pdftocairo", "-svg", "-f", str(page), "-l", str(page),
                        os.path.join(AI, ai), out], check=True)
        cache[key] = ET.parse(out)
    return cache[key]


def mat_mul(a, b):
    # a, b are (a, b, c, d, e, f) affine matrices; returns a*b.
    return (a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
            a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
            a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5])


IDENT = (1, 0, 0, 1, 0, 0)


def parse_tf(s):
    m = IDENT
    for name, args in re.findall(r"(\w+)\s*\(([^)]*)\)", s or ""):
        v = [float(x) for x in NUM.findall(args)]
        if name == "matrix":
            t = tuple(v)
        elif name == "translate":
            t = (1, 0, 0, 1, v[0], v[1] if len(v) > 1 else 0)
        elif name == "scale":
            t = (v[0], 0, 0, v[1] if len(v) > 1 else v[0], 0, 0)
        else:
            continue
        m = mat_mul(m, t)
    return m


def apply(m, x, y):
    return (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])


def union(a, b):
    if a is None:
        return b
    if b is None:
        return a
    return (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))


def tbox(m, box):
    if box is None:
        return None
    pts = [apply(m, x, y) for x in (box[0], box[2]) for y in (box[1], box[3])]
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return (min(xs), min(ys), max(xs), max(ys))


class Doc:
    def __init__(self, tree):
        self.root = tree.getroot()
        self.ids = {}
        for el in self.root.iter():
            if el.get("id"):
                self.ids[el.get("id")] = el
        self._bb = {}

    def local_box(self, el):
        """Bounding box of an element in its own coordinates (before its
        transform attribute)."""
        tag = el.tag.split("}")[1]
        box = None
        if tag == "path":
            v = [float(x) for x in NUM.findall(re.sub(r"[A-Za-z]", " ", el.get("d", "")))]
            if len(v) >= 2:
                xs, ys = v[0::2], v[1::2]
                box = (min(xs), min(ys), max(xs), max(ys))
            sw = float(el.get("stroke-width", "0") or 0) if el.get("stroke", "none") != "none" else 0
            if box and sw:
                box = (box[0] - sw / 2, box[1] - sw / 2, box[2] + sw / 2, box[3] + sw / 2)
        elif tag == "rect":
            x, y = float(el.get("x", 0)), float(el.get("y", 0))
            box = (x, y, x + float(el.get("width", 0)), y + float(el.get("height", 0)))
        elif tag == "image":
            x, y = float(el.get("x", 0)), float(el.get("y", 0))
            box = (x, y, x + float(el.get("width", 0)), y + float(el.get("height", 0)))
        elif tag == "use":
            ref = self.ids.get(el.get(HREF, "")[1:])
            if ref is not None:
                b = self.box(ref)
                x, y = float(el.get("x", 0)), float(el.get("y", 0))
                if b:
                    box = (b[0] + x, b[1] + y, b[2] + x, b[3] + y)
        elif tag in ("g", "symbol"):
            for ch in el:
                box = union(box, self.box(ch))
        return box

    def box(self, el):
        k = id(el)
        if k not in self._bb:
            b = self.local_box(el)
            cp = re.match(r"url\(#([^)]+)\)", el.get("clip-path", ""))
            if b is not None and cp and cp.group(1) in self.ids:
                c = None
                for ch in self.ids[cp.group(1)]:
                    c = union(c, self.box(ch))
                if c is not None:
                    b = (max(b[0], c[0]), max(b[1], c[1]), min(b[2], c[2]), min(b[3], c[3]))
                    if b[0] > b[2] or b[1] > b[3]:
                        b = None
            self._bb[k] = tbox(parse_tf(el.get("transform")), b)
        return self._bb[k]

    def refs(self, el, acc):
        """Collect ids referenced by el and its subtree, recursively."""
        for sub in el.iter():
            for name, val in sub.attrib.items():
                for rid in re.findall(r"url\(#([^)]+)\)", val):
                    self._add_ref(rid, acc)
                if name == HREF and val.startswith("#"):
                    self._add_ref(val[1:], acc)

    def _add_ref(self, rid, acc):
        if rid in acc or rid not in self.ids:
            return
        acc.add(rid)
        self.refs(self.ids[rid], acc)


def drawing_children(root):
    return [ch for ch in root if not ch.tag.endswith("defs")]


def colour(el):
    for k in ("fill", "stroke"):
        v = el.get(k, "")
        m = re.match(r"rgb\(([\d.]+)%, ([\d.]+)%, ([\d.]+)%\)", v)
        if m:
            return k, "#%02X%02X%02X" % tuple(round(float(x) * 2.55) for x in m.groups())
    return None, None


def prune(doc, el, crop, opts, depth=0):
    """Return a copy of el restricted to the crop, or None."""
    b = doc.box(el)
    if b is None:
        return None
    cx0, cy0, cx1, cy1 = crop
    if b[2] < cx0 or b[0] > cx1 or b[3] < cy0 or b[1] > cy1:
        return None
    covers = b[0] <= cx0 and b[1] <= cy0 and b[2] >= cx1 and b[3] >= cy1
    tag = el.tag.split("}")[1]
    if tag == "g" and len(el):
        m = parse_tf(el.get("transform"))
        inv = invert(m)
        sub_crop = tbox(inv, crop) if inv else crop
        kids = [prune(doc, ch, sub_crop, opts, depth + 1) for ch in el]
        kids = [k for k in kids if k is not None]
        if not kids:
            return None
        new = ET.Element(el.tag, el.attrib)
        new.extend(kids)
        return new
    if covers and not opts.get("bg"):
        return None
    if opts.get("within"):
        t = 0.6
        if b[0] < cx0 - t or b[1] < cy0 - t or b[2] > cx1 + t or b[3] > cy1 + t:
            return None
    k, c = colour(el)
    if c and c in opts.get("drop", ()):
        return None
    if "keep" in opts and c not in opts["keep"]:
        return None
    return el


def invert(m):
    a, b, c, d, e, f = m
    det = a * d - b * c
    if abs(det) < 1e-12:
        return None
    return (d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det)


def round_numbers(text):
    def r(mo):
        s = mo.group(0)
        if "." not in s:
            return s
        v = round(float(s), 2)
        out = ("%.2f" % v).rstrip("0").rstrip(".")
        return "0" if out in ("-0", "") else out
    return re.sub(r"-?\d+\.\d+", r, text)


def write(doc, kids, crop_xywh, out, full_size=None):
    root = doc.root
    acc = set()
    for k in kids:
        doc.refs(k, acc)
    svg = ET.Element("{%s}svg" % SVGNS)
    if full_size:
        w, h = full_size
        svg.set("viewBox", "0 0 %s %s" % (w, h))
    else:
        x, y, w, h = crop_xywh
        svg.set("viewBox", "%g %g %g %g" % (x, y, w, h))
    svg.set("width", "%g" % float(w))
    svg.set("height", "%g" % float(h))
    defs_src = [d for d in root if d.tag.endswith("defs")]
    if acc and defs_src:
        defs = ET.SubElement(svg, "{%s}defs" % SVGNS)
        # Keep the original order of definitions; glyphs are nested in <g>.
        for d in defs_src:
            for el in d.iter():
                if el.get("id") in acc and not any(el is p for p in []):
                    defs.append(el)
        # Remove nested duplicates (a kept def inside another kept def).
        kept = list(defs)
        inner = set()
        for el in kept:
            for sub in el.iter():
                if sub is not el and sub.get("id") in acc:
                    inner.add(id(sub))
        for el in kept:
            if id(el) in inner:
                defs.remove(el)
    svg.extend(kids)
    text = ET.tostring(svg, encoding="unicode")
    text = round_numbers(text)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as fh:
        fh.write('<?xml version="1.0" encoding="UTF-8"?>\n' + text + "\n")
    return os.path.getsize(out)


def extract(rel, ai, page, crop, opts):
    tree = svg_of(ai, page)
    doc = Doc(tree)
    root = doc.root
    out = os.path.join(OUT, rel)
    if crop is None:
        vb = root.get("viewBox").split()
        kids = drawing_children(root)
        size = write(doc, kids, None, out, full_size=(vb[2], vb[3]))
    else:
        x, y, w, h = crop
        box = (x, y, x + w, y + h)
        kids = [prune(doc, ch, box, opts) for ch in drawing_children(root)]
        kids = [k for k in kids if k is not None]
        size = write(doc, kids, crop, out)
    print("%-45s %8d bytes  (%s p%d)" % (rel, size, ai, page))


def list_box(ai, page, x, y, w, h):
    doc = Doc(svg_of(ai, page))
    box = (x, y, x + w, y + h)

    def walk(el, m, depth):
        for ch in el:
            if ch.tag.endswith("defs"):
                continue
            mm = mat_mul(m, parse_tf(ch.get("transform")))
            b = tbox(m, doc.box(ch))
            if b is None or b[2] < box[0] or b[0] > box[2] or b[3] < box[1] or b[1] > box[3]:
                continue
            k, c = colour(ch)
            tag = ch.tag.split("}")[1]
            print("  " * depth + "%s %s %s [%.1f %.1f %.1f %.1f]" % (
                tag, k or "", c or "", b[0], b[1], b[2] - b[0], b[3] - b[1]))
            if tag == "g":
                walk(ch, mm, depth + 1)

    walk(doc.root, IDENT, 0)


def colours():
    import collections
    for ai in sorted(os.listdir(AI)):
        if not ai.endswith(".ai"):
            continue
        n = int(re.search(r"Pages:\s+(\d+)", subprocess.run(
            ["pdfinfo", os.path.join(AI, ai)], capture_output=True, text=True).stdout).group(1))
        for p in range(1, n + 1):
            cnt = collections.Counter()
            for el in svg_of(ai, p).getroot().iter():
                k, c = colour(el)
                if c:
                    op = el.get("fill-opacity", "1")
                    cnt[(k, c)] += 1
            print(ai, p, ", ".join("%s %s×%d" % (k, c, n) for (k, c), n in cnt.most_common()))


def main(argv):
    if len(argv) > 1 and argv[1] == "--list":
        ai, page = argv[2], int(argv[3])
        list_box(ai, page, *[float(v) for v in argv[4:8]])
    elif len(argv) > 1 and argv[1] == "--colors":
        colours()
    else:
        only = argv[1:]
        for a in ASSETS:
            if not only or any(o in a[0] for o in only):
                extract(*a)


if __name__ == "__main__":
    main(sys.argv)

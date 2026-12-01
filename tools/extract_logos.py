#!/usr/bin/env python3
"""Build the three marks on the boards into site/assets/logos/.

Run from the repository root:  python3 -I tools/extract_logos.py [SCAN.pdf]

R810 below is Annex 1 to Decision No 810 of the Sofia Municipal Council
(Protocol No 71 of 05.11.2026). The mascot exists only in a 48-page PDF scan
of that annex, which this repository does not contain. Pass the path of the
scan as SCAN.pdf to rebuild the mascot as well; without it the script rebuilds
the other two marks, which need only sources/logos/, and leaves mascot.png as
it is.

Standard library only, plus `pdftoppm` (poppler) for the scan crop. Each
output names its source below; sources/logos/*.txt record where and when the
downloaded originals were fetched and under which terms.

  sofia-arms.svg  Coat of arms of Sofia Municipality, monochrome line version
                  as on the R810 notice cards (pages 19-36). Derived from the
                  public-domain vector sources/logos/BG_Sofia_coa.svg (Commons,
                  vectorised from the municipality's print PDF): the outline
                  colour (#231f20) and the gold motto letters (#b88208) become
                  the lines, every coloured fill is cut out, so later fills
                  still hide the lines they cover. The file is black on
                  transparent; the CSS uses it as a mask and paints it in the
                  text colour, so it also works light on dark.
  cgm.svg         Logo of the Urban Mobility Centre, copied from
                  sources/logos/umc.svg (sofiatraffic.bg). The duplicated paths
                  are dropped, a white disc is put behind them so the C stays
                  white on yellow, blue or photo backgrounds, and the viewBox
                  is cut to the circle.
  mascot.png      The inspector figure of the night board ("Линия с постоянен
                  контрол"), R810 page 15. It exists only in the scan; the
                  page background is a 150 ppi JPEG, rendered here at 300 dpi.
                  The white page and the blue box around the figure are made
                  transparent by flood fill from the crop border.
"""

import os
import re
import struct
import subprocess
import sys
import tempfile
import zlib
from collections import deque

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'sources', 'logos')
OUT = os.path.join(ROOT, 'site', 'assets', 'logos')

# --- coat of arms ----------------------------------------------------------

ARMS_SRC = 'BG_Sofia_coa.svg'
ARMS_LINE_FILLS = {'#231f20', '#b88208'}


def build_arms():
    s = open(os.path.join(SRC, ARMS_SRC), encoding='utf-8').read()
    vb = re.search(r'viewBox="([^"]+)"', s).group(1)
    body = '<g transform' + s.split('<g transform', 1)[1].rsplit('</svg>', 1)[0]
    body = re.sub(r'\sid="[^"]*"', '', body)

    def fill(m):
        return 'fill:' + ('#fff' if m.group(1).lower() in ARMS_LINE_FILLS else '#000')
    body = re.sub(r'fill:(#[0-9a-fA-F]{6})', fill, body)
    # The clip path of the original page stays; its id is restored.
    defs = re.search(r'<clipPath id="clipPath831".*?</clipPath>', s, re.S).group(0)
    body = body.replace('clip-path="url(#clipPath831)"', 'clip-path="url(#c)"')
    defs = defs.replace('id="clipPath831"', 'id="c"').replace(' id="path829"', '')
    out = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="%s">'
           '<!-- Derived by tools/extract_logos.py from sources/logos/%s (public domain). -->'
           '<defs>%s<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="100%%" height="100%%">%s</mask></defs>'
           '<rect width="100%%" height="100%%" fill="#000" mask="url(#m)"/></svg>\n') % (vb, ARMS_SRC, defs, body)
    write(os.path.join(OUT, 'sofia-arms.svg'), out.encode('utf-8'))
    return 'sofia-arms.svg  viewBox %s' % vb


# --- Urban Mobility Centre logo --------------------------------------------

CGM_SRC = 'umc.svg'
# Circle of the mark in the 500 x 500 viewBox of umc.svg (outer edges of the
# two half-ring paths): x 37 .. 462.7, y 36.12 .. 461.93.
CGM_CX, CGM_CY, CGM_R = 249.85, 249.03, 212.9


def build_cgm():
    s = open(os.path.join(SRC, CGM_SRC), encoding='utf-8').read()
    colours = dict(re.findall(r'\.(fil\d)\s*\{fill:(#[0-9A-Fa-f]{6})', s))
    paths, seen = [], set()
    for cls, d in re.findall(r'<path class="(fil\d)" d="([^"]+)"', s):
        if (cls, d) not in seen:
            seen.add((cls, d))
            paths.append('<path fill="%s" d="%s"/>' % (colours[cls], d))
    pad = 0.5
    vb = '%.2f %.2f %.2f %.2f' % (CGM_CX - CGM_R - pad, CGM_CY - CGM_R - pad, 2 * (CGM_R + pad), 2 * (CGM_R + pad))
    out = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="%s">'
           '<!-- Copied by tools/extract_logos.py from sources/logos/%s (sofiatraffic.bg); white disc added behind. -->'
           '<circle cx="%s" cy="%s" r="%s" fill="#fff"/>%s</svg>\n') % (
        vb, CGM_SRC, CGM_CX, CGM_CY, CGM_R - 1.5, ''.join(paths))
    write(os.path.join(OUT, 'cgm.svg'), out.encode('utf-8'))
    return 'cgm.svg  viewBox %s, %d paths' % (vb, len(paths))


# --- mascot ------------------------------------------------------------------

MASCOT_PAGE = 15
MASCOT_DPI = 300
# Crop box in pixels at 300 dpi on page 15 (x, y, width, height); the night
# board's blue box starts at x 875, y 1150 (210 pt, 276 pt).
MASCOT_BOX = (905, 1080, 405, 570)
WHITE_MIN = 215          # page white: every channel at least this
BOX_BLUE = (14, 28, 99)  # box colour in the scan
BOX_TOL = 30             # max channel difference from BOX_BLUE


def read_ppm(path):
    b = open(path, 'rb').read()
    magic, w, h, maxv, px = b.split(maxsplit=4)
    assert magic == b'P6' and maxv == b'255'
    return int(w), int(h), px


def flood(w, h, ok, alpha, seeds=None):
    q = deque(seeds or ())
    if seeds is None:
        for x in range(w):
            q.extend([(x, 0), (x, h - 1)])
        for y in range(h):
            q.extend([(0, y), (w - 1, y)])
    while q:
        x, y = q.popleft()
        i = y * w + x
        if alpha[i] == 0 or not ok(i):
            continue
        alpha[i] = 0
        if x > 0: q.append((x - 1, y))
        if x < w - 1: q.append((x + 1, y))
        if y > 0: q.append((x, y - 1))
        if y < h - 1: q.append((x, y + 1))


JACKET_TOP = 250         # crop rows above this hold the head
NECK_SEED = (186, 272)   # a box pixel between head and collar (crop pixels)
NECK_BOUND = (110, 300, 290)  # x from, x to, last row of that neck fill


def jacket_spans(w, h, px):
    """Row spans of the convex hull of the jacket's dark navy pixels."""
    pts = sorted({(i % w, i // w) for i in range(JACKET_TOP * w, w * h)
                  if px[3 * i + 2] < 75 and px[3 * i] < 40 and px[3 * i + 1] < 40})

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = lower[:-1] + upper[:-1]
    spans = {}
    for k in range(len(hull)):
        (x0, y0), (x1, y1) = hull[k], hull[(k + 1) % len(hull)]
        for y in range(min(y0, y1), max(y0, y1) + 1):
            x = x0 if y0 == y1 else x0 + (x1 - x0) * (y - y0) / (y1 - y0)
            lo, hi = spans.get(y, (x, x))
            spans[y] = (min(lo, x), max(hi, x))
    return spans


def thin(i, w, h, alpha):
    x, y = i % w, i // w
    for dx, dy in ((0, 1), (1, 0)):
        for r in (1, 2, 3):
            a, b = (x - dx * r, y - dy * r), (x + dx * r, y + dy * r)
            if all(0 <= p < w and 0 <= q < h and alpha[q * w + p] == 0 for p, q in (a, b)):
                return True
    return False


def build_mascot(pdf):
    x, y, w, h = MASCOT_BOX
    with tempfile.TemporaryDirectory() as tmp:
        root = os.path.join(tmp, 'm')
        subprocess.run(['pdftoppm', '-r', str(MASCOT_DPI), '-f', str(MASCOT_PAGE), '-l', str(MASCOT_PAGE),
                        '-x', str(x), '-y', str(y), '-W', str(w), '-H', str(h), pdf, root], check=True)
        name = [f for f in os.listdir(tmp) if f.endswith('.ppm')][0]
        w, h, px = read_ppm(os.path.join(tmp, name))
    alpha = bytearray([255]) * (w * h)

    def white(i):
        return min(px[3 * i], px[3 * i + 1], px[3 * i + 2]) >= WHITE_MIN

    def blue(i):
        return all(abs(px[3 * i + k] - BOX_BLUE[k]) <= BOX_TOL for k in range(3))
    # The sash and the badge frame have the box colour and touch the box at
    # the left shoulder, so the blue fill must not enter the jacket: its
    # convex hull (dark navy pixels below the head) is protected.
    spans = jacket_spans(w, h, px)

    def outside_jacket(i):
        s = spans.get(i // w)
        return s is None or not (s[0] <= i % w <= s[1])
    flood(w, h, white, alpha)
    flood(w, h, lambda i: blue(i) and outside_jacket(i), alpha)
    # The box shows between the head and the collar, inside that hull.
    nx0, nx1, ny1 = NECK_BOUND
    flood(w, h, lambda i: blue(i) and nx0 <= i % w <= nx1 and i // w <= ny1, alpha, [NECK_SEED])
    # Thin lines left between cleared areas (the anti-aliased top and bottom
    # edges of the box) are cleared as well.
    for _ in range(2):
        clear = [i for i in range(w * h) if alpha[i] and thin(i, w, h, alpha)]
        for i in clear:
            alpha[i] = 0
    # Anti-aliased rim: a pixel next to the cleared area that is close to the
    # page white gets partial alpha, so no light halo remains on the box.
    for i in range(w * h):
        if alpha[i] and min(px[3 * i:3 * i + 3]) >= 170:
            cx, cy = i % w, i // w
            if any(0 <= cx + dx < w and 0 <= cy + dy < h and alpha[(cy + dy) * w + cx + dx] == 0
                   for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                alpha[i] = max(0, min(255, (255 - min(px[3 * i:3 * i + 3])) * 3))
    xs = [i % w for i in range(w * h) if alpha[i]]
    ys = [i // w for i in range(w * h) if alpha[i]]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    rows = []
    for yy in range(y0, y1 + 1):
        row = bytearray([0])
        for xx in range(x0, x1 + 1):
            i = yy * w + xx
            row += px[3 * i:3 * i + 3] + bytes([alpha[i]])
        rows.append(bytes(row))
    write(os.path.join(OUT, 'mascot.png'), png(x1 - x0 + 1, y1 - y0 + 1, b''.join(rows)))
    pt = 72 / MASCOT_DPI
    ax, ay = x + x0, y + y0
    return ('mascot.png  %dx%d px from page %d at %d dpi, pixels x %d..%d y %d..%d; '
            'on the page %.1f x %.1f pt at left %.1f pt, top %.1f pt' % (
                x1 - x0 + 1, y1 - y0 + 1, MASCOT_PAGE, MASCOT_DPI, ax, x + x1, ay, y + y1,
                (x1 - x0 + 1) * pt, (y1 - y0 + 1) * pt, ax * pt, ay * pt))


def png(w, h, raw):
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(data)


def main(argv):
    if len(argv) > 2:
        print(__doc__.split('\n\n')[1], file=sys.stderr)
        return 2
    print(build_arms())
    print(build_cgm())
    if len(argv) == 2:
        print(build_mascot(argv[1]))
    else:
        print('mascot.png  not rebuilt: pass the path of the R810 scan to rebuild it')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))

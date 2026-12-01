"""Every file under site/assets/ and site/vendor/ is used by the site, and every
file there that the site's own pages, modules and styles name exists.

A file counts as used when a page, a JavaScript module or a stylesheet under
site/ names it: in an attribute such as src or href, in a CSS url(), or in a
string. A string is resolved both against the folder of the file that holds it
(stylesheets and pages) and against site/ (modules, whose paths are relative to
the page). A template literal such as `assets/icons/mode-${mode}.svg` uses every
file that it can produce. Leaflet's own files count as users too, so that a file
Leaflet loads by itself stays; but a name in Leaflet's files that has no file is
not an error, because it belongs to a part of Leaflet that the site does not use
(the layers control and the default marker icon).

Only the Python standard library is used.
"""
import os
import re
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
CHECKED = ("assets", "vendor")
READ = (".html", ".js", ".mjs", ".css")
# a quoted string, a string in backticks or the contents of url(...)
TOKEN = re.compile(r"""["'`(]([^"'`()\s<>]+)["'`)]""")
TEMPLATE = re.compile(r"\$\{[^}]*\}")


def files_under(site, folders):
    out = []
    for top in folders:
        for d, _, fs in os.walk(os.path.join(site, top)):
            out += [os.path.relpath(os.path.join(d, f), site).replace(os.sep, "/") for f in fs]
    return sorted(out)


def readers(site):
    """The pages, modules and stylesheets of the site, and whether each is the site's own."""
    out = []
    for d, _, fs in os.walk(site):
        rel = os.path.relpath(d, site).replace(os.sep, "/")
        if rel == "data" or rel.startswith("data/"):
            continue
        for f in fs:
            if f.endswith(READ):
                p = os.path.relpath(os.path.join(d, f), site).replace(os.sep, "/")
                out.append((p, not p.startswith("vendor/")))
    return sorted(out)


def candidates(reader, token):
    """The paths relative to site/ that a token in a file may mean."""
    token = token.split("#")[0].split("?")[0]
    if not token or "://" in token or token.startswith(("data:", "//", "#")):
        return []
    base = os.path.dirname(reader)
    out = []
    for start in (base, ""):
        p = os.path.normpath(os.path.join(start, token)).replace(os.sep, "/")
        if not p.startswith("..") and p not in out:
            out.append(p)
    return out


def references(site):
    """{file under assets/ or vendor/: [files that name it]} and the names that have no file."""
    assets = files_under(site, CHECKED)
    used = {a: [] for a in assets}
    missing = []
    for reader, own in readers(site):
        with open(os.path.join(site, reader), encoding="utf-8", errors="replace") as f:
            text = f.read()
        for m in TOKEN.finditer(text):
            token = m.group(1)
            paths = candidates(reader, token)
            if TEMPLATE.search(token):
                for p in paths:
                    pat = re.compile("[^/]+".join(re.escape(x) for x in TEMPLATE.split(p)) + r"\Z")
                    for a in assets:
                        if pat.match(a):
                            used[a].append(reader)
                continue
            hit = [p for p in paths if p in used]
            for p in hit:
                used[p].append(reader)
            inside = [p for p in paths if p.split("/")[0] in CHECKED]
            if own and inside and not hit and not any(os.path.isdir(os.path.join(site, p)) for p in inside):
                missing.append((reader, token))
    return used, missing


class SiteAssets(unittest.TestCase):
    def test_every_asset_is_used(self):
        used, _ = references(SITE)
        self.assertTrue(used, "no files under site/assets/ or site/vendor/")
        unused = [a for a, by in used.items() if not by]
        self.assertEqual(unused, [], "files under site/assets/ or site/vendor/ that nothing in the site names")

    def test_every_named_asset_exists(self):
        _, missing = references(SITE)
        self.assertEqual(missing, [], "names in the site's own files of assets that do not exist")

    def test_the_known_users(self):
        used, _ = references(SITE)
        self.assertIn("js/static/render.js", used["assets/icons/mode-bus.svg"])
        self.assertIn("css/boards.css", used["assets/icons/clock.svg"])
        self.assertIn("css/boards.css", used["assets/fonts/Lato-Bold.ttf"])
        self.assertIn("sources.html", used["vendor/leaflet/LICENSE"])
        self.assertIn("index.html", used["vendor/leaflet/leaflet.js"])

    def test_an_unused_and_a_missing_file_are_found(self):
        with tempfile.TemporaryDirectory() as site:
            def write(p, text=""):
                os.makedirs(os.path.dirname(os.path.join(site, p)), exist_ok=True)
                with open(os.path.join(site, p), "w", encoding="utf-8") as f:
                    f.write(text)
            write("index.html", '<link href="css/a.css"><script src="vendor/lib/lib.js"></script>')
            write("css/a.css", '.x { background: url("../assets/icons/used.svg"); } .y { mask: url(../assets/icons/gone.svg); }')
            write("js/m.js", "img.src = `assets/icons/mode-${mode}.svg`;")
            write("vendor/lib/lib.js", '"images/own.png" "images/absent.png"')
            write("vendor/lib/images/own.png")
            write("assets/icons/used.svg")
            write("assets/icons/mode-bus.svg")
            write("assets/icons/spare.svg")
            used, missing = references(site)
            self.assertEqual([a for a, by in used.items() if not by], ["assets/icons/spare.svg"])
            self.assertEqual(missing, [("css/a.css", "../assets/icons/gone.svg")])


if __name__ == "__main__":
    unittest.main()

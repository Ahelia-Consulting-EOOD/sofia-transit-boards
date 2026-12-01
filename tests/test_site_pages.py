"""Checks of the fixed parts of the published pages: the single-board page keeps
the notice band on screen, the demo page with invented content is not in site/,
the sources page cites the data terms and not the general terms of
sofiatraffic.bg, and the licence and README are in place.

These are checks of fixed forms (file locations, CSS selectors, links and
article references). They do not judge the wording of the pages."""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"


def css_rules(text):
    """(selectors, body) pairs of a stylesheet, with comments removed."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return [(m.group(1), m.group(2)) for m in re.finditer(r"([^{}]+)\{([^{}]*)\}", text)]


class SingleBoardPage(unittest.TestCase):
    def test_notice_band_is_not_hidden_on_screen(self):
        css = (SITE / "css" / "boards-print.css").read_text(encoding="utf-8")
        screen = css.split("@media print")[0]
        for sel, body in css_rules(screen):
            if "display: none" in body or "display:none" in body:
                parts = [s.strip() for s in sel.split(",")]
                self.assertNotIn("html.single-board .info", parts)

    def test_notice_band_is_hidden_in_print_of_static_view(self):
        css = (SITE / "css" / "app.css").read_text(encoding="utf-8")
        block = css[css.index("@media print"):]
        self.assertRegex(block, r"\.bar, \.info,[^{]*\{ display: none !important; \}")
        self.assertIn('body[data-view="dynamic"] .info { display: block !important;', block)

    def test_message_when_no_board_is_shown(self):
        js = (SITE / "js" / "app.js").read_text(encoding="utf-8")
        self.assertIn("'sb-missing'", js)


class DemoPage(unittest.TestCase):
    def test_demo_page_is_outside_the_site(self):
        self.assertFalse((SITE / "boards-demo.html").exists())
        page = ROOT / "docs" / "boards-demo.html"
        self.assertTrue(page.exists())
        html = page.read_text(encoding="utf-8")
        for ref in re.findall(r'(?:href|src)="([^"]+)"', html):
            self.assertTrue((page.parent / ref).resolve().exists(), ref)

    def test_no_site_page_links_the_demo(self):
        for f in SITE.rglob("*"):
            if f.suffix in {".html", ".js", ".css"}:
                self.assertNotIn('"boards-demo.html', f.read_text(encoding="utf-8"), f)


class SourcesPage(unittest.TestCase):
    def setUp(self):
        self.html = (SITE / "sources.html").read_text(encoding="utf-8")

    def test_cites_the_data_terms(self):
        self.assertIn("https://www.sofia.bg/web/guest/transport-data", self.html)
        self.assertIn("https://creativecommons.org/licenses/by/4.0/legalcode", self.html)
        for ref in ["чл. 7, ал. 1", "чл. 7, ал. 2", "чл. 7, ал. 3", "Чл. 7, ал. 4", "Чл. 9, т. 2", "чл. 10, ал. 1"]:
            self.assertIn(ref, self.html)

    def test_links_to_the_editor(self):
        # a visible link with the sentence that the editor changes nothing on the site by itself
        self.assertIn('<a href="editor.html">редактора на спирките</a>', self.html)
        self.assertIn("сам не променя нищо в сайта", self.html)
        self.assertTrue((SITE / "editor.html").exists())

    def test_does_not_rely_on_the_general_terms_of_sofiatraffic(self):
        self.assertNotIn("uslovia-za-polzvane", self.html)
        self.assertNotIn('class="none"', self.html.split("<h2>Графика")[0])

    def test_bulgarian_quotation_marks(self):
        text = re.sub(r"<[^>]+>", "", re.sub(r"<style.*?</style>", "", self.html, flags=re.S))
        self.assertNotIn('"', text)
        self.assertNotIn("”", text)
        self.assertEqual(text.count("„"), text.count("“"))


class LicenceAndReadme(unittest.TestCase):
    def test_mit_licence_is_the_standard_text(self):
        text = (ROOT / "LICENSE").read_text(encoding="utf-8")
        self.assertTrue(text.startswith("MIT License\n\nCopyright (c) 2026 Ahelia Consulting EOOD\n"))
        self.assertIn("Permission is hereby granted, free of charge, to any person obtaining a copy", text)
        self.assertTrue(text.rstrip().endswith("DEALINGS IN THE\nSOFTWARE."))

    def test_readme(self):
        text = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertLessEqual(len(text.splitlines()), 25)
        for part in ["прототип", "Гергин Борисов", "MIT", "site/sources.html",
                     "python3 -m unittest discover -s tests", "node --test tests/"]:
            self.assertIn(part, text)


if __name__ == "__main__":
    unittest.main()

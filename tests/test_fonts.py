"""The fonts follow Gergin Borisov's answers 10 and 11 of 1 December 2026.

Answer 10: every line-number pictogram, metro included, and the digits of the
timetables are in Lato Black; all other text is in Sofia Sans. The test reads
the stylesheets and checks the rules of the pictograms and of the timetable
digits. The browser check of the computed fonts is described in
docs/design-notes.md.

The letter of a stop is in Lato Black too, by Annex 3 to the draft of the
council's decision No. 284 (point 1, letter "d"). The stop code and the clock
are text, so they are in Sofia Sans, also where Gergin Borisov's earlier poster
file set the code in Lato Regular (docs/design-notes.md, "Lato").

Answer 11: in print and in PDF the park labels stay in Intro. The labels exist
only in the schematic maps, as the original outlines from Gergin Borisov's
files, so the test checks that those drawings hold no typeset text and name no
font.

Only the Python standard library is used.
"""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSS = os.path.join(ROOT, "site", "css")
SCHEMA = os.path.join(ROOT, "site", "assets", "schema")

# (stylesheet, selector) of every rule that sets the font of a line number or
# of timetable digits
LATO_BLACK = [
    ("boards.css", ".bullet"),
    ("boards.css", ".route-no"),
    ("boards.css", ".board .num"),
    ("boards.css", ".board-metro .bm-fl .times"),
    ("boards.css", ".board-metro .bm-row .range"),
    ("boards.css", ".board-metro .bm-row .headway"),
    ("boards.css", ".board-metro .bm-hours li"),
    ("boards.css", ".board-stop .bs-fl .times"),
    ("boards.css", ".board-stop .bs-hours li"),
    ("boards.css", ".route-col .offset"),
    ("app.css", ".chip"),
    ("rt.css", ".rt-veh b"),
    ("rt.css", ".rt-min .num"),
]

# the letter of a stop: Lato Black by Annex 3 to the draft of decision No. 284
LETTER = [
    ("boards.css", ".stop-letter"),
    ("app.css", ".letter"),
]

# text with digits that is neither a line number nor a timetable digit
SOFIA = [
    ("rt.css", ".rt-code .num"),
    ("rt.css", ".rt-clock .num"),
    ("boards.css", ".board-poster .bp-row .code"),
    ("boards.css", ".board-poster .bp-row .exit"),
]


def rules(name):
    """{selector: declarations} of a stylesheet, comments removed."""
    with open(os.path.join(CSS, name), encoding="utf-8") as f:
        text = re.sub(r"/\*.*?\*/", "", f.read(), flags=re.S)
    out = {}
    for sel, body in re.findall(r"([^{}]+)\{([^{}]*)\}", text):
        for s in sel.split(","):
            out.setdefault(" ".join(s.split()), []).append(body)
    return out


class Fonts(unittest.TestCase):
    def test_line_numbers_and_timetable_digits_are_lato_black(self):
        cache = {}
        for sheet, sel in LATO_BLACK:
            body = " ".join(cache.setdefault(sheet, rules(sheet)).get(sel, []))
            with self.subTest(sheet=sheet, selector=sel):
                self.assertTrue(body, "no rule")
                self.assertRegex(body, r'(font-family:\s*"Lato"|font:[^;]*"Lato")')
                self.assertRegex(body, r"(font-weight:\s*900|font:\s*900\b)")

    def test_stop_letter_is_lato_black(self):
        cache = {}
        for sheet, sel in LETTER:
            body = " ".join(cache.setdefault(sheet, rules(sheet)).get(sel, []))
            with self.subTest(sheet=sheet, selector=sel):
                self.assertRegex(body, r'font-family:\s*"Lato"')
                self.assertRegex(body, r"font-weight:\s*900")

    def test_stop_code_clock_and_exit_are_not_lato(self):
        cache = {}
        for sheet, sel in SOFIA:
            body = " ".join(cache.setdefault(sheet, rules(sheet)).get(sel, []))
            with self.subTest(sheet=sheet, selector=sel):
                self.assertTrue(body, "no rule")
                self.assertNotIn("Lato", body)
                if sel.endswith(".num"):
                    # the live board is a .board too, and .board .num sets Lato
                    self.assertIn('font-family: "Sofia Sans"', body)

    def test_no_lighter_weight_overrides_a_digit_rule(self):
        # a later rule with font-weight 700 on the scheduled minutes was the
        # last such exception (removed for answer 10)
        body = " ".join(rules("rt.css").get(".rt-row.sched .num", []))
        self.assertNotIn("font-weight", body)

    def test_schematic_maps_keep_the_original_outlines(self):
        names = sorted(n for n in os.listdir(SCHEMA) if n.endswith(".svg"))
        self.assertTrue(names)
        for n in names:
            with open(os.path.join(SCHEMA, n), encoding="utf-8") as f:
                svg = f.read()
            with self.subTest(svg=n):
                self.assertNotIn("<text", svg)
                self.assertNotIn("font-family", svg)
                self.assertIn("glyph", svg)   # pdftocairo writes the outlines as glyph symbols

    def test_intro_is_not_shipped(self):
        fonts = os.listdir(os.path.join(ROOT, "site", "assets", "fonts"))
        self.assertFalse([f for f in fonts if "intro" in f.lower()])
        for name in os.listdir(CSS):
            with open(os.path.join(CSS, name), encoding="utf-8") as f:
                self.assertNotIn("Intro", f.read(), name)


if __name__ == "__main__":
    unittest.main()

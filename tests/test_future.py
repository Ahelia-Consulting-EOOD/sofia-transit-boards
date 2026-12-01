"""Тестове на бъдещите линии в site/data/future.json.

Отговор 16 на Гергин Борисов от 1 декември 2026 г.: засега се приема, че
линия 6 се движи от Красно село до Тракия, а е възможно и от Горна баня до
Тракия. Красно село е станцията M314St, която данните на града наричат
„Цар Борис III“.
"""
import json
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(name):
    with open(os.path.join(ROOT, "site", "data", name), encoding="utf-8") as f:
        return json.load(f)


class FutureLines(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.future = load("future.json")
        cls.stations = {s["id"]: s for s in load("core.json")["stations"]}

    def line6(self):
        return [l for l in self.future["lines"] if l["id"] == "6"]

    def test_line_6_runs_from_krasno_selo_to_trakiya(self):
        (l,) = self.line6()
        names = [s["name"] for s in l["stations"]]
        self.assertEqual(l["stations"][0]["station"], "M314St")
        self.assertEqual(names[-1], "Тракия")
        self.assertNotIn("Бояна", names)
        self.assertEqual([s.get("station") for s in l["stations"][:6]],
                         ["M314St", "M312St", "M311St", "M310St", "M309St", "OMSt"])

    def test_the_gorna_banya_variant_is_an_alternative(self):
        alts = [l for l in self.future["alternatives"] if l["id"] == "6"]
        self.assertEqual(len(alts), 1)
        (main,) = self.line6()
        alt = alts[0]
        self.assertEqual([s.get("station") for s in alt["stations"][:5]],
                         ["M318St", "M317St", "M316St", "M315St", "M314St"])
        # from Красно село on, the variant is the main course
        self.assertEqual(alt["stations"][4:], main["stations"])
        self.assertTrue(alt["basis"])

    def test_existing_stations_take_their_place_from_core(self):
        for l in self.future["lines"] + self.future["alternatives"]:
            for s in l["stations"]:
                if "station" in s:
                    c = self.stations[s["station"]]
                    self.assertFalse(s["approx"], s["name"])
                    self.assertEqual((s["lat"], s["lon"]), (c["lat"], c["lon"]), s["name"])
                else:
                    self.assertTrue(s["approx"], s["name"])


if __name__ == "__main__":
    unittest.main()

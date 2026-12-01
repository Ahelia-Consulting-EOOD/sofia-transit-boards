"""Чете таблицата от Приложение № 2 към доклада за Решение № 284 от 30.04.2026 г.

Входът е изходът на `pdftotext -tsv -f 7 -l 17` за доклада
№ СОА26-ГР94-3208, подаден като файл. Изходът е JSON със списък от редове:
метростанция, буквен индекс, цифров индекс, код на спирката, ново име,
английско име и старо име. Редовете се разпознават по кода на спирката,
а думите се разпределят по колони според хоризонталното им място.

Пускане: python3 -I tools/council_annex.py вход.tsv изход.json
"""
import json
import re
import sys

# Леви граници на колоните в точки на страницата.
COLS = [("station", 0), ("letter", 222), ("digit", 270), ("code", 296),
        ("name", 332), ("latin", 442), ("old", 551), ("rest", 735)]
HEADER = {"Метростанция", "Индек", "№", "Име", "предложение",
          "Транслитерация", "съществуващо", "с", "спирк"}


def column(x):
    name = COLS[0][0]
    for key, left in COLS:
        if x >= left:
            name = key
    return name


def read_words(path):
    pages = {}
    with open(path, encoding="utf-8") as f:
        next(f)
        for line in f:
            p = line.rstrip("\n").split("\t")
            if len(p) < 12 or p[0] != "5":
                continue
            pages.setdefault(int(p[1]), []).append(
                (float(p[6]), float(p[7]), p[11]))
    return pages


def parse(pages):
    rows, station = [], ""
    for page in sorted(pages):
        words = pages[page]
        header_y = min((y for x, y, t in words if t == "Метростанция"),
                       default=-1)
        words = [(x, y, t) for x, y, t in words
                 if not (t in HEADER and abs(y - header_y) < 20
                         and header_y >= 0 and y < header_y + 14)]
        # Всеки ред има буквен индекс или „---“; код на спирката липсва
        # при спирките, които още не съществуват.
        marks = []
        for y in sorted(y for x, y, t in words
                        if (column(x) == "letter"
                            and re.fullmatch(r"[A-Z]|-+", t))
                        or (column(x) == "code"
                            and re.fullmatch(r"\d{4}", t))):
            # Буквата стои понякога до 2,7 точки под кода на същия ред.
            if not marks or y - marks[-1] > 4:
                marks.append(y)
        page_rows = [{"page": page, "y": y, "code": [], "station": [],
                      "letter": [], "digit": [], "name": [], "latin": [],
                      "old": []} for y in marks]
        stations = []
        for x, y, t in sorted(words, key=lambda w: (w[1], w[0])):
            col = column(x)
            if col == "rest":
                continue
            if col == "station":
                stations.append((y, x, t))
                continue
            target = None
            # Първият ред на клетка стои най-много 1,9 точки над кода, а
            # пренесеният ред стои поне 2,9 точки над следващия код.
            slack = 2.4 if col not in ("letter", "digit") else -1
            for r in page_rows:
                if r["y"] <= y + slack or (slack < 0 and abs(r["y"] - y) < 4):
                    target = r
            if target is None and page_rows:
                target = page_rows[0]
            if target is not None:
                target[col].append((y, x, t))
        # Името на станцията важи от своя ред до следващото име.
        # Редовете на едно име са през около 12,4 точки, а редовете на
        # таблицата са през около 15,2 точки.
        lines = []
        for y, x, t in sorted(stations):
            if lines and y - lines[-1][0] < 2:
                lines[-1][1].append((x, t))
            else:
                lines.append([y, [(x, t)]])
        starts = []
        for y, parts in lines:
            text = " ".join(t for _, t in sorted(parts))
            if starts and y - starts[-1][1] < 13.6:
                starts[-1][2].append(text)
                starts[-1][1] = y
            else:
                starts.append([y, y, [text]])
        for r in page_rows:
            for first, _, parts in starts:
                if first <= r["y"] + 5:
                    station = " ".join(parts)
            r["station"] = station
            for key in ("letter", "digit", "code", "name", "latin", "old"):
                r[key] = " ".join(t for _, _, t in sorted(r[key]))
            del r["y"]
            rows.append(r)
    return rows


def main(src, dst):
    rows = parse(read_words(src))
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(len(rows), "реда")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])

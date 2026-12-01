"""Номерата на изходите на метростанциите от статиите в българската Уикипедия (решение Р-3
в docs/decisions.md).

Статиите са изтеглени с tools/wikipedia_fetch.py в sources/wikipedia/<дата>/articles.json
(вж. sources/wikipedia/README.md). Всяка статия с изходи има таблица с колони „№“,
„Име на вход/изход“ и „Достъпност“. Модулът чете таблиците и свързва редовете им с входовете
(location_type 2) в GTFS по името:

  1. Името се нормализира: малки букви, без „Изход“ и „Асансьор“ отпред, без вида на мястото
     (ул., бул., ж.к., кв., пл., ж.п.), с римските цифри като арабски. Съкращение с точка
     („Т.“, „Цв.“) съвпада с всяка дума, която започва с него. Две дълги думи с малка разлика
     в изписването („Княжеска“ и „Княжевска“) също съвпадат.
  2. Оценката е броят на съвпадналите думи, разделен на по-дългото от двете имена. Входът
     получава реда с най-висока оценка, ако тя е поне minScore и ако съвпада поне една дума,
     която не е число и не е общо понятие. Ред с точно съвпадение не приема входове с по-ниска
     оценка. Равенство между редове с различни имена оставя входа несвързан.
  3. Няколко входа с едно име са един изход (в GTFS често има по един вход за всяко стълбище).
     Когато k реда в Уикипедия носят едно и също име, входовете с това име се подреждат по
     часовниковата стрелка, делят се на k последователни части и получават номерата подред;
     тези номера са условни, защото таблицата не казва кой е кой. Когато триизмерната карта
     на Гергин Борисов в Wikimedia Commons показва кой вход кой от тези номера носи, входът
     получава номера от картата и той не е условен (решение Р-3, т. 5). Картата само избира
     между номерата на редове с едно име; където тя дава друг номер, важи таблицата, а
     разликата е записана в pipeline/wikipedia.json и в отчета.
  4. Входовете без ред получават неизползваните номера от таблицата по часовниковата стрелка,
     а след тях номерата след най-големия. Станция без таблица запазва номерацията по
     часовниковата стрелка. И в двата случая номерът е условен.

Ръчните съответствия (за имена, които не си приличат), връзката между статия и станция и
прочетеното от триизмерните карти (раздел "maps") са в pipeline/wikipedia.json.

Употреба: python3 -I pipeline/wikipedia.py пише отчета docs/wikipedia-exits.md.
Само стандартната библиотека.
"""
import difflib
import json
import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

KINDS = {"ул", "бул", "жк", "кв", "пл", "жп"}
DROP = KINDS | {"изход", "асансьор", "на", "за"}
GENERIC = {"спирка", "център"}
ROMAN = {"i": 1, "v": 5, "x": 10, "l": 50, "c": 100}


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load(root=ROOT):
    """Чете настройките и статиите. Връща (cfg, pages по заглавие)."""
    cfg = read_json(os.path.join(root, "pipeline", "wikipedia.json"))
    data = read_json(os.path.join(root, cfg["articles"]))
    return cfg, {p["title"]: p for p in data["pages"]}


# ------------------------------------------------------------------ таблиците
def parse_tables(wikitext):
    """Редовете на таблиците с изходи: [{"num", "name", "access"}]. Таблица с изходи е
    таблица, чиито заглавия съдържат „№“ и „Име на вход/изход“."""
    out = []
    for t in re.findall(r"\{\|(.*?)\n\|\}", wikitext, re.S):
        if "Име на вход/изход" not in t:
            continue
        for chunk in t.split("\n|-")[1:]:
            cells = [c[1:].strip() for c in chunk.strip().split("\n") if c.startswith("|")]
            if len(cells) >= 2 and cells[0].isdigit():
                out.append({"num": int(cells[0]), "name": clean(cells[1]),
                            "access": clean(cells[2]) if len(cells) > 2 else ""})
    return out


def clean(s):
    """Махат се връзките и форматирането на уикитекста."""
    s = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", s)
    s = s.replace("'''", "").replace("''", "").replace("&nbsp;", " ")
    return re.sub(r"\s+", " ", s).strip()


# ------------------------------------------------------------------ имената
def roman(tok):
    """Римско число (латиница, по желание с „а“ отзад) като арабско; иначе None."""
    m = re.fullmatch(r"([ivxlc]+)(а?)", tok)
    if not m:
        return None
    vals = [ROMAN[c] for c in m.group(1)]
    n = sum(-v if i + 1 < len(vals) and v < vals[i + 1] else v for i, v in enumerate(vals))
    return str(n) + m.group(2)


def tokens(name, kinds=False):
    """Думите на името: [(дума, съкращение ли е)], без думите от DROP. С kinds=True дава
    само вида на мястото (ул., бул., ж.к., кв., пл., ж.п.)."""
    s = name.lower().replace("ё", "е")
    s = re.sub(r"(?<!\w)(\w)\.\s*(\w)\.", r"\1\2", s)          # ж.к. -> жк, ж.п. -> жп
    out = []
    for m in re.finditer(r"(\w+)(\.?)", s):
        w, dot = m.group(1), bool(m.group(2))
        w = roman(w) or w
        if (w in KINDS) if kinds else (w not in DROP):
            out.append((w, dot))
    return out


def same_word(a, b):
    (x, ax), (y, bx) = a, b
    if x == y:
        return True
    if ax and y.startswith(x) or bx and x.startswith(y):
        return True
    return (x.isalpha() and y.isalpha() and min(len(x), len(y)) >= 5
            and difflib.SequenceMatcher(None, x, y).ratio() >= 0.85)


def alternatives(name):
    """Името от Уикипедия и вариантите му: „А (Б)“ дава А и Б, „А / Б“ дава А и Б."""
    alts = [name]
    m = re.fullmatch(r"(.*?)\s*\((.*)\)\s*", name)
    if m:
        alts += [m.group(1), m.group(2)]
    if " / " in name:
        alts += name.split(" / ")
    return alts


def score(gtfs_name, wiki_name):
    """Оценка (дял, вид) за съвпадението на две имена. Дялът е от 0 до 1 и е 0, ако не
    съвпада нито една дума, която не е число и не е общо понятие (освен когато всички думи
    съвпадат, както при „ул. 761“). Видът е броят на общите думи за вида на мястото и решава
    само между иначе равни редове („бул. Овча купел“ и „кв. Овча купел“)."""
    a = tokens(gtfs_name)
    kinds_a = {w for w, _ in tokens(gtfs_name, kinds=True)}
    best = (0.0, 0)
    for alt in alternatives(wiki_name):
        b = tokens(alt)
        if not a or not b:
            continue
        free, hit, strong = list(b), 0, False
        for t in a:
            j = next((j for j, u in enumerate(free) if same_word(t, u)), None)
            if j is not None:
                hit += 1
                strong |= not t[0].isdigit() and t[0] not in GENERIC and len(t[0]) > 1
                free.pop(j)
        if strong or hit == len(a) == len(b):
            kind = len(kinds_a & {w for w, _ in tokens(alt, kinds=True)})
            best = max(best, (hit / max(len(a), len(b)), kind))
    return best


def key(name):
    """Ключът на ред от таблицата: името с малки букви, без кавички и излишни интервали."""
    return re.sub(r"\s+", " ", re.sub(r"[„“\"]", "", name.lower())).strip()


# ------------------------------------------------------------------ съответствие
def bearing(center, p):
    """Посока от center към p (lat, lon) в градуси по часовниковата стрелка от север."""
    k = math.cos(math.radians(42.7))   # същата проекция като xy в pipeline/connectivity.py
    return math.degrees(math.atan2((p[1] - center[1]) * k, p[0] - center[0])) % 360


def clockwise(stations, sids):
    """Входовете на станциите sids подред: станциите в дадения ред, входовете на всяка по
    часовниковата стрелка от север около точката ѝ в GTFS (както pipeline/connectivity.py)."""
    by_id = {s["id"]: s for s in stations}
    out = []
    for sid in sids:
        st = by_id[sid]
        c = (st["lat"], st["lon"])
        out += sorted(st["entrances"], key=lambda e: (bearing(c, (e["lat"], e["lon"])), e["id"]))
    return out


def match(entrances, rows, aliases, min_score, fixed=None):
    """entrances: входовете на групата по часовниковата стрелка; rows: редовете на таблицата.
    fixed: id на вход -> (номер, файл на картата), номерата, прочетени от триизмерна карта.
    Такъв номер трябва да е на ред със същото име като реда на входа и тогава не е условен.
    Връща id на вход -> {"num", "conditional", "row", "why"} и "map" при номер от карта."""
    fixed = fixed or {}
    res = {}
    if not rows:
        for n, e in enumerate(entrances, 1):
            res[e["id"]] = {"num": n, "conditional": True, "row": "", "why": "статията няма таблица с изходите"}
        return res
    by_name = {}
    for r in rows:
        by_name.setdefault(key(r["name"]), []).append(r)
    pick = {}   # id на вход -> (оценка, ключ на реда, бележка)
    for e in entrances:
        if e["name"] in aliases:
            pick[e["id"]] = (1.0, key(aliases[e["name"]]), "ръчно съответствие")
            continue
        sc = {k: max(score(e["name"], r["name"]) for r in rs) for k, rs in by_name.items()}
        top = max(sc.values())
        names = [k for k, v in sc.items() if v == top]
        if top[0] >= min_score and len(names) == 1:
            pick[e["id"]] = (top[0], names[0], "")
    exact = {k for s, k, _ in pick.values() if s == 1.0}
    for eid, (s, k, _) in list(pick.items()):
        if s < 1.0 and k in exact:
            del pick[eid]
    for eid, (n, src) in sorted(fixed.items()):
        if eid not in pick:
            raise ValueError("картата %s дава номер %d на вход %s, който няма ред в Уикипедия" % (src, n, eid))
        k = pick[eid][1]
        if n not in [r["num"] for r in by_name[k]]:
            raise ValueError("картата %s дава номер %d на вход %s, а в Уикипедия изходите „%s“ са %s" % (
                src, n, eid, by_name[k][0]["name"], ", ".join(str(r["num"]) for r in by_name[k])))
    used = set()
    for k, rs in by_name.items():
        mine = [e for e in entrances if e["id"] in pick and pick[e["id"]][1] == k]
        if not mine:
            continue
        nums = sorted(r["num"] for r in rs)
        used.update(nums)
        row = {r["num"]: r["name"] for r in rs}
        for e in mine:
            if e["id"] in fixed:
                n, src = fixed[e["id"]]
                res[e["id"]] = {"num": n, "conditional": False, "row": row[n], "why": "", "map": src}
        rest = [e for e in mine if e["id"] not in fixed]
        left = [n for n in nums if n not in {fixed[e["id"]][0] for e in mine if e["id"] in fixed}] or nums
        for i, e in enumerate(rest):
            n = left[i * len(left) // len(rest)]
            why = pick[e["id"]][2]
            if len(left) > 1:
                why = "в Уикипедия %d изхода носят това име; редът им е по часовниковата стрелка" % len(left)
            res[e["id"]] = {"num": n, "conditional": len(left) > 1, "row": row[n], "why": why}
    free = sorted({r["num"] for r in rows} - used)
    nxt = max(r["num"] for r in rows)
    named = {}
    for e in entrances:
        if e["id"] in res:
            continue
        if e["name"] not in named:
            if free:
                named[e["name"]] = free.pop(0)
            else:
                nxt += 1
                named[e["name"]] = nxt
        res[e["id"]] = {"num": named[e["name"]], "conditional": True, "row": "",
                        "why": "няма съответен ред в Уикипедия"}
    return res


def map_files(cfg, sids):
    """Триизмерните карти от раздела "maps" на настройките, които са за станциите sids."""
    files = cfg.get("maps", {}).get("files", {})
    return [(f, v) for f, v in sorted(files.items()) if set(v["stations"]) & set(sids)]


def map_differences(cfg, sids, rows):
    """Разликите между картите и таблицата за станциите sids: [{"file", "exit", "article",
    "map"}]. Всяка разлика трябва да назовава ред от таблицата с неговия номер."""
    out = []
    names = {r["num"]: r["name"] for r in rows}
    for f, v in map_files(cfg, sids):
        for d in v["differs"]:
            if names.get(d["article"]) != d["exit"]:
                raise ValueError("разликата в %s назовава изход %d „%s“, а в Уикипедия той е „%s“" % (
                    f, d["article"], d["exit"], names.get(d["article"], "—")))
            out.append(dict(d, file=f))
    return out


def exit_numbers(stations, groups, cfg, pages):
    """Номерата на всички входове. groups: списъци от id на станции с общ плакат.
    Връща (id на вход -> {"num", "conditional", "row", "why"}, отчет по групи)."""
    by_id = {s["id"]: s for s in stations}
    title_of = {sid: t for t, ids in cfg["stations"].items() for sid in ids}
    order, done = [], set()
    for g in groups:
        order.append([sid for sid in g if sid in by_id])
        done.update(g)
    order += [[s["id"]] for s in stations if s["id"] not in done]
    nums, report = {}, []
    for sids in order:
        tables = [(title_of.get(sid), parse_tables(pages[title_of[sid]]["wikitext"]) if sid in title_of else [])
                  for sid in sids]
        title, rows = next(((t, r) for t, r in tables if r), (tables[0][0], []))
        notes = [t for t, r in tables if r and t != title and
                 [(x["num"], x["name"]) for x in r] != [(x["num"], x["name"]) for x in rows]]
        entrances = clockwise(stations, sids)
        aliases = {}
        for sid in sids:
            aliases.update(cfg.get("aliases", {}).get(sid, {}))
        ids = {e["id"] for e in entrances}
        fixed = {}
        for f, v in map_files(cfg, sids):
            for eid, n in v["exits"].items():
                if eid not in ids:
                    raise ValueError("картата %s назовава вход %s, който не е в станциите %s" % (f, eid, ", ".join(sids)))
                fixed[eid] = (n, f)
        m = match(entrances, rows, aliases, cfg["minScore"], fixed)
        nums.update(m)
        report.append({"stations": sids, "title": title, "revid": pages[title]["revid"] if title in pages else None,
                       "rows": rows, "entrances": entrances, "match": m, "differs": notes,
                       "maps": [f for f, _ in map_files(cfg, sids)],
                       "mapDiffers": map_differences(cfg, sids, rows)})
    return nums, report


# ------------------------------------------------------------------ отчет
def report_md(report, stations):
    names = {s["id"]: s["name"] for s in stations}
    allm = [x for g in report for x in g["match"].values()]
    wiki = sum(1 for x in allm if not x["conditional"])
    from_map = sum(1 for x in allm if x.get("map"))
    lines = ["# Номерата на изходите от Уикипедия", "",
             "Файлът се пише от `python3 -I pipeline/wikipedia.py`; правилата са в решение Р-3 "
             "в `docs/decisions.md`, а статиите и лицензът им са описани в `sources/wikipedia/README.md`. "
             "Тук „вход“ е точка с location_type 2 в GTFS, а „изход“ е ред от таблицата в Уикипедия; "
             "един изход може да има няколко входа.", "",
             "От %d входа в GTFS %d имат номер от Уикипедия, а %d имат условен номер." % (len(allm), wiki, len(allm) - wiki),
             "При %d от входовете с номер от Уикипедия няколко реда носят едно име и номерът е избран "
             "по триизмерната карта на Гергин Борисов в Wikimedia Commons." % from_map,
             "Без таблица с изходи са %d станции или групи." % sum(1 for g in report if not g["rows"]),
             "Картите и таблиците се различават при %d изхода; тогава важи таблицата." % sum(
                 len(g["mapDiffers"]) for g in report), ""]
    for g in report:
        lines.append("## " + " / ".join(names[s] for s in g["stations"]))
        lines.append("")
        if g["title"]:
            lines.append("Статия: `%s`, версия %s." % (g["title"], g["revid"]))
        if g["differs"]:
            lines.append("Таблицата в %s се различава от тази в основната статия." % ", ".join("`%s`" % t for t in g["differs"]))
        if not g["rows"]:
            lines.append("Статията няма таблица с изходите; номерата остават по часовниковата стрелка и са условни.")
        lines.append("")
        lines.append("| № | Изход в Уикипедия | Входове в GTFS |")
        lines.append("|---|---|---|")
        by_num = {}
        for e in g["entrances"]:
            by_num.setdefault(g["match"][e["id"]]["num"], []).append(e)
        wiki_name = {r["num"]: r["name"] for r in g["rows"]}
        for n in sorted(set(by_num) | set(wiki_name)):
            ents = by_num.get(n, [])
            cells = []
            for e in ents:
                x = g["match"][e["id"]]
                note = "; условен: " + x["why"] if x["conditional"] else ""
                if x.get("map"):
                    note = "; номерът е от картата `%s`" % x["map"]
                cells.append("%s (`%s`)%s" % (e["name"], e["id"], note))
            lines.append("| %d | %s | %s |" % (n, wiki_name.get(n, "—"), "<br>".join(cells) or "няма вход в GTFS"))
        lines.append("")
        for f in g["maps"]:
            diffs = [d for d in g["mapDiffers"] if d["file"] == f]
            if not diffs:
                lines.append("Триизмерната карта `%s` не се различава от таблицата." % f)
                lines.append("")
                continue
            lines.append("Триизмерната карта `%s` се различава от таблицата при %d изхода. "
                         "Важи номерът от таблицата." % (f, len(diffs)))
            lines.append("")
            lines.append("| Изход в Уикипедия | № в статията | № на картата |")
            lines.append("|---|---|---|")
            for d in diffs:
                lines.append("| %s | %d | %s |" % (d["exit"], d["article"],
                                                  "няма го на картата" if d["map"] is None else d["map"]))
            lines.append("")
    return "\n".join(lines)


def main():
    cfg, pages = load()
    with open(os.path.join(ROOT, "site", "data", "core.json"), encoding="utf-8") as f:
        core = json.load(f)
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import council  # noqa: E402
    ccfg, rows, overrides = council.load()
    plan = council.resolve(ccfg, rows, overrides, core["stops"], core["stations"])["groups"]
    groups = [g["stations"] for g in plan.values() if len(g["stations"]) > 1]
    nums, report = exit_numbers(core["stations"], groups, cfg, pages)
    with open(os.path.join(ROOT, "docs", "wikipedia-exits.md"), "w", encoding="utf-8") as f:
        f.write(report_md(report, core["stations"]))
    wiki = sum(1 for x in nums.values() if not x["conditional"])
    print(json.dumps({"entrances": len(nums), "fromWikipedia": wiki, "conditional": len(nums) - wiki}))


if __name__ == "__main__":
    main()

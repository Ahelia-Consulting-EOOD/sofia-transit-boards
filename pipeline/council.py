"""Спирките при метростанциите по документите на Столичния общински съвет.

Списъкът на спирките към всяка метростанция, с буквените и цифровите индекси и новите
имена, е Приложение № 2 към Решение № 284 от 30.04.2026 г. (sources/council/prilozhenie-2.json,
вж. sources/council/README.md). Този файл е четен от проекта в доклада; за станциите, в които
приетото приложение се различава от проекта, важат редовете от
sources/council/prilozhenie-2-prieto.json. Правилата са в глава трета на Наредбата за именуване и
преименуване на общински обекти (чл. 12г) и в Приложение № 1 към нея (изписване на имената).

Модулът свързва редовете на приложението със спирките в GTFS и дава:
  - кои спирки са към коя метростанция, с буквата и цифровия индекс (за connect.json);
  - новите имена на спирките на работещите станции (за core.json).

Настройките са в pipeline/council.json, а поправките, направени от човек в редактора
(site/editor.html), са в pipeline/overrides.json. Форматът и на двата файла е описан
в docs/architecture.md. Правилата за непълните и грешните редове са в docs/decisions.md,
а списъкът на всички такива редове е в docs/council-rows.md (`python3 pipeline/council.py`).

Само стандартната библиотека.
"""
import difflib
import json
import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import names  # noqa: E402

LETTER = re.compile(r"^[A-Z]$")


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load(root=ROOT):
    """Чете настройките, приложението и поправките. Връща (cfg, rows, overrides)."""
    cfg = read_json(os.path.join(root, "pipeline", "council.json"))
    rows = read_json(os.path.join(root, cfg["annex"]))
    # Приетото приложение се различава от проекта в доклада в няколко станции;
    # за тях важат редовете на приетото.
    adopted = read_json(os.path.join(root, cfg["adopted"]))["stations"]
    merged, done = [], set()
    for r in rows:
        if r["station"] not in adopted:
            merged.append(r)
        elif r["station"] not in done:
            done.add(r["station"])
            merged.extend(adopted[r["station"]])
    missing = set(adopted) - done
    if missing:
        raise ValueError("няма такава станция в приложението: %s" % ", ".join(sorted(missing)))
    rows = merged
    path = os.path.join(root, cfg["overrides"])
    overrides = read_json(path) if os.path.exists(path) else {"format": 1}
    if overrides.get("format") != 1:
        raise ValueError("непознат формат на %s" % cfg["overrides"])
    return cfg, rows, overrides


def dist_m(a_lat, a_lon, b_lat, b_lon):
    k = math.cos(math.radians((a_lat + b_lat) / 2))
    return math.hypot((a_lat - b_lat) * 111320, (a_lon - b_lon) * 111320 * k)


# ------------------------------------------------------------------ имена
def quotes(s):
    """Кавичките в българския текст стават „“; тирето между думи става средно тире."""
    s = re.sub(r'"([^"]*)"', "„\\1“", s)
    s = s.replace('"', "“") if "„" in s else s.replace('"', "")
    return re.sub(r"(?<=\S) +- +(?=\S)", " – ", s).strip()


def candidates(station):
    parts = [p.strip() for p in station.split(" / ")]
    return parts + ["метростанция " + p for p in parts]


def complete(name, station):
    """Отрязаната клетка се допълва от колоната с името на станцията, когато е начало
    на точно едно от възможните пълни имена. Връща (име, допълнено ли е) или (None, False),
    когато клетката е отрязана и не се допълва."""
    stripped = re.sub(r"[\s-]+$", "", name)
    clipped = stripped != name.strip() or name.strip().endswith('"Св.')
    full = [c for c in candidates(station) if c != stripped and c.startswith(stripped)
            and (len(c) == len(stripped) or not c[len(stripped)].isalnum() or stripped.endswith("-"))]
    if stripped in candidates(station):
        return stripped, False
    if len(full) == 1:
        return full[0], True
    return (None, False) if clipped else (stripped, False)


def bg_name(name):
    """Изписване по Приложение № 1: „метростанция X“ -> „МС X“."""
    s = quotes(name)
    s = re.sub(r"^(?i:метростанция)\s+", "МС ", s)
    s = re.sub(r"^Централна гара\b", "Централна жп гара", s)   # „се изписва в цялост“
    return s


def en_name(latin, bg):
    """Английското име от приложението, допълнено по Приложение № 1. Връща (име, бележка)."""
    note = ""
    if not latin or re.search(r"[Ѐ-ӿ]", latin):
        return names.nice_en(bg), "английската клетка е на кирилица; името е образувано по Приложение № 1"
    en = re.sub(r"\s+", " ", latin.strip())
    en = re.sub(r"(?<=\S) +- +(?=\S)", " – ", en)
    en = re.sub(r"\b(Bus|Railway) station\b", r"\1 Station", en)   # както в примерите на приложението
    if bg.startswith("МС ") and not en.endswith("metro station"):
        en = en + (" station" if en.endswith(" metro") else " metro station")
        note = "английската клетка е отрязана; допълнено е „metro station“"
    return en, note


def with_digit(name, digit):
    return "%s %02d" % (name, int(digit)) if digit and digit.isdigit() else name


def suspect_words(latin, bg, accepted=()):
    """Думи от английската клетка, които приличат на транслитерацията на българска дума,
    без да съвпадат с нея: възможни печатни грешки за проверка от човек."""
    tr = [names.translit(w) for w in re.findall(r"[Ѐ-ӿ]+", bg)]
    out = []
    for w in re.findall(r"[A-Za-z]+", latin):
        if w in accepted:
            continue
        for t in tr:
            if w.lower() != t.lower() and len(w) > 3 and difflib.SequenceMatcher(None, w.lower(), t.lower()).ratio() >= 0.75:
                out.append("%s (%s)" % (w, t))
                break
        else:
            if w != w.lower() and w[1:] != w[1:].lower() and not w.isupper():
                out.append(w)
    return out


# ------------------------------------------------------------------ свързване
def resolve(cfg, rows, overrides, stops, stations):
    """stops и stations са списъците от core.json (или от build_data). Връща речник:
      groups: id на групата -> {"stations": [...], "stops": [ред], "setAside": [...]}; ред има
              code, stops (id в GTFS), letter, digit, name, nameEn и по желание exits;
              setAside са редовете на приложението, които не стигат до плаката:
              {"letter", "code", "kind"}, а при далечен код и "m", метрите до станцията,
              и "limitM", границата;
      names:  id на спирка в GTFS -> {"name", "nameEn"};
      problems: списък от {"station", "letter", "code", "kind", "text"};
      future: имената на групите на строящи се станции."""
    st_by_id = {s["id"]: s for s in stations}
    by_code = {}
    for s in stops:
        if not s.get("station") and s.get("code"):
            by_code.setdefault(s["code"], []).append(s)
    groups, out_names, problems, future = {}, {}, [], []
    seen = {}
    max_m = cfg["maxMatchM"]
    name_ovr = overrides.get("names", {})

    def problem(r, kind, text):
        problems.append({"station": r["station"], "letter": r["letter"], "code": r["code"], "page": r["page"],
                         "kind": kind, "text": text})

    for r in rows:
        ids = cfg["stations"].get(r["station"])
        if ids is None:
            raise ValueError("групата „%s“ от приложението липсва в pipeline/council.json" % r["station"])
        if not ids:
            if r["station"] not in future:
                future.append(r["station"])
            continue
        missing = [i for i in ids if i not in st_by_id]
        if missing:
            raise ValueError("станциите %s от pipeline/council.json липсват в GTFS" % ", ".join(missing))
        gid = ids[0]
        g = groups.setdefault(gid, {"stations": list(ids), "name": r["station"], "stops": [], "setAside": []})

        def aside(kind, **more):
            g["setAside"].append(dict({"letter": r["letter"], "code": r["code"], "kind": kind}, **more))

        code = r["code"]
        if not code.isdigit():
            problem(r, "без код", "редът няма код на спирка („%s“); спирката е нова и я няма в GTFS" % code)
            aside("без код")
            continue
        cand = by_code.get(code, [])
        if not cand:
            problem(r, "кодът липсва", "кодът го няма в GTFS")
            aside("кодът липсва")
            continue
        d = min(dist_m(s["lat"], s["lon"], st_by_id[i]["lat"], st_by_id[i]["lon"]) for s in cand for i in ids)
        if d > max_m:
            problem(r, "далечен код", "спирката с този код в GTFS („%s“) е на %d м от станцията, а границата е %d м; "
                    "кодът в приложението вероятно е грешен" % (cand[0]["name"], round(d), max_m))
            aside("далечен код", m=round(d), limitM=max_m)
            continue
        if (gid, code) in seen:
            first = seen[(gid, code)]
            problem(r, "повторен код", "кодът вече е на ред %s%s; остава първият ред" % (
                first["letter"], (" с цифра " + first["digit"]) if first["digit"] else ""))
            aside("повторен код")
            continue
        seen[(gid, code)] = r

        # имена: решението влиза в сила за работещите станции; строящите се са по-горе
        full, done = complete(r["name"], r["station"])
        if full is None:
            problem(r, "отрязано име", "клетката „%s“ е отрязана и не се допълва; остават имената от GTFS" % r["name"])
            bg, en = cand[0]["name"], cand[0]["nameEn"]
        else:
            if done:
                problem(r, "допълнено име", "„%s“ е допълнено до „%s“ от колоната на станцията" % (r["name"], full))
            bg = bg_name(full)
            en, note = en_name(r["latin"], bg)
            if note:
                problem(r, "английско име", note + ": „%s“" % en)
            sus = suspect_words(r["latin"], full, cfg.get("acceptedEnglish", ()))
            if sus:
                problem(r, "печатна грешка?", "английското име „%s“ има думи за проверка: %s" % (r["latin"], ", ".join(sus)))
            bg, en = with_digit(bg, r["digit"]), with_digit(en, r["digit"])
        o = name_ovr.get(code, {})
        bg, en = o.get("name", bg), o.get("nameEn", en)
        for s in cand:
            out_names[s["id"]] = {"name": bg, "nameEn": en}

        letter = r["letter"]
        if not LETTER.match(letter):
            problem(r, "без буква", "редът има „%s“ вместо буква; спирката получава името, но не е на плаката" % letter)
            aside("без буква")
            continue
        g["stops"].append({"code": code, "stops": [s["id"] for s in cand], "letter": letter,
                           "digit": r["digit"], "name": bg, "nameEn": en})

    # поправките от редактора
    for gid, o in overrides.get("stations", {}).items():
        if gid not in groups:
            ids = next((v for v in cfg["stations"].values() if v and v[0] == gid), None)
            if ids is None and gid in st_by_id and not any(gid in v for v in cfg["stations"].values()):
                ids = [gid]   # станция, която я няма в приложението
            if ids is None:
                raise ValueError("поправка за непозната група %s" % gid)
            groups[gid] = {"stations": list(ids), "name": gid, "stops": [], "setAside": []}
        g = groups[gid]
        by = {x["code"]: x for x in g["stops"]}
        for code, ch in o.get("stops", {}).items():
            if ch.get("remove"):
                if code in by:
                    g["setAside"].append({"letter": by[code]["letter"], "code": code, "kind": "махната с поправка"})
                g["stops"] = [x for x in g["stops"] if x["code"] != code]
                continue
            if code not in by:
                cand = by_code.get(code)
                if not cand:
                    raise ValueError("поправката добавя код %s, който го няма в GTFS" % code)
                x = {"code": code, "stops": [s["id"] for s in cand], "letter": "", "digit": "",
                     "name": cand[0]["name"], "nameEn": cand[0]["nameEn"]}
                n = name_ovr.get(code, {})
                x["name"], x["nameEn"] = n.get("name", x["name"]), n.get("nameEn", x["nameEn"])
                for s in cand:
                    out_names.setdefault(s["id"], {"name": x["name"], "nameEn": x["nameEn"]})
                g["stops"].append(x)
                by[code] = x
            x = by[code]
            if "letter" in ch:
                x["letter"] = ch["letter"]
            if "exits" in ch:
                x["exits"] = list(ch["exits"])
    for g in groups.values():
        bad = [x["code"] for x in g["stops"] if not LETTER.match(x["letter"])]
        if bad:
            raise ValueError("спирки без буква в група %s: %s" % (g["stations"][0], ", ".join(bad)))
        g["stops"].sort(key=lambda x: (x["letter"], x["code"]))
    for code, o in name_ovr.items():
        if code not in by_code:
            raise ValueError("поправка на име за код %s, който го няма в GTFS" % code)
        for s in by_code[code]:   # и за спирки извън списъка
            cur = out_names.get(s["id"], {"name": s["name"], "nameEn": s["nameEn"]})
            out_names[s["id"]] = {"name": o.get("name", cur["name"]), "nameEn": o.get("nameEn", cur["nameEn"])}
    return {"groups": groups, "names": out_names, "problems": problems, "future": future}


def future_posters(cfg, rows, stops):
    """Спирките на плакатите на бъдещите станции от cfg["futurePosters"] (име -> причина).
    Бъдещата станция я няма в GTFS, затова разстояние не се проверява, но всеки ред трябва
    да има код от GTFS и буква. Имената на спирките остават тези от GTFS, защото новите
    важат от откриването на станцията. Връща име -> [{"code", "stops", "letter"}]."""
    by_code = {}
    for s in stops:
        if not s.get("station") and s.get("code"):
            by_code.setdefault(s["code"], []).append(s["id"])
    out = {}
    for name in cfg.get("futurePosters", {}):
        if cfg["stations"].get(name) != []:
            raise ValueError("„%s“ от futurePosters не е бъдеща станция в pipeline/council.json" % name)
        got = []
        for r in rows:
            if r["station"] != name:
                continue
            if r["code"] not in by_code or not LETTER.match(r["letter"]):
                raise ValueError("редът %s %s на бъдещата станция „%s“ няма код от GTFS или буква"
                                 % (r["letter"], r["code"], name))
            got.append({"code": r["code"], "stops": list(by_code[r["code"]]), "letter": r["letter"]})
        if not got:
            raise ValueError("бъдещата станция „%s“ няма редове в приложението" % name)
        out[name] = sorted(got, key=lambda x: (x["letter"], x["code"]))
    return out


def gtfs_names(stops):
    """Спирките от core.json с имената им от GTFS: name от gtfsName и nameEn от gtfsNameEn,
    когато apply_names ги е сменило. Така resolve тръгва от същите имена като при изграждането."""
    return [dict(s, name=s.get("gtfsName", s["name"]), nameEn=s.get("gtfsNameEn", s["nameEn"])) for s in stops]


def editor_data(cfg, rows, overrides, stops, stations):
    """Данните на редактора site/editor.html (site/data/editor.json). Групите са по
    приложението, без поправките, за да вижда редакторът какво поправя; поправките са
    отделно, такива, каквито са при това изграждане. Станция, която я няма в приложението,
    е група без спирки, за да може редакторът да ѝ добави. Имената на спирките са тези от
    GTFS (gtfsName и gtfsNameEn), а не вече поправените в core.json."""
    res = resolve(cfg, rows, {"format": 1}, gtfs_names(stops), stations)
    groups = {}
    mapped = {i for ids in cfg["stations"].values() for i in ids}
    named = list(cfg["stations"].items()) + [(s["name"], [s["id"]]) for s in stations if s["id"] not in mapped]
    for name, ids in named:
        if not ids:
            continue
        g = res["groups"].get(ids[0], {"stops": []})
        groups[ids[0]] = {"name": name, "stations": list(ids),
                          "stops": [{k: x[k] for k in ("code", "stops", "letter", "digit", "name", "nameEn")}
                                    for x in g["stops"]],
                          "problems": [{k: p[k] for k in ("letter", "code", "kind", "text")}
                                       for p in res["problems"] if p["station"] == name]}
    return {"format": 1, "maxMatchM": cfg["maxMatchM"], "overrides": overrides, "groups": groups}


def apply_names(stops, res):
    """Записва новите имена в спирките от core.json; старите имена от GTFS остават в gtfsName
    и gtfsNameEn."""
    n = 0
    for s in stops:
        new = res["names"].get(s["id"])
        if new and (new["name"] != s["name"] or new["nameEn"] != s["nameEn"]):
            s["gtfsName"], s["gtfsNameEn"] = s["name"], s["nameEn"]
            s["name"], s["nameEn"] = new["name"], new["nameEn"]
            n += 1
    return n


# ------------------------------------------------------------------ списък за проверка
KIND_TEXT = [
    ("без код", "Редове без код на спирка"),
    ("кодът липсва", "Кодове, които ги няма в GTFS"),
    ("далечен код", "Кодове на спирки далеч от станцията"),
    ("повторен код", "Повторени кодове"),
    ("без буква", "Редове без буква"),
    ("отрязано име", "Отрязани имена, които не се допълват"),
    ("допълнено име", "Допълнени имена"),
    ("английско име", "Допълнени или образувани английски имена"),
    ("печатна грешка?", "Възможни печатни грешки в английските имена"),
]


def report(res, overrides):
    """Текстът на docs/council-rows.md."""
    lines = ["# Редове от Приложение № 2 за проверка от човек", "",
             "Файлът се прави с `python3 pipeline/council.py` от `sources/council/prilozhenie-2.json`, "
             "`pipeline/council.json` и `pipeline/overrides.json`; не се пише на ръка. Правилата, по които "
             "се обработват редовете, са в `docs/decisions.md` (правило Р-2). Поправка се прави в редактора "
             "(`site/editor.html`), а записаният файл заменя `pipeline/overrides.json`.", ""]
    if res["future"]:
        lines += ["Групите на строящите се станции не се свързват с GTFS, защото имената им влизат в сила "
                  "при откриването на станциите (Решение № 284, т. 5, буква „b“): " + ", ".join(res["future"]) + ".", ""]
    names_o = overrides.get("names", {})
    if names_o:
        lines += ["## Имена, поправени в `pipeline/overrides.json` (%d)" % len(names_o), "",
                  "| Код | Име | Английско име | Защо |", "|---|---|---|---|"]
        for code, o in names_o.items():
            lines.append("| %s | %s | %s | %s |" % (code, o.get("name", ""), o.get("nameEn", ""), o.get("note", "")))
        lines.append("")
    for kind, title in KIND_TEXT:
        rows = [p for p in res["problems"] if p["kind"] == kind]
        if not rows:
            continue
        lines += ["## %s (%d)" % (title, len(rows)), "", "| Станция | Буква | Код | Стр. | Какво | Поправка |", "|---|---|---|---|---|---|"]
        for p in rows:
            fix = names_o.get(p["code"], {}).get("note", "") if kind in ("печатна грешка?", "английско име", "отрязано име") else ""
            lines.append("| %s | %s | %s | %s | %s | %s |" % (p["station"].replace("|", "/"), p["letter"], p["code"],
                                                       p["page"], p["text"].replace("|", "/"), fix))
        lines.append("")
    return "\n".join(lines)


def main(argv):
    cfg, rows, overrides = load()
    core = read_json(os.path.join(ROOT, "site", "data", "core.json"))
    res = resolve(cfg, rows, overrides, gtfs_names(core["stops"]), core["stations"])
    out = argv[1] if len(argv) > 1 else os.path.join(ROOT, "docs", "council-rows.md")
    with open(out, "w", encoding="utf-8") as f:
        f.write(report(res, overrides))
    print(json.dumps({"groups": len(res["groups"]), "stops": sum(len(g["stops"]) for g in res["groups"].values()),
                      "named": len(res["names"]), "problems": len(res["problems"]), "future": res["future"]},
                     ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv)

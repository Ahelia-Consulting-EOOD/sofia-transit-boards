"""Generates docs/boards-demo.html (hard-coded sample content for every board).

Run from the repository root: python3 -I tools/gen_boards_demo.py docs/boards-demo.html

The page is a design reference, not part of the published site: its boards
carry invented sample content, so it lives outside site/. It links the
stylesheet and the images of site/ by a path relative to where it is written,
so it opens from a local copy of the repository or from a server started at
the repository root.
"""
import os
import sys

OUT = sys.argv[1]
SITE = os.path.relpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "site"),
                       os.path.dirname(os.path.abspath(OUT))).replace(os.sep, "/") + "/"
if SITE == "./":
    SITE = ""
parts = []
w = parts.append


def en(s):
    return f'<span class="en">{s}</span>'


# ---------------------------------------------------------------- metro (c)

PERIODS = {
    "early": ("Рано сутрин", "Early mornings"),
    "morning": ("Сутрин", "Mornings"),
    "day": ("През деня", "During the day"),
    "night": ("Вечер", "Late nights"),
}


def metro_fl(first, last):
    return (
        '<div class="bm-fl"><i class="clock"></i>'
        '<p class="lbl"><span class="bg">Първи / Последен влак</span>'
        '<span class="en">First / Last train</span></p>'
        f'<p class="times">{first} - {last}</p></div>'
    )


def metro_rows(rows):
    out = ['<div class="bm-table">']
    for key, rng, hw in rows:
        bg, e = PERIODS[key]
        out.append(
            f'<div class="bm-row"><p class="period"><span class="bg">{bg}</span>{en(e)}</p>'
            f'<span class="range">{rng}</span><span class="headway">{hw}</span>'
            '<p class="unit"><span class="bg">минути</span><span class="en">minutes</span></p></div>'
        )
    out.append("</div>")
    return "".join(out)


def terminus(line, nrows):
    cls = "bm-terminus" + (" rows-3" if nrows == 3 else "")
    return (
        f'<div class="bm-fl"></div><div class="{cls}">'
        f'<span class="bg">Последна станция за <i class="metro-logo"></i><span class="bullet">{line}</span></span>'
        '<span class="bg">Моля, не се качвайте!</span>'
        f'<span class="en">All <i class="metro-logo"></i><span class="bullet">{line}</span> trains terminate here.</span>'
        '<span class="en">Please do not board these trains!</span></div>'
    )


def metro_board(bid, title, cols):
    single = len(cols) == 1
    w(f'<figure><figcaption>{title}</figcaption>')
    w(f'<section class="board board-metro{" single" if single else ""}" id="{bid}" lang="bg">')
    w('<header class="bm-head"><i class="timetable-icon"></i>'
      '<h1><span class="bg">Разписание</span><span class="en">Timetable</span></h1></header>')
    w('<div class="bm-body"><div class="bm-dirs">')
    for c in cols:
        w(f'<div class="line-{c["line"]}"><p class="bm-labels"><span>Линия {en("/ Line")}</span>'
          f'<span class="towards">направление {en("/ towards")}</span></p>'
          f'<div class="bm-line"><i class="metro-logo"></i><span class="bullet">{c["line"]}</span>'
          f'<i class="arrow"></i><p class="dest"><span class="bg">{c["bg"]}</span>{en(c["en"])}</p></div></div>')
    w('</div>')
    for day, heading in (("work", f'Работни дни {en("/ Workdays")}'),
                         ("weekend", f'Почивни дни и празници {en("/ Weekends and holidays")}')):
        w(f'<h2 class="bm-day{" weekend" if day == "weekend" else ""}">{heading}</h2><div class="bm-grid">')
        for c in cols:
            d = c[day]
            w(f'<div class="line-{c["line"]}">')
            if d.get("terminus"):
                w(terminus(c["line"], d["terminus"]))
            else:
                w(metro_fl(d["first"], d["last"]) + metro_rows(d["rows"]))
            w('</div>')
        w('</div>')
    w('</div></section></figure>')


def work_rows(first, last):
    return [("early", f"{first} - 06:30", "10-12"), ("morning", "06:30 - 10:30", "6"),
            ("day", "10:30 - 20:30", "8"), ("night", f"20:30 - {last}", "10-12")]


def weekend_rows(first, last):
    return [("morning", f"{first} - 08:30", "12-14"), ("day", "08:30 - 20:30", "12"),
            ("night", f"20:30 - {last}", "12-14")]


def day(first, last, kind):
    rows = work_rows(first, last) if kind == "work" else weekend_rows(first, last)
    return {"first": first, "last": last, "rows": rows}


# ---------------------------------------------------------- stop board (a/b)

DAY_WORK = {
    5: "19 47", 6: "03 19 35 50", 7: "05 15 30 41", 8: "04 14 24 34 44 54",
    9: "04 14 24 34 43 53", 10: "03 13 23 33 43 53", 11: "03 13 23 33 38 43 53",
    12: "03 13 23 33 43 53", 13: "03 13 23 33 43 53", 14: "03 13 23 33 43 53",
    15: "03 13 23 33 43 53", 16: "03 13 23 33 44 54", 17: "04 14 24 34 44 54",
    18: "04 14 24 34 44 54", 19: "04 14 24 34 44 54", 20: "04 10 20 30 40 50",
    21: "00 10 20 39 54", 22: "14 29 49", 23: "09 40",
}
DAY_WEEKEND = {5: "05 40", 6: "15 45", 21: "10 40", 22: "10 45", 23: "20"}
for h in range(7, 21):
    DAY_WEEKEND[h] = "10 30 50"


def hours(first_hour, n, data):
    out = ['<ol class="bs-hours">']
    for i in range(n):
        h = (first_hour + i) % 24
        mins = "".join(f"<span>{m}</span>" for m in data.get(h, "").split())
        out.append(f"<li><b>{h:02d}</b>{mins}</li>")
    out.append("</ol>")
    return "".join(out)


def stop_fl(first, last):
    return ('<div class="bs-fl"><i class="clock"></i>'
            '<p class="lbl"><span class="bg">Първи / Последен курс</span>'
            '<span class="en">First / Last service</span></p>'
            f'<p class="times">{first} - {last}</p></div>')


def transfer(items):
    out = []
    for it in items:
        if it == "M":
            out.append('<i class="metro-logo"></i>')
        elif it.isdigit():
            out.append(f'<span class="bullet line-{it}">{it}</span>')
        else:
            out.append(f'<b class="route-no night">{it}</b>')
    return '<span class="transfer">' + "".join(out) + "</span>"


def strip(cols, turns, rows, extra=""):
    out = [f'<div class="route-strip" style="--rows:{rows}{extra}">']
    for i, col in enumerate(cols):
        out.append('<ol class="route-col">')
        for st in col:
            name, e, state = st[0], st[1], st[2]
            off = st[3] if len(st) > 3 else None
            tr = st[4] if len(st) > 4 else None
            cls = [state]
            if tr:
                cls.append("has-transfer")
            style = f' style="--tw:{len(tr) * 9 + 2}pt"' if tr else ""
            out.append(f'<li class="{" ".join(cls)}"{style}>')
            if off is not None:
                out.append(f'<span class="offset">{off}</span>')
            if tr:
                out.append(transfer(tr))
            out.append(f'<span class="stop-name">{name}</span><span class="stop-en">{e}</span></li>')
        out.append("</ol>")
        if i < len(turns):
            out.append(f'<div class="route-turn{" past" if turns[i] == "past" else ""}"></div>')
    out.append("</div>")
    return "".join(out)


DAY_STRIP = [
    [("ж.к. Гоце Делчев", "Gotse Delchev", "past"),
     ("ул. Костенски водопад", "Kostenski vodopad St", "past"),
     ("ул. Г. Измирлиев", "Georgi Izmirliev St", "past"),
     ("бул. България", "Bulgaria Blvd", "past"),
     ("ул. Родопски извор", "Rodopski izvor St", "past"),
     ("бл. 214 ж.к. Борово", "bl. 214 Borovo", "past"),
     ("20-ти ДКЦ", "20th Polyclinic", "past"),
     ("36-то СУ", "36th General School", "past"),
     ("бул. Гоце Делчев", "Gotse Delchev Blvd", "past"),
     ("пл. Ручей", "Ruchey Sq", "past")],
    [("МС България", "Bulgaria metro station", "past", None, ["M", "2"]),
     ("ПГ по дизайн „Елисавета Вазова“", "E. Vazova Design Vocational School", "past"),
     ("бул. Черни връх", "Cherni vrah Blvd", "past"),
     ("ул. 6-ти септември", "Shesti septemvri St", "past"),
     ("ул. Граф Игнатиев", "Graf Ignatiev St", "past", None, ["M", "1", "4"]),
     ("пл. Орлов мост 4", "Orlov most Sq 4", "current", "0", ["M", "1", "3", "4"]),
     ("хотел Плиска", "hotel Pliska", "future", "+3"),
     ("пл. Тракия", "Trakiya Sq", "future", "+6"),
     ("Държавна печатница", "Darzhavna pechatnitsa", "future", "+8"),
     ("бул. Христофор Колумб", "Christoforo Colombo Blvd", "future", "+10")],
    [("МС Дружба", "Druzhba metro station", "future", "+12", ["M", "4"]),
     ("бл. 206 ж.к. Дружба II", "bl. 206 Druzhba II", "future", "+14"),
     ("бл. 225 ж.к. Дружба II", "bl. 225 Druzhba II", "future", "+15"),
     ("бл. 255 ж.к. Дружба II", "bl. 255 Druzhba II", "future", "+17"),
     ("Технопарк София", "Technopark Sofia", "future", "+18"),
     ("бл. 501 ж.к. Дружба II", "bl. 501 Druzhba II", "future", "+20"),
     ("ул. Димитър Пешев", "Dimitar Peshev St", "future", "+22"),
     ("ж.к. Дружба II", "Druzhba II", "future", "+24")],
]

NIGHT_STRIP = [
    [(n, e, "past") for n, e in [
        ("ж.к. Люлин I, II", "Lyulin I, II"), ("бл. 264 ж.к. Люлин II", "bl. 264 Lyulin II"),
        ("бл. 350 ж.к. Люлин III", "bl. 350 Lyulin III"), ("ж.к. Люлин III", "Lyulin III"),
        ("бл. 402 ж.к. Люлин IV", "bl. 402 Lyulin IV"), ("ул. Поручик Гр. Заворски", "Poruchik Gr. Zavorski St"),
        ("ул. Кап. В. Данаджиев", "Kapitan V. Danadzhiev St"), ("Магазин Витоша", "Magazin Vitosha"),
        ("Търговски център Люлин", "Targovski tsentar Lyulin"), ("МС Люлин", "Lyulin metro station"),
        ("бул. Панчо Владигеров", "Pancho Vladigerov Blvd"), ("ул. Търново", "Tarnovo St"),
        ("ул. Ген. Ас. Николов", "General Asen Nikolov St"), ("ул. Ген. Никола Генев", "General Nikola Genev St"),
        ("ул. Луи Пастьор", "Louis Pasteur St"), ("МС Западен парк", "Zapaden park metro station"),
        ("МС Вардар", "Vardar metro station"), ("МС Константин Величков", "Konstantin Velichkov metro station"),
        ("МС Опълченска", "Opalchenska metro station")]],
    [("бул. Христо Ботев", "Hristo Botev Blvd", "past"),
     ("МС Сердика", "Serdika metro station", "past"),
     ("пл. Княз Александър I", "Knyaz Aleksandar I Sq", "past", None, ["M", "N2", "N3", "N4"]),
     ("ул. 6-ти септември", "Shesti septemvri St", "past"),
     ("СУ Св. Климент Охридски", "Sofia University Sveti Kliment Ohridski", "past"),
     ("пл. Орлов мост 4", "Orlov most Sq 4", "current", "0"),
     ("Българска телеграфна агенция", "Bulgarian Telegraph Agency", "future", "+1"),
     ("бул. Пейо Яворов", "Peyo Yavorov Blvd", "future", "+3"),
     ("ул. Александър Жендов", "Aleksandar Zhendov St", "future", "+5"),
     ("хотел Плиска", "hotel Pliska", "future", "+6"),
     ("ж.к. Изток", "Iztok", "future", "+8"),
     ("Площад на авиацията", "Ploshtad na aviatsiyata Sq", "future", "+10"),
     ("пл. Тракия", "Trakiya Sq", "future", "+13"),
     ("ХМС", "HMS", "future", "+15"),
     ("бл. 43 ж.к. Младост I", "bl. 43 Mladost I", "future", "+17"),
     ("МС Александър Малинов", "Aleksandar Malinov metro station", "future", "+19"),
     ("бл. 222 ж.к. Младост II", "bl. 222 Mladost II", "future", "+20"),
     ("МС Акад. Александър Теодоров-Балан", "Akademik Aleksandar Teodorov-Balan metro station", "future", "+21"),
     ("бл. 327 ж.к. Младост III", "bl. 327 Mladost III", "future", "+23")],
    [("Община Младост", "Mladost Municipal District", "future", "+24"),
     ("бл. 411 ж.к. Младост IV", "bl. 411 Mladost IV", "future", "+25"),
     ("131-во СУ", "131 School", "future", "+26"),
     ("115-то пощенско клон", "115 Post Office", "future", "+28"),
     ("бл. 442 ж.к. Младост IV", "bl. 442 Mladost IV", "future", "+30"),
     ("Бизнес парк София", "Business Park", "future", "+32"),
     ("бл. 472 ж.к. Младост IV", "bl. 472 Mladost IV", "future", "+34"),
     ("бл. 480 ж.к. Младост IV", "bl. 480 Mladost IV", "future", "+35"),
     ("ж.к. Младост IV", "Mladost IV", "future", "+37"),
     ("ж.к. Младост VI", "Mladost VI", "future", "+39")],
]


def stop_board(bid, title, night):
    w(f'<figure><figcaption>{title}</figcaption>')
    w(f'<section class="board board-stop r810{" night" if night else ""}" id="{bid}" lang="bg">')
    w(f'<div class="bs-band {"night" if night else "bus"}"><span class="stop-letter">J</span>'
      '<h1 class="name"><span class="bg">пл. Орлов мост 4</span><span class="en">Orlov most Sq 4</span></h1></div>')
    w(f'<p class="bs-labels"><span>Линия {en("/ Line")}</span><span class="towards">направление {en("/ towards")}</span></p>')
    if night:
        w('<div class="bs-line bus night"><i class="mode"></i><b class="route-no">N1</b><i class="arrow"></i>'
          '<p class="dest"><span class="bg">ж.к. Младост VI</span><span class="en">Mladost VI</span></p></div>')
        w('<div class="bs-days"><div class="bs-day">'
          f'<h2>Всяка нощ {en("/ Every night")}</h2>{stop_fl("00:03", "04:03")}'
          f'{hours(23, 8, {0: "03", 1: "03", 2: "03", 3: "03", 4: "03"})}</div></div>')
        w('<p class="bs-control"><span class="bg">Линия с постоянен<br>контрол</span>'
          '<span class="en">On-board ticket inspection</span></p>')
        w(f'<h2 class="bs-route-title">Маршрут от тази спирка {en("/ Route from this stop")}</h2>')
        w(strip(NIGHT_STRIP, ["past", "future"], 19))
    else:
        w('<div class="bs-line bus"><i class="mode"></i><b class="route-no">204</b><i class="arrow"></i>'
          '<p class="dest"><span class="bg">ж.к. Дружба II</span><span class="en">Druzhba II</span></p></div>')
        w('<div class="bs-days"><div class="bs-day">'
          f'<h2>Работни дни {en("/ Workdays")}</h2>{stop_fl("05:19", "23:40")}{hours(4, 22, DAY_WORK)}</div>'
          '<div class="bs-day">'
          f'<h2>Празнични и почивни дни {en("/ Holidays &amp; weekends")}</h2>{stop_fl("05:05", "23:20")}'
          f'{hours(4, 22, DAY_WEEKEND)}</div></div>')
        w(f'<h2 class="bs-route-title">Маршрут от тази спирка {en("/ Route from this stop")}</h2>')
        w(strip(DAY_STRIP, ["past", "future"], 10))
    w('</section></figure>')


# --------------------------------------------------------------- poster (d)

def poster():
    w('<figure><figcaption>(d) Плакат „Градски транспорт от тук“, A2 портрет (по 05-han-kubrat.ai)</figcaption>')
    w('<section class="board board-poster" id="poster" lang="bg">')
    w(f'<img class="bp-schema" src="{SITE}assets/schema/poster-han-kubrat-schema.svg" alt="">')
    w(f'<img class="bp-schema-end" src="{SITE}assets/schema/poster-han-kubrat-schema-end.svg" alt="">')
    w(f'<div class="bp-modes"><img src="{SITE}assets/icons/mode-tram.svg" style="left:0" alt="">'
      f'<img src="{SITE}assets/icons/mode-trolleybus.svg" style="left:67.9pt" alt="">'
      f'<img src="{SITE}assets/icons/mode-bus.svg" style="left:136pt" alt=""></div>')
    w('<h1 class="bp-title"><span class="bg">Градски транспорт от тук</span>'
      '<span class="en">Public transport from here</span></h1><div class="bp-rule"></div>')
    w('<div class="bp-table"><div class="bp-head">'
      '<div class="c-stop">Спирка<span class="en">Stop</span></div>'
      '<div class="c-exit">Изход<span class="en">Exit</span></div>'
      '<div class="c-lines">Линии с направление<span class="en">Lines towards</span></div></div>')
    rows = [
        ("A", "2662", "3", [("bus", "26", "ж.к. Обеля I", "zh.k. Obelya I"),
                             ("bus", "86", "ж.к. Свобода", "zh.k. Svoboda"),
                             ("bus", "285", "ж.к. Връбница II", "zh.k. Vrabnitsa II"),
                             ("bus night", "N2", "кв. Обеля", "kv. Obelya")]),
        ("B", "2661", "4", [("bus", "26", "с. Гниляне", "Gnilyane"),
                             ("bus", "86", "АП Малашевци", "AP Malashevtsi"),
                             ("bus", "285", "ж.к. Хаджи Димитър", "zh.k. Hadzhi Dimitar"),
                             ("bus night", "N2", "Студентски град", "Studentski grad")]),
        ("C", "2477", "4", [("tram", "7", "ж.к. Борово", "zh.k. Borovo")]),
    ]
    for letter, code, exit_, items in rows:
        w(f'<div class="bp-row"><span class="stop-letter">{letter}</span><span class="code">{code}</span>'
          '<p class="stop-name"><span class="bg">МС Хан Кубрат</span><span class="en">Han Kubrat metro station</span></p>'
          f'<span class="exit">{exit_}</span><div class="lines">')
        for mode, no, bg, e in items:
            w(f'<div class="bp-item {mode}"><i class="mode"></i><b class="route-no">{no}</b>'
              f'<p class="dest"><span class="bg">{bg}</span><span class="en">{e}</span></p></div>')
        w('</div></div>')
    w('</div></section></figure>')


# ---------------------------------------------------------------- cards (e)

HEAD = {
    "bg": ("Столична община", "Център за градска мобилност"),
    "en": ("Sofia Municipality", "Sofia Urban Mobility Center"),
}


def lines_html(spec, cls="card-lines"):
    """spec: list of tokens: 'tram:7' 'bus:7ТМ' 'M' 'b1' '>' """
    out = []
    mode = None
    for t in spec:
        if t == "M":
            out.append('<i class="metro-logo"></i>')
        elif t[0] == "b" and t[1:].isdigit():
            out.append(f'<span class="bullet line-{t[1:]}">{t[1:]}</span>')
        elif t == ">":
            out.append('<i class="to"></i>')
            mode = None
        else:
            m, no = t.split(":")
            if m != mode:
                out.append(f'<i class="mode {m}"></i>')
                mode = m
            out.append(f'<b class="route-no {m}">{no}</b>')
    return f'<div class="{cls}">' + "".join(out) + "</div>"


CARDS = [
    ("shortened", "alert", ["tram:7", "tram:27"],
     {"bg": ("Скъсен маршрут", ["От 07.05.2026 до 01.01.2027:", "<b>до ж.к. Иван Вазов</b>"],
             ("bus:7ТМ", "Заместващ транспорт:", "от бул. Пенчо Славейков")),
      "en": ("Route alteration", ["From 07.05.2026 until 01.01.2027:", "<b>to Ivan Vazov</b>"],
             ("bus:7ТМ", "Replacement service:", "from Pencho Slaveykov Blvd"))}),
    ("replacement", "alert", ["bus:7ТМ"],
     {"bg": ("Заместващ автобус", ["От 07.05.2026 до 01.01.2027:",
                                   "<b>Прехвърлете се на спирка бул. Пенчо<br>Славейков за линии</b>"],
             ["tram:7", "tram:27"]),
      "en": ("Replacement service", ["From 07.05.2026 until 01.01.2027:",
                                     "<b>Change at Pencho Slaveykov Blvd<br>for replacement service on</b>"],
             ["tram:7", "tram:27"])}),
    ("reroute", "alert", ["tram:3"],
     {"bg": ("Маршрутни промени", ["От 07.05.2026 до 01.01.2027:",
                                   "<b>от Централна гара по бул. Княгиня<br>Мария Луиза до гара София-север</b>"], None),
      "en": ("Route alteration", ["From 07.05.2026 until 01.01.2027:",
                                  "<b>from Central Railway station via<br>Knyaginya Maria Luisa Blvd to Sofia-<br>sever Railway Station</b>"], None)}),
    ("disrupted", "alert", ["M", "b1", "b4"],
     {"bg": ("Нарушено движение", ["по линии М1 и М4 между станции",
                                   "<b>Опълченска и Стадион Васил<br>Левски</b>"], None),
      "en": ("Disrupted service", ["Along M1 and M4 between",
                                   "<b>Opalchenska and Vasil Levski Stadium<br>metro stations</b>"], None)}),
    ("metro-replacement", "alert", ["bus:M1", "bus:M4"],
     {"bg": ("Замества метро", ["До отстраняване на аварията:", "<b>Движат се вместо метро линии<br>М1 и М4</b>"], None),
      "en": ("Metro replacement", ["Until further notice:", "<b>Replacement bus service for metro<br>lines M1 and M4</b>"], None)}),
    ("new-line", "news", ["tram:15"],
     {"bg": ("Нова линия", ["От 07.05.2026 с маршрут:",
                            "<b>ж.к. Бъкстон – пл. Македония –<br>пл. Журналист – МС Витоша</b>"], None),
      "en": ("New line", ["Enters service from 07.05.2026:",
                          "<b>Buxton – Macedonia Sq – Zhurnalist<br>Sq – Vitosha metro station</b>"], None)}),
    ("new-route", "news", ["bus:85"],
     {"bg": ("Нов маршрут", ["От 07.05.2026:", "<b>от ул. Бели Дунав по бул. Ломско<br>шосе до МС Ломско шосе</b>"], None),
      "en": ("New permanent route", ["From 07.05.2026:",
                                     "<b>from Beli Dunav St via Lomsko shose<br>Blvd to Lomsko shose metro station</b>"], None)}),
    ("new-metro", "news", ["M", "b6"],
     {"bg": ("Нова метро линия", ["От 07.05.2026:", "<b>Линия М6 отваря врати с маршрут<br>от Красно село до Тракия</b>"], None),
      "en": ("New metro line", ["From 07.05.2026:",
                                "<b>Line M6 will operate between<br>Krasno Selo and Trakiya metro stations</b>"], None)}),
    ("renumber", "news", ["bus:5", ">", "bus:185"],
     {"bg": ("Линия с нов номер", ["От 10.05.2026:", "<b>Автобусна линия 5 се преномерира<br>на линия 185</b>"], None),
      "en": ("Route renumbering", ["From 10.05.2026:", "<b>Bus line 5 will be renumbered 185</b>"], None)}),
]


def card(key, kind, lines, lang, data, page):
    title, paras, extra = data
    left, right = HEAD[lang]
    stripe = "stripe hazard" if kind == "alert" else "stripe"
    w(f'<figure><figcaption>(e) Карта в превозното средство: {key} ({lang.upper()}), по стр. {page} от Приложение № 1</figcaption>')
    w(f'<section class="board card {kind} r810" id="card-{key}-{lang}" lang="{lang}">')
    w(f'<div class="{stripe}"></div>')
    w(f'<header class="card-head"><span><i class="arms"></i>{left}</span><span><i class="cgm"></i>{right}</span></header>')
    w('<div class="card-body">')
    w(lines_html(lines))
    w(f'<h2>{title}</h2>')
    w('<div class="card-text">' + "".join(f'<p class="set">{p}</p>' if "<br>" in p else f"<p>{p}</p>" for p in paras) + '</div>')
    if isinstance(extra, tuple):
        tok, l1, l2 = extra
        w(lines_html([tok], "card-extra").replace("</div>", f"<p>{l1}<br><b>{l2}</b></p></div>"))
    elif isinstance(extra, list):
        w(lines_html(extra, "card-inline"))
    w('</div></section></figure>')


# -------------------------------------------------------------- screens (f)

def row(line, bg, e, hw=None, small=False, en2=None):
    dest_cls = "dest small" if small else "dest"
    en_html = f'<span class="en">{e}</span>' + (f'<span class="en">{en2}</span>' if en2 else "")
    hw_html = (f'<p class="headway"><span class="num">{hw}</span><span class="unit">мин/min</span></p>'
               if hw else "")
    return (f'<div class="row"><i class="metro-logo"></i><span class="bullet line-{line}">{line}</span>'
            f'<p class="{dest_cls}"><span class="bg">{bg}</span>{en_html}</p>{hw_html}</div>')


def big(line, bg, e, hw=None, small=False, en2=None):
    dest_cls = "dest small" if small else "dest"
    en_html = f'<span class="en">{e}</span>' + (f'<span class="en">{en2}</span>' if en2 else "")
    hw_html = (f'<p class="headway"><span class="num">{hw}</span><span class="unit">мин/min</span></p>'
               if hw else "")
    return (f'<div class="marks"><i class="metro-logo"></i><span class="bullet line-{line}">{line}</span></div>'
            f'{hw_html}<p class="{dest_cls}"><span class="bg">{bg}</span>{en_html}</p>')


TICKER = ('<p class="ticker"><span>Движението на влаковете по М3 е нарушено поради инцидент. '
          'Моля да ни извините за неудобството!&#x2003;Service on M3 is disrupted due to an incident. '
          'We apologise for the inconvenience!</span></p>')
TICKER2 = ('<p class="ticker still" style="--shift:-14.6em"><span>Движението на влаковете по М3 е нарушено поради инцидент. '
           'Моля да ни извините за неудобството!&#x2003;Service on M3 is disrupted due to an incident. '
           'We apologise for the inconvenience!</span></p>')

UP = row("1", "Сливница", "Slivnitsa", "12")
DOWN = row("4", "П. Владигеров", "Pancho Vladigerov", "12")

SCREENS = [
    ("split", "две посоки", 39,
     f'<div class="band line-1"></div><div class="panel">{UP}</div>'
     f'<div class="band line-4"></div><div class="panel">{DOWN}</div>'),
    ("split-ticker", "две посоки с бягащ текст", 43,
     f'<div class="band line-1"></div><div class="panel">{UP}</div>'
     f'<div class="band line-4"></div><div class="panel">{DOWN}</div>{TICKER.replace("ticker", "ticker still")}'),
    ("split-terminate", "две посоки, втората завършва преди крайната", 41,
     f'<div class="band line-1"></div><div class="panel">{UP}</div>'
     f'<div class="band line-4"></div><div class="panel hazard-left">'
     + row("4", "до Искърско шосе", "trains terminate at", "12", True, "Iskarsko shose") + '</div>'),
    ("single", "една посока", 40,
     f'<div class="band line-1"></div><div class="panel"><div class="big">{big("1", "Сливница", "Slivnitsa", "12")}</div></div>'),
    ("single-ticker", "една посока с бягащ текст", 44,
     f'<div class="band line-1"></div><div class="panel"><div class="big">{big("1", "Сливница", "Slivnitsa", "12")}</div></div>{TICKER2}'),
    ("single-terminate", "една посока, влакът завършва преди крайната", 42,
     f'<div class="band line-4"></div><div class="panel hazard-left"><div class="big">'
     + big("4", "до Искърско шосе", "trains terminate at", "12", True, "Iskarsko shose") + '</div></div>'),
    ("incoming-split", "пристигащ влак в едната посока", 45,
     f'<div class="band line-1"></div><div class="panel">{UP}</div>'
     f'<div class="band line-4"></div><div class="panel light">' + row("4", "Пристигащ влак", "Train incoming") + '</div>'),
    ("incoming", "пристигащ влак, един екран", 46,
     '<div class="band line-1"></div><div class="panel light"><div class="big incoming">'
     + big("1", "Пристигащ влак", "Train incoming") + '</div></div>'),
    ("no-further", "няма повече влакове в едната посока", 47,
     f'<div class="band line-1"></div><div class="panel">{row("1", "Сливница", "Slivnitsa", "4")}</div>'
     f'<div class="band line-4"></div><div class="panel dark">' + row("4", "Няма повече влакове", "No further trains") + '</div>'),
    ("leave", "няма повече влакове, напуснете станцията", 48,
     '<div class="band line-1"></div><div class="panel"><div class="message">'
     '<div class="marks"><i class="metro-logo"></i><span class="bullet line-1">1</span></div>'
     '<span class="bg">Не се очакват повече влакове.</span><span class="bg">Моля, напуснете станцията!</span>'
     '<span class="en">No further trains.</span><span class="en">Please leave the station!</span></div></div>'),
]


def screen(key, desc, page, inner):
    w(f'<figure><figcaption>(f) Екран в метрото: {desc}, по стр. {page} от Приложение № 1</figcaption>')
    w(f'<section class="board screen r810" id="screen-{key}" lang="bg">{inner}</section></figure>')


# ------------------------------------------------------------------ page

w('''<!doctype html>
<html lang="bg">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Табла: образци</title>
<link rel="stylesheet" href="__SITE__css/boards.css">
<style>
  /* Page chrome of the demo only; the boards themselves are styled by boards.css. */
  body { margin: 0; padding: 24px; background: #c9c9c9; font-family: "Sofia Sans", sans-serif; color: #231F20; }
  .demo-intro { max-width: 60em; margin: 0 0 24px; line-height: 1.4; }
  .demo-intro code { font-size: 0.95em; }
  figure { margin: 0 0 40px; }
  figcaption { margin: 0 0 8px; font-size: 15px; }
  .board { box-shadow: 0 1px 6px rgba(0, 0, 0, 0.25); }
  html.single body { padding: 0; background: #fff; }
  html.single figure { margin: 0; }
  html.single figcaption, html.single .demo-intro { display: none; }
  html.single .board { box-shadow: none; }
  @media print {
    body { padding: 0; background: #fff; }
    figure { margin: 0; }
    figcaption, .demo-intro { display: none; }
    .board { box-shadow: none; }
  }
</style>
<script>
  // ?board=<id> shows that board alone at the top left corner (for screenshots and single prints).
  const only = new URLSearchParams(location.search).get("board");
  if (only) document.documentElement.classList.add("single");
  addEventListener("DOMContentLoaded", () => {
    if (!only) return;
    const b = document.getElementById(only);
    if (b) document.body.replaceChildren(b.closest("figure"));
  });
</script>
</head>
<body>
<div class="demo-intro">
<h1>Образци на таблата</h1>
<p>Страницата показва всеки вид табло с твърдо записано примерно съдържание. Всяко табло е в реален размер в пунктове
и се отпечатва на собствения си формат хартия (A3, A4 или A2) при мащаб 100 %. Параметърът <code>?board=&lt;id&gt;</code>
показва само едно табло, например <code>?board=metro-1-4</code>. Описанието е в <code>docs/design-notes.md</code>.
Страницата е справка за оформлението и не е част от публикувания сайт, а съдържанието на таблата е измислено.</p>
</div>
'''.replace("__SITE__", SITE))

metro_board("metro-1-4-terminus", "(c) Разписание в метрото с „Последна станция“, A3 (по 01-slivnitsa.ai, стр. 1)", [
    {"line": 1, "bg": "Сливница", "en": "Slivnitsa",
     "work": {"terminus": 4}, "weekend": {"terminus": 3}},
    {"line": 4, "bg": "Обеля", "en": "Obelya",
     "work": day("04:57", "23:41", "work"), "weekend": day("04:59", "23:43", "weekend")},
])
metro_board("metro-1-4", "(c) Разписание в метрото за две линии, A3 (по 01-slivnitsa.ai, стр. 2)", [
    {"line": 1, "bg": "Бизнес парк", "en": "Business Park",
     "work": day("05:03", "23:29", "work"), "weekend": day("05:09", "23:23", "weekend")},
    {"line": 4, "bg": "Летище София", "en": "Sofia Airport",
     "work": day("04:56", "23:18", "work"), "weekend": day("04:59", "23:07", "weekend")},
])
metro_board("metro-2", "(c) Разписание в метрото за една посока, A3 (по 08-tsentralna-gara.ai, стр. 1)", [
    {"line": 2, "bg": "Витоша", "en": "Vitosha",
     "work": day("05:11", "23:55", "work"), "weekend": day("05:13", "23:59", "weekend")},
])
stop_board("stop-day", "(a) Табло на наземна спирка, A4 портрет (по стр. 14 от Приложение № 1)", False)
stop_board("stop-night", "(b) Табло на нощна линия, A4 портрет (по стр. 15 от Приложение № 1)", True)
poster()
pages = {"shortened": (19, 20), "replacement": (21, 22), "reroute": (23, 24), "disrupted": (25, 26),
         "metro-replacement": (27, 28), "new-line": (29, 30), "new-route": (31, 32), "new-metro": (33, 34),
         "renumber": (35, 36)}
for key, kind, lines, data in CARDS:
    for lang in ("bg", "en"):
        card(key, kind, lines, lang, data[lang], pages[key][0 if lang == "bg" else 1])
for s in SCREENS:
    screen(*s)
w("</body>\n</html>\n")

open(OUT, "w", encoding="utf-8").write("\n".join(parts))
print("written", OUT)

"""Привежда имената от GTFS към изписването на таблата на Гергин Борисов.

Целевият стил (от таблата на Гергин Борисов; файловете му не са част от публичното хранилище):
  „пл. Орлов мост 4 / Orlov most Sq 4“, „ж.к. Дружба II / Druzhba II“,
  „бл. 208 ж.к. Дружба II / bl. 208 Druzhba II“, „МС България / Bulgaria metro station“,
  „ул. Г. Измирлиев / G. Izmirliev St“, „ул. Костенски водопад / Kostenski vodopad St“.

Правилото за главните букви в българските имена:
  1. Дума, която в източника вече е с малки букви (имената, писани от човек), остава
     такава, каквато е; поправят се само съкращенията пред името (Ул. -> ул.).
  2. Дума изцяло с главни букви получава главна първа буква, освен когато:
     - е служебно съкращение пред името (ул., бул., пл., ж.к., кв., бл., с.) или предлог;
     - е съкращение от главни букви (ДКЦ, СУ, МБАЛ, думи без гласни);
     - е римска цифра (и кирилските І и Х в римски числа стават латински I и X);
     - не е първа в името и в имената, писани от човек в същия GTFS, се среща с малка
       буква (например „мост“, „градина“, „река“), или е в краткия списък
       с нарицателни имена COMMON по-долу.
  3. Цифрата след име на жилищен комплекс става римска: „Ж.К. ДРУЖБА-2“ -> „ж.к. Дружба II“.
     Имената на комплексите се вземат от самите данни (думите след „ж.к.“).

Английските имена се транслитерират от почистеното българско име по чл. 4 и 5
от Закона за транслитерацията и служебните думи се превеждат („ул. X“ -> „X St“).
Когато GTFS има истински превод (не транслитерация), например „Sofia Airport“, се взема той.
"""
import difflib, re

# служебни съкращения пред име, които се пишат с малка буква
PREFIX = {"ул.", "бул.", "пл.", "ж.к.", "кв.", "бл.", "с.", "гр.", "м.", "в.з.", "к.к.", "ж.п.", "жп", "вх.",
          "ет.", "яз.", "вр.", "х."}
# предлози и съюзи
FUNC = {"на", "и", "за", "до", "от", "в", "по", "при", "към", "край", "със", "с", "под", "над", "след"}
# нарицателни имена, които в средата на име се пишат с малка буква (допълват наученото от данните)
COMMON = {"река", "мост", "моста", "град", "градина", "извор", "водопад", "печатница", "поле", "село", "баня",
          "купел", "шосе", "гора", "парк", "гара", "пазар", "пазара", "път", "махала", "зона", "център",
          "центъра", "болница", "болницата", "долина", "чешма", "поляна", "планина", "връх", "проход", "клон",
          "фабрика", "завод", "гробищен", "скала", "ханче", "станция", "възел", "база", "дом", "театър", "институт", "академия",
          "университет", "гимназия", "училище", "зала", "стадион", "стадиона", "стопанство", "събрание",
          "дворец", "културата", "хали", "паметник", "паметника", "порта", "предградие", "изкуство",
          "рехабилитация", "техника", "ливада", "ливади", "обител", "камък", "шапка", "сълза", "брод", "рог",
          "хората", "музей", "езеро", "езерото", "паркинг", "линия", "депо", "лифт", "лифта", "желание",
          "временна", "опера", "кула", "магистрала", "клиника", "болница", "поликлиника", "комплекс", "църква",
          "манастир", "параклис", "площад", "сервиз", "складове", "склад", "спирка"}
# дума в началото на име, която описва вида на обекта и по образеца на таблата е с малка буква
DESCRIPTOR = {"хотел", "езеро", "кино", "храм", "село", "местност"}
# съкращения от главни букви, които не се познават по липсата на гласни
UPPER = {"СУ", "ОУ", "СОУ", "МС", "АП", "ИЕЦ", "УМБАЛ", "МБАЛ", "УМБАЛСМ", "СБАЛ", "НСБАЛ", "ВМА", "НСА",
         "УНСС", "УАСГ", "ХТМУ", "ЛТУ", "БАН", "НБУ", "ТУ", "МВР", "КАТ", "ОДЗ", "АД", "ЕАД", "ООД", "НУ",
         "АЕЦ", "ТЕЦ", "ТИР", "ЦУМ", "НПЗ", "ВИАС", "МОЛ", "НИМ", "РУ", "СДВР", "БНР", "НАТФИЗ", "УХО",
         "ВСУ", "ВИК", "ЕООД", "ЦСКА", "МГУ", "СБА", "ВТУ", "ПГ", "ОЦ"}
NOT_UPPER = {"жп", "д-р"}
VOWELS = set("аеиоуъюяѝэыАЕИОУЪЮЯЍЭЫ")
ROMAN = re.compile(r"^(X{0,3})(IX|IV|V?I{0,3})$")
CYR_ROMAN = str.maketrans({"І": "I", "і": "I", "Х": "X", "х": "X"})
ROMAN_NUM = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV"]
# съчетания с точки, които не се разделят с интервал
COMPOUND = re.compile(r"(?i)(ж\.\s?к\.|ж\.\s?п\.|в\.з\.|к\.к\.|о\.п\.)")

_lex_low, _lex_up, _complexes = set(), set(), set()


def _is_caps(w):
    letters = [c for c in w if c.isalpha()]
    return bool(letters) and all(c.isupper() for c in letters)


def _human(name):
    """Името е писано от човек, когато поне половината букви са малки."""
    letters = [c for c in name if c.isalpha()]
    return bool(letters) and sum(c.islower() for c in letters) * 2 >= len(letters)


def _roman(w):
    """Римско число или None. Приема кирилските І и Х, които GTFS понякога използва."""
    core = w.strip("(),")
    if not core or len(core) > 5:
        return None
    lat = core.translate(CYR_ROMAN)
    if lat and set(lat) <= set("IVX") and ROMAN.match(lat) and (set(core) & set("IVXІі") or len(core) <= 3):
        return w.replace(core, lat)
    return None


def _spacing(name):
    """Нормализира интервалите, тиретата, кавичките и интервала след съкращения."""
    name = re.sub(r"\s+", " ", name.strip())
    # кавички: "..." -> „...“
    name = re.sub(r'"([^"]*)"', "„\\1“", name)
    name = name.replace('"', "")
    # интервал след точка, освен в съчетанията ж.к., ж.п. и т.н. и в десетични числа
    keep = {}

    def protect(m):
        k = "\x00%d\x00" % len(keep)
        keep[k] = re.sub(r"\s", "", m.group(0))
        return k
    name = COMPOUND.sub(protect, name)
    name = re.sub(r"(?<=[^\d\W]\.)(?=[\w\x00])", " ", name)
    name = re.sub(r"\bЖК\b", "Ж.К.", name)
    for k, v in keep.items():
        name = name.replace(k, v)
    name = re.sub(r"(ж\.к\.|ж\.п\.|в\.з\.|к\.к\.)(?=\w)", r"\1 ", name, flags=re.I)
    name = re.sub(r"(?<=\w) -(?=\d)", "-", name)  # „ДРУЖБА -1“
    # „117 - ТО СОУ“ -> „117-то СОУ“
    name = re.sub(r"(?i)(\d)\s*-\s*(ти|ви|ри|ми|то|во|ро|мо|та|ва|ра|ма)\b", r"\1-\2", name)
    # разделител: тире с интервал от поне едната страна, както и „-временна“
    name = re.sub(r"\s*-\s*(временна|вр\.)(?=$|\s+-\s)", " – временна", name, flags=re.I)
    name = re.sub(r"\s+вр\.$", " – временна", name, flags=re.I)
    name = re.sub(r"(?<=\S) +- *(?=\S)|(?<=\S)- +(?=\S)", " – ", name)
    name = re.sub(r"\s*,\s*", ", ", name)
    name = re.sub(r"\(\s*", "(", name)
    name = re.sub(r"\s*\)", ")", name)
    return name.strip(" ,")


def learn(names):
    """Научава от имената, писани от човек, кои думи в средата на име са с малка буква
    и кои съкращения са с главни; научава и имената на жилищните комплекси."""
    low, cap, up = {}, {}, {}
    segs = [seg for raw in names for seg in _spacing(raw).split(" – ")]
    for name in segs:
        words = name.split(" ")
        human = _human(name)
        for i, w in enumerate(words):
            for part in w.split("-"):
                core = part.strip("„“(),")
                if not core or not core[0].isalpha():
                    continue
                key = core.lower()
                if human and _is_caps(core) and len(core) >= 2 and not core.endswith("."):
                    up[key] = up.get(key, 0) + 1
                if not human or i == 0 or words[i - 1].lower() in PREFIX or words[i - 1] == "–":
                    continue
                if core[0].islower():
                    low[key] = low.get(key, 0) + 1
                elif not _is_caps(core):
                    cap[key] = cap.get(key, 0) + 1
        # имена на комплекси: до две думи след „ж.к.“
        m = re.search(r"(?i)ж\.к\. ((?:[^\W\d]+)(?: [^\W\d]{3,})?)", name)
        if m:
            parts = m.group(1).split(" ")
            if len(parts) == 2 and (_roman(parts[1]) or parts[1].lower() in FUNC):
                parts = parts[:1]
            _complexes.add(" ".join(parts).lower())
            _complexes.add(parts[0].lower())
    _lex_low.clear()
    _lex_low.update(k for k, n in low.items() if n > cap.get(k, 0))
    _lex_up.clear()
    _lex_up.update(k.upper() for k, n in up.items() if n >= 1 and k not in NOT_UPPER and k not in PREFIX)


def _cap(part):
    m = re.match(r"^([^\w]*)(\w)(.*)$", part, re.S)
    return m.group(1) + m.group(2).upper() + m.group(3).lower() if m else part


def _word(w, start, prev, nxt, last):
    """Една дума от име изцяло с главни букви (или смесено име)."""
    core = w.strip("„“(),")
    if not core:
        return w
    low = w.lower()
    lcore = core.lower()
    if not _is_caps(core):  # писана от човек: само служебните съкращения се поправят
        return low if lcore in PREFIX and len(core) > 1 else w
    r = _roman(w)
    if r:
        return r
    if core[0].isdigit():  # 20-ти, 36-то, 208
        return low
    if lcore in NOT_UPPER:
        return low
    if core in UPPER or core in _lex_up:
        return w
    if len(core) >= 2 and core.isalpha() and not (set(core) & VOWELS) and re.match(r"[А-Я]", core):
        return w  # ДКЦ, НДК, ПГ
    if len(core) == 1 or (len(core) == 2 and core.endswith(".")):  # единична буква или инициал
        letter = core[0]
        if core.endswith("."):
            initial_ctx = (prev and re.fullmatch(r"[A-ZА-Я]\.", prev.strip("„(")) is not None) or \
                          (nxt and re.fullmatch(r"[A-ZА-Яа-я]\.", nxt) is not None) or \
                          (prev or "").lower() in {"ул.", "бул.", "пл."}
            if lcore in PREFIX and not initial_ctx:
                return low
            return w
        if last and letter.isalpha():  # ж.к. Левски В
            return w
        if lcore in FUNC and not start:
            return low
        return w
    if lcore in PREFIX:
        return low
    if lcore in FUNC and not start:
        return low
    if start and lcore in DESCRIPTOR and nxt:
        return low
    parts = low.split("-")
    out = []
    for j, p in enumerate(parts):
        pc = p.strip("„“(),")
        mid = not start or j > 0
        if pc and mid and (pc in _lex_low or pc in COMMON) and pc.upper() not in _lex_up:
            out.append(p)
        elif pc in {"р"} and j > 0:  # д-р
            out.append(p)
        else:
            out.append(_cap(p))
    return "-".join(out)


def _complex_numbers(name):
    """„Дружба-2“, „Обеля 2“, „Люлин-1,2“ -> „Дружба II“, „Обеля II“, „Люлин I, II“."""
    if not _complexes:
        return name
    alts = "|".join(sorted((re.escape(c) for c in _complexes), key=len, reverse=True))
    pat = re.compile(r"(?i)\b(" + alts + r")(?: ?- ?| )(\d{1,2})([а-я]?)((?:, ?\d{1,2})*)(?=$|[\s,)–])")

    def sub(m):
        nums = [m.group(2)] + re.findall(r"\d{1,2}", m.group(4))
        if any(int(n) == 0 or int(n) >= len(ROMAN_NUM) for n in nums):
            return m.group(0)
        rom = [ROMAN_NUM[int(n)] for n in nums]
        rom[0] += m.group(3).lower()
        return m.group(1) + " " + ", ".join(rom)
    return pat.sub(sub, name)


def nice(name):
    name = _spacing(name or "")
    if not name:
        return name
    name = " – ".join(_segment(seg) for seg in name.split(" – "))
    name = re.sub(r"(?i)\bпо желание\b", "по желание", name)
    name = re.sub(r"(?i)\bвременна\b", "временна", name)
    return _complex_numbers(name)


def _segment(name):
    # МЕТРОСТАНЦИЯ X -> МС X, по образеца на таблата
    name = re.sub(r"(?i)^метростанция\s+", "МС ", name)
    words = name.split(" ")
    out = []
    for i, w in enumerate(words):
        prev = words[i - 1] if i else ""
        nxt = words[i + 1] if i + 1 < len(words) else ""
        last = (i + 1 == len(words)) or w.endswith(",")
        lp = out[-1].lower().strip("„(") if out else ""
        # началото на група: първа дума, след служебно съкращение, запетая, кавичка,
        # скоба или „Изход“, „Асансьор“, „МС“
        start = (i == 0 or lp in PREFIX or prev.endswith(",") or w[:1] in "„("
                 or lp in {"изход", "асансьор", "мс"} or (i == 1 and lp in DESCRIPTOR))
        out.append(_word(w, start, prev, nxt, last))
    return " ".join(out)


# ---------------------------------------------------------------- английски

TR = {"а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ж": "zh", "з": "z", "и": "i", "й": "y",
      "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
      "ф": "f", "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sht", "ъ": "a", "ь": "y", "ю": "yu", "я": "ya",
      "ѝ": "i", "э": "e", "ы": "y"}


def translit(s):
    """Транслитерация по чл. 4 и чл. 5 от Закона за транслитерацията."""
    out = []
    for i, c in enumerate(s):
        lc = c.lower()
        if lc not in TR:
            out.append(c)
            continue
        t = TR[lc]
        if lc == "я" and i > 0 and s[i - 1].lower() == "и" and (i + 1 == len(s) or not s[i + 1].isalpha()):
            t = "a"  # „ия“ в края на думата -> „ia“
        if c.isupper():
            nxt = s[i + 1] if i + 1 < len(s) else ""
            prv = s[i - 1] if i else ""
            t = t.upper() if (nxt.isupper() or (not nxt.isalpha() and prv.isupper())) and len(t) > 1 else t.capitalize()
        out.append(t)
    return "".join(out)


# Английските имена следват Приложение № 1 към Наредбата за именуване и преименуване на
# общински обекти (Решение № 579 на Столичния общински съвет от 24.07.2025 г.,
# sources/council/r-579-2025.pdf): ул./бул./пл. стават St/Blvd/Sq след името; кварталите,
# жилищните комплекси, градовете и селата нямат съкращение на английски; „алея X“ е
# „X Alley“; „гара X“ и „жп спирка X“ са „X Railway Station“; „автогара X“ е „X Bus Station“;
# „МС X“ е „X metro station“; „Централна жп гара“ е „Central Railway Station“, а
# „Летище София“ е „Sofia Airport“.
SUFFIX_EN = {"ул.": "St", "бул.": "Blvd", "пл.": "Sq", "алея": "Alley", "гара": "Railway Station",
             "автогара": "Bus Station", "мс": "metro station"}
PREFIX_EN = {"бл.": "bl.", "кв.": "", "ж.к.": "", "с.": "", "гр.": "", "изход": "Exit", "асансьор": "Elevator",
             "вх.": "ent.", "яз.": "dam"}
PHRASE_EN = [("по желание", "on request"), ("временна", "temporary")]
# цели групи думи с превод от приложението; проверяват се в началото на групата
WHOLE_EN = [(("централна", "жп", "гара"), "Central Railway Station"), (("централна", "гара"), "Central Railway Station"),
            (("централна", "автогара"), "Central Bus Station"), (("летище", "софия"), "Sofia Airport"),
            (("жп", "спирка"), None)]
# имена, при които правило от приложението има превес над превода в GTFS
ANNEX_SUFFIXES = {"Alley", "Railway Station", "Bus Station", "metro station"}


def _en_group(words):
    """Една група думи (между разделители): „ул. X Y 4“ -> „X Y St 4“."""
    low = [w.lower() for w in words]
    for key, en in WHOLE_EN:
        if tuple(low[:len(key)]) == key:
            if en is None:   # „жп спирка X“ -> „X Railway Station“
                return _en_group(["гара"] + words[len(key):])
            return [en] + [translit(w) for w in words[len(key):]]
    out, suffix = [], None
    for i, w in enumerate(words):
        lw = w.lower()
        if lw in SUFFIX_EN and i == 0:   # „кв. Гара Искър“ е квартал, а не гара
            suffix = SUFFIX_EN[lw]
            continue
        if lw in PREFIX_EN:
            if PREFIX_EN[lw]:
                out.append(PREFIX_EN[lw])
            continue
        out.append(translit(w))
    if suffix:
        tail = []
        while out and re.fullmatch(r"\d+[a-zA-Z]?", out[-1]) and len(out) > 1:
            tail.insert(0, out.pop())
        out = out + [suffix] + tail
    return out


def _clean_en(s):
    s = re.sub(r"\s+", " ", s.strip())
    s = re.sub(r"\b(St|Sq|Blvd|Str)\.", r"\1", s)
    s = re.sub(r"(?<=\S) +- +(?=\S)", " – ", s)
    if _is_caps(s):
        s = " ".join(_cap(w) if len(w) > 3 else w for w in s.split(" "))
    return s


def _letters(s):
    s = s.lower().replace("tch", "ch").replace("j", "zh").replace("w", "v")
    return re.sub(r"[^a-z0-9]", "", s)


def nice_en(bg, translation=""):
    """Английско име: истинският превод от GTFS, ако има такъв, иначе транслитерация с превод
    на служебните думи. `bg` е вече почистеното българско име."""
    if not bg:
        return ""
    segs = bg.split(" – ")
    if len(segs) > 1:
        # имената на линии „А – Б – А“: всяка част се превежда отделно
        tsegs = re.split(r"\s+[-–]\s+", translation.strip()) if translation else []
        if len(tsegs) != len(segs):
            tsegs = [""] * len(segs)
        return " – ".join(nice_en(b, t) for b, t in zip(segs, tsegs))
    own = bg
    for a, b in PHRASE_EN:
        own = re.sub(r"(?i)\b" + a + r"\b", b, own)
    groups, cur = [], []
    for w in own.split(" "):
        if w == "–":
            groups.append(cur)
            groups.append(["–"])
            cur = []
        elif w.endswith(","):
            cur.append(w[:-1])
            groups.append(cur)
            groups.append([","])
            cur = []
        else:
            cur.append(w)
    groups.append(cur)
    words = []
    for g in groups:
        if g == [","]:
            if words:
                words[-1] += ","
        elif g == ["–"]:
            words.append("–")
        else:
            words.extend(_en_group(g))
    own = re.sub(r"\s+", " ", " ".join(w for w in words if w)).strip()
    own = own.replace("„", '"').replace("“", '"')
    annex = any(x in own for x in ANNEX_SUFFIXES) or own.startswith(("Central Railway Station", "Central Bus Station", "Sofia Airport"))
    if translation and not annex:
        t = _clean_en(translation)
        # преводът се взема, когато не е просто транслитерация на българското име
        ratio = difflib.SequenceMatcher(None, _letters(t), _letters(translit(bg))).ratio()
        if ratio < 0.75:
            return t
    return own

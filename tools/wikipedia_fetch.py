"""Downloads the Bulgarian Wikipedia articles of the Sofia metro stations.

Usage: python3 tools/wikipedia_fetch.py OUT_DIR

OUT_DIR must not exist; the script creates it and writes `articles.json`:
the members of „Категория:Станции на Софийското метро“, each with its page id,
revision id, revision time, wikitext and the files the article uses. The text
of the articles is under CC BY-SA 4.0 (attribution: the Wikipedia authors of
each revision). The request carries a generic User-Agent and nothing else.

Only the standard library is used. The output is read later with
`python3 -I pipeline/wikipedia.py`.
"""
import json
import os
import sys
import urllib.parse
import urllib.request

API = "https://bg.wikipedia.org/w/api.php"
CATEGORY = "Категория:Станции на Софийското метро"
UA = "pt-prototype/0.1"


def get(params):
    q = urllib.parse.urlencode(dict(params, format="json", formatversion="2"))
    req = urllib.request.Request(API + "?" + q, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def main(out):
    os.makedirs(out)          # fails if it exists: every download gets a new folder
    members = get({"action": "query", "list": "categorymembers", "cmtitle": CATEGORY, "cmlimit": "500"})
    titles = sorted(m["title"] for m in members["query"]["categorymembers"] if m["ns"] == 0)
    pages = []
    for i in range(0, len(titles), 20):
        d = get({"action": "query", "titles": "|".join(titles[i:i + 20]), "prop": "revisions|images",
                 "rvprop": "ids|timestamp|content", "rvslots": "main", "imlimit": "500"})
        for p in d["query"]["pages"]:
            r = p["revisions"][0]
            pages.append({"title": p["title"], "pageid": p["pageid"], "revid": r["revid"],
                          "timestamp": r["timestamp"], "images": [x["title"] for x in p.get("images", [])],
                          "wikitext": r["slots"]["main"]["content"]})
    pages.sort(key=lambda p: p["title"])
    with open(os.path.join(out, "articles.json"), "w", encoding="utf-8") as f:
        json.dump({"source": API, "category": CATEGORY, "licence": "CC BY-SA 4.0", "pages": pages},
                  f, ensure_ascii=False, indent=1)
        f.write("\n")
    print(len(pages), "articles")


if __name__ == "__main__":
    main(sys.argv[1])

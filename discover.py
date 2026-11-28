"""Find new free English podcasts by theme and add them to feeds.json. Works without any API key.

Sources: the open fyyd podcast directory (categories and keyword search). Every candidate is checked
by downloading its RSS feed: English, active, enough episodes, cover art, playable audio, not explicit.

Usage
    python discover.py                 # dry run: writes discovery-report.md, changes nothing
    python discover.py --apply         # adds the best new podcasts to feeds.json
    python discover.py --apply --prune # also removes automatically added podcasts that went silent or broke
    python discover.py --theme stats --apply   # one theme only

Settings (themes, keywords, filters, caps, blocklist) live in discovery.json.
Podcasts added by hand in feeds.json are never removed; only entries marked "auto": true can be pruned.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

from defusedxml import ElementTree as ET

ROOT = Path(__file__).resolve().parent
FEEDS = ROOT / "feeds.json"
SETTINGS = json.loads((ROOT / "discovery.json").read_text(encoding="utf-8"))
REPORT = ROOT / "discovery-report.md"
FYYD = "https://api.fyyd.de/0.2"
UA = "ListeningRoom/1.0 (+podcast discovery for English practice)"
NS = {"itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd", "podcast": "https://podcastindex.org/namespace/1.0"}
TODAY = date.today()


# ---------- helpers ----------
def get_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def norm_url(url: str) -> str:
    u = urllib.parse.urlsplit(url.strip().lower())
    return (u.netloc.removeprefix("www.") + u.path.rstrip("/") + ("?" + u.query if u.query else ""))


def norm_title(title: str) -> str:
    t = re.sub(r"\(.*?\)|\[.*?\]", " ", title.lower())
    t = re.sub(r"\b(the|podcast|show|with)\b", " ", t)
    return re.sub(r"[^a-z0-9]+", "", t)


def slug(title: str, taken: set[str]) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40].strip("-") or "podcast"
    s, n = base, 2
    while s in taken:
        s, n = f"{base}-{n}", n + 1
    taken.add(s)
    return s


def days_since(iso: str | None) -> int | None:
    if not iso:
        return None
    try:
        d = datetime.fromisoformat(iso.replace("Z", "+00:00")).date()
    except ValueError:
        return None
    return (TODAY - d).days


# ---------- step 1: candidates from fyyd ----------
def fyyd_candidates(theme: dict) -> list[dict]:
    found: list[dict] = []
    for cat in theme.get("fyyd_categories", []):
        try:
            found += get_json(f"{FYYD}/category?category_id={cat}&count=50").get("data", {}).get("podcasts", [])
        except Exception as exc:
            print(f"    fyyd category {cat}: {exc}", file=sys.stderr)
        time.sleep(0.3)
    for term in theme.get("terms", []):
        try:
            found += get_json(f"{FYYD}/search/podcast?" + urllib.parse.urlencode({"term": term, "count": 50})).get("data", [])
        except Exception as exc:
            print(f"    fyyd search '{term}': {exc}", file=sys.stderr)
        time.sleep(0.3)
    return found


def prefilter(p: dict, theme: dict, f: dict) -> str | None:
    """Cheap checks on directory metadata. Returns a rejection reason, or None."""
    lang = (p.get("language") or "").lower()
    if not any(lang == l or lang.startswith(l + "-") for l in f["languages"]):
        return "language"
    age = days_since(p.get("lastpub"))
    if age is None or age > f["max_days_since_last_episode"]:
        return "inactive"
    if (p.get("episode_count") or 0) < f["min_episodes"]:
        return "too few episodes"
    if not (p.get("xmlURL") or "").startswith("http"):
        return "no feed"
    text = f"{p.get('title', '')} {p.get('description', '')}"
    if any(re.search(pat, text) for pat in SETTINGS["blocklist"]["title_patterns"]):
        return "blocklist"
    if theme.get("must_match"):
        # the topic must be in the title, or come back at least twice in the description
        title = p.get("title", "")
        if theme.get("strict"):
            # strict themes: the topic must be in the title (or the author, if the theme allows it)
            head = title + (f" {p.get('author', '')}" if theme.get("match_author") else "")
            return None if re.search(theme["must_match"], head) else "off topic"
        in_head = re.search(theme["must_match"], title)
        if not in_head and len(re.findall(theme["must_match"], p.get("description") or "")) < 2:
            return "off topic"
    return None


# ---------- step 2: check the real feed ----------
def check_feed(url: str, overrides: dict | None = None) -> dict:
    """Downloads and inspects an RSS feed. Returns facts about it, or {'error': ...}."""
    f = {**SETTINGS["filters"], **(overrides or {})}
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = resp.read(25_000_000)
        root = ET.fromstring(data)
    except Exception as exc:
        return {"error": f"unreadable ({type(exc).__name__})"}
    ch = root.find("channel")
    if ch is None:
        return {"error": "not RSS"}
    text = lambda el, path: ((el.find(path, NS).text or "").strip() if el.find(path, NS) is not None and el.find(path, NS).text else "")
    lang = text(ch, "language").lower()
    if lang and not any(lang == l or lang.startswith(l + "-") for l in f["languages"]):
        return {"error": f"language {lang}"}
    explicit = text(ch, "itunes:explicit").lower() in ("yes", "true", "explicit")
    if explicit and not f["allow_explicit"]:
        return {"error": "explicit"}
    img = ch.find("itunes:image", NS)
    image = (img.get("href", "") if img is not None else "") or text(ch, "image/url")
    if f["require_cover"] and not image.startswith("http"):
        return {"error": "no cover"}
    items = ch.findall("item")
    audio, dates, timed = 0, [], 0
    for it in items[:60]:
        enc = it.find("enclosure")
        if enc is not None and enc.get("url", "").startswith("http") and ("audio" in (enc.get("type") or "audio") or enc.get("url", "").split("?")[0].endswith((".mp3", ".m4a", ".aac"))):
            audio += 1
        try:
            dates.append(parsedate_to_datetime(text(it, "pubDate")).astimezone(timezone.utc).date())
        except (TypeError, ValueError, IndexError):
            pass
        if any((t.get("type") or "").lower().find(k) >= 0 for t in it.findall("podcast:transcript", NS) for k in ("vtt", "srt", "subrip", "json")):
            timed += 1
    if audio < 5:
        return {"error": "too few audio episodes"}
    if not dates:
        return {"error": "no dates"}
    if (TODAY - max(dates)).days > f["max_days_since_last_episode"]:
        return {"error": "inactive", "latest": max(dates).isoformat()}
    return {"title": text(ch, "title"), "author": text(ch, "itunes:author"), "image": image,
            "latest": max(dates).isoformat(), "episodes": len(items), "timed": timed}


def relevance(p: dict, theme: dict) -> int:
    """How many of the theme's keywords appear in the title and description."""
    text = f"{p.get('title', '')} {p.get('subtitle', '')} {p.get('description', '')}".lower()
    return sum(1 for t in theme.get("terms", []) if t.lower() in text)


def score(p: dict, facts: dict, theme: dict) -> float:
    recency = max(0, 1 - (TODAY - date.fromisoformat(facts["latest"])).days / 365)
    return (math.log1p(p.get("episode_count") or facts["episodes"]) + 2 * recency
            + (2 if facts["timed"] else 0) + 1.5 * min(3, relevance(p, theme)))


# ---------- main ----------
def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="write the new podcasts into feeds.json")
    ap.add_argument("--prune", action="store_true", help="remove auto-added podcasts that are broken or silent")
    ap.add_argument("--theme", help="only this theme id")
    ap.add_argument("--max-per-theme", type=int, help="override per_theme_max")
    args = ap.parse_args()

    feeds = json.loads(FEEDS.read_text(encoding="utf-8"))
    groups = {g["id"]: g for g in feeds["groups"]}
    cap = args.max_per_theme or SETTINGS["per_theme_max"]
    per_run = SETTINGS["add_per_theme_per_run"]
    blocked_urls = {norm_url(u) for u in SETTINGS["blocklist"]["urls"]}
    known_urls = {norm_url(f["url"]) for g in feeds["groups"] for f in g["feeds"]} | blocked_urls
    known_titles = {norm_title(f["name"]) for g in feeds["groups"] for f in g["feeds"]}
    taken_ids = {f["id"] for g in feeds["groups"] for f in g["feeds"]}
    report = [f"# Discovery report, {TODAY.isoformat()}", "", f"Mode: {'apply' if args.apply else 'dry run'}{', prune' if args.prune else ''}.", ""]
    total_added = 0

    # Prune: only entries that this script added itself
    if args.prune:
        removed = []
        autos = [(g, f) for g in feeds["groups"] for f in g["feeds"] if f.get("auto")]
        with ThreadPoolExecutor(12) as pool:
            checks = list(pool.map(lambda gf: check_feed(gf[1]["url"]), autos))
        for (g, f), facts in zip(autos, checks):
            silent = facts.get("latest") and (TODAY - date.fromisoformat(facts["latest"])).days > SETTINGS["prune_after_days_silent"]
            broken = "error" in facts and facts["error"] != "inactive"
            if broken or silent:
                g["feeds"].remove(f)
                removed.append(f"- {f['name']} ({g['title']}): {facts.get('error', 'silent')}")
        report += ["## Removed", ""] + (removed or ["Nothing to remove."]) + [""]

    theme_ids = [args.theme] if args.theme else list(SETTINGS["themes"])
    for tid in theme_ids:
        theme = SETTINGS["themes"][tid]
        group = groups.get(tid)
        if group is None:  # new theme: create its group, keeping the settings' order
            group = {"id": tid, "title": theme["title"], "hint": theme["hint"], "feeds": []}
            groups[tid] = group
            order = list(SETTINGS["themes"])
            feeds["groups"].append(group)
            feeds["groups"].sort(key=lambda g: order.index(g["id"]) if g["id"] in order else len(order))
        group["title"], group["hint"] = theme["title"], theme["hint"]  # titles follow discovery.json
        room = min(per_run, cap - len(group["feeds"]))
        print(f"{tid}: {len(group['feeds'])} podcasts, room for {max(room, 0)}")
        if room <= 0:
            continue
        raw = fyyd_candidates(theme)
        seen, pool_ = set(), []
        for p in raw:
            u = norm_url(p.get("xmlURL") or "")
            t = norm_title(p.get("title") or "")
            if not u or u in seen or u in known_urls or t in known_titles:
                continue
            seen.add(u)
            if prefilter(p, theme, {**SETTINGS["filters"], **theme.get("filters", {})}) is None:
                pool_.append(p)
        pool_.sort(key=lambda p: (-relevance(p, theme), -(p.get("episode_count") or 0)))
        pool_ = pool_[: room * 3]  # check the most promising ones only
        with ThreadPoolExecutor(10) as ex:
            facts_list = list(ex.map(lambda p: check_feed(p["xmlURL"], theme.get("filters")), pool_))
        ok = [(score(p, fa, theme), p, fa) for p, fa in zip(pool_, facts_list) if "error" not in fa]
        ok.sort(key=lambda x: -x[0])
        added = []
        for _, p, fa in ok[:room]:
            name = (fa["title"] or p["title"]).strip()
            if norm_title(name) in known_titles:
                continue
            entry = {"id": slug(name, taken_ids), "name": name[:80], "by": (fa["author"] or p.get("author") or "")[:80] or name[:80],
                     "url": p["xmlURL"], "auto": True, "added": TODAY.isoformat()}
            group["feeds"].append(entry)
            known_urls.add(norm_url(p["xmlURL"]))
            known_titles.add(norm_title(name))
            added.append(f"- {entry['name']}, by {entry['by']} (last episode {fa['latest']}{', timed transcripts' if fa['timed'] else ''})")
        total_added += len(added)
        report += [f"## {theme['title']}", "", f"{len(raw)} directory results, {len(pool_)} checked, {len(added)} added.", ""] + (added or ["Nothing new."]) + [""]
        print(f"  + {len(added)}")

    REPORT.write_text("\n".join(report) + "\n", encoding="utf-8")
    if args.apply:
        FEEDS.write_text(json.dumps(feeds, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    n = sum(len(g["feeds"]) for g in feeds["groups"])
    print(f"{total_added} new podcasts{' added' if args.apply else ' found (dry run)'}; feeds.json would hold {n}. Report: {REPORT.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Build the static data of Listening Room from the public RSS feeds listed in feeds.json.

Writes site/data/overview.json and site/data/feeds/<id>.json.
Run locally (python build.py) or in the GitHub Action that publishes the site every day.
A feed that cannot be fetched keeps its previous file when one exists; otherwise it is marked unavailable.
"""
from __future__ import annotations

import html
import json
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
from pathlib import Path

from defusedxml import ElementTree as ET

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "site" / "data"
FEEDS_OUT = OUT / "feeds"
CONFIG = json.loads((ROOT / "feeds.json").read_text(encoding="utf-8"))
MAX_BYTES = 20_000_000
MAX_EPISODES = 50
UA = "ListeningRoom/1.0 (+personal English listening practice)"
NS = {
    "itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "podcast": "https://podcastindex.org/namespace/1.0",
}


def _text(el, path: str) -> str:
    node = el.find(path, NS)
    return (node.text or "").strip() if node is not None and node.text else ""


def plain(raw: str, limit: int = 1500) -> str:
    """Readable plain text from an HTML description."""
    raw = re.sub(r"<(br|/p|/li|/h\d)\s*/?>", "\n", raw, flags=re.I)
    raw = re.sub(r"<[^>]+>", "", raw)
    raw = html.unescape(raw)
    raw = re.sub(r"[ \t ]+", " ", raw)
    raw = re.sub(r"\n\s*\n+", "\n\n", raw).strip()
    return raw[:limit] + ("…" if len(raw) > limit else "")


def seconds(value: str) -> int | None:
    value = (value or "").strip()
    if value.isdigit():
        return int(value)
    parts = value.split(":")
    if not parts or not all(p.strip().isdigit() for p in parts):
        return None
    total = 0
    for p in parts:
        total = total * 60 + int(p)
    return total or None


def iso_date(value: str) -> str | None:
    try:
        return parsedate_to_datetime(value).date().isoformat()
    except (TypeError, ValueError, IndexError):
        return None


def parse(xml_bytes: bytes, meta: dict) -> dict:
    root = ET.fromstring(xml_bytes)
    channel = root.find("channel")
    if channel is None:
        raise ValueError("not an RSS feed")
    img = channel.find("itunes:image", NS)
    image = img.get("href", "") if img is not None else ""
    image = image or _text(channel, "image/url")
    episodes = []
    for item in channel.findall("item"):
        if len(episodes) >= MAX_EPISODES:
            break
        enc = item.find("enclosure")
        if enc is None or not enc.get("url", "").startswith("http"):
            continue
        desc = _text(item, "content:encoded") or _text(item, "description") or _text(item, "itunes:summary")
        transcript = ""
        for tr in item.findall("podcast:transcript", NS):
            if tr.get("url", "").startswith("http"):
                transcript = tr.get("url")
                if "html" in (tr.get("type") or ""):
                    break
        link = _text(item, "link")
        ep_img = item.find("itunes:image", NS)
        episodes.append({
            "id": _text(item, "guid") or enc.get("url"),
            "title": plain(_text(item, "title"), 220),
            "date": iso_date(_text(item, "pubDate")),
            "duration": seconds(_text(item, "itunes:duration")),
            "audio": enc.get("url"),
            "link": link if link.startswith("http") else "",
            "transcript": transcript,
            "image": (ep_img.get("href", "") if ep_img is not None else ""),
            "description": plain(desc),
        })
    if not episodes:
        raise ValueError("no playable episode")
    site = _text(channel, "link")
    return {
        "id": meta["id"], "name": meta["name"], "by": meta["by"],
        "image": image if image.startswith("http") else "",
        "site": site if site.startswith("http") else "",
        "summary": plain(_text(channel, "description") or _text(channel, "itunes:summary"), 400),
        "episodes": episodes,
        "built_at": int(time.time()),
    }


def fetch(meta: dict) -> tuple[str, dict | None, str | None]:
    path = FEEDS_OUT / f"{meta['id']}.json"
    try:
        req = urllib.request.Request(meta["url"], headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=40) as resp:
            data = resp.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError("feed too large")
        out = parse(data, meta)
        path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        return meta["id"], out, None
    except Exception as exc:  # keep yesterday's copy if there is one
        err = f"{type(exc).__name__}: {exc}"[:200]
        if path.exists():
            try:
                return meta["id"], json.loads(path.read_text(encoding="utf-8")), err
            except ValueError:
                pass
        return meta["id"], None, err


def main() -> int:
    FEEDS_OUT.mkdir(parents=True, exist_ok=True)
    metas = [f for g in CONFIG["groups"] for f in g["feeds"]]
    with ThreadPoolExecutor(max_workers=12) as pool:
        results = {fid: (data, err) for fid, data, err in pool.map(fetch, metas)}
    groups, failed = [], []
    for g in CONFIG["groups"]:
        feeds = []
        for f in g["feeds"]:
            data, err = results[f["id"]]
            if err:
                failed.append((f["id"], err))
            item = {"id": f["id"], "name": f["name"], "by": f["by"], "ok": data is not None}
            if data:
                dates = [e["date"] for e in data["episodes"] if e.get("date")]
                item.update(image=data["image"], latest=max(dates) if dates else None, count=len(data["episodes"]))
            feeds.append(item)
        groups.append({"id": g["id"], "title": g["title"], "hint": g["hint"], "feeds": feeds})
    overview = {"groups": groups, "built_at": int(time.time())}
    (OUT / "overview.json").write_text(json.dumps(overview, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    ok = sum(1 for d, _ in results.values() if d)
    print(f"{ok}/{len(metas)} podcasts available")
    for fid, err in failed:
        print(f"  ! {fid}: {err}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

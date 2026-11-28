"""Serveur local de « Listening Room » : sert la page et lit les flux RSS publics des podcasts.

Seuls les flux listés dans feeds.json peuvent être lus (pas de proxy ouvert).
Les fichiers audio sont lus directement depuis les serveurs des podcasts par le navigateur.

Lancement : python server.py  (puis http://127.0.0.1:8030)
"""
from __future__ import annotations

import html
import json
import re
import threading
import time
import urllib.request
from email.utils import parsedate_to_datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from defusedxml import ElementTree as ET

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
CACHE = ROOT / "data" / "cache"
CACHE.mkdir(parents=True, exist_ok=True)
FEEDS = json.loads((ROOT / "feeds.json").read_text(encoding="utf-8"))
BY_ID = {f["id"]: f for g in FEEDS["groups"] for f in g["feeds"]}
TTL = 3 * 3600  # un flux est relu au plus toutes les 3 heures
MAX_BYTES = 15_000_000
MAX_EPISODES = 60
PORT = 8030

NS = {
    "itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "podcast": "https://podcastindex.org/namespace/1.0",
}


def _text(el, path: str) -> str:
    node = el.find(path, NS)
    return (node.text or "").strip() if node is not None and node.text else ""


def _plain(raw: str, limit: int = 1200) -> str:
    """Texte brut lisible à partir d'une description HTML."""
    raw = re.sub(r"<(br|/p|/li)\s*/?>", "\n", raw, flags=re.I)
    raw = re.sub(r"<[^>]+>", "", raw)
    raw = html.unescape(raw)
    raw = re.sub(r"[ \t]+", " ", raw)
    raw = re.sub(r"\n\s*\n+", "\n\n", raw).strip()
    return raw[:limit] + ("…" if len(raw) > limit else "")


def _seconds(value: str) -> int | None:
    if not value:
        return None
    if value.isdigit():
        return int(value)
    parts = [p for p in value.split(":") if p.strip().isdigit()]
    if not parts:
        return None
    total = 0
    for p in parts:
        total = total * 60 + int(p)
    return total


def _date(value: str) -> str | None:
    try:
        return parsedate_to_datetime(value).date().isoformat()
    except (TypeError, ValueError, IndexError):
        return None


def parse_feed(xml_bytes: bytes, meta: dict) -> dict:
    root = ET.fromstring(xml_bytes)
    channel = root.find("channel")
    if channel is None:
        raise ValueError("flux RSS sans <channel>")
    image = ""
    img = channel.find("itunes:image", NS)
    if img is not None:
        image = img.get("href", "")
    if not image:
        image = _text(channel, "image/url")
    episodes = []
    for item in channel.findall("item")[:MAX_EPISODES]:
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
        episodes.append({
            "id": _text(item, "guid") or enc.get("url"),
            "title": _plain(_text(item, "title"), 200),
            "date": _date(_text(item, "pubDate")),
            "duration": _seconds(_text(item, "itunes:duration")),
            "audio": enc.get("url"),
            "link": link if link.startswith("http") else "",
            "transcript": transcript,
            "description": _plain(desc),
        })
    return {
        "id": meta["id"],
        "name": meta["name"],
        "by": meta["by"],
        "title": _plain(_text(channel, "title"), 200) or meta["name"],
        "image": image if image.startswith("http") else "",
        "site": _text(channel, "link"),
        "episodes": episodes,
        "fetched_at": int(time.time()),
    }


def get_feed(feed_id: str, force: bool = False) -> dict:
    meta = BY_ID[feed_id]
    cache = CACHE / f"{feed_id}.json"
    if cache.exists() and not force and time.time() - cache.stat().st_mtime < TTL:
        return json.loads(cache.read_text(encoding="utf-8"))
    req = urllib.request.Request(meta["url"], headers={"User-Agent": "ListeningRoom/1.0 (personal podcast reader)"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = resp.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError("flux trop volumineux")
        out = parse_feed(data, meta)
        cache.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
        return out
    except Exception:
        if cache.exists():  # source indisponible : on sert la dernière version connue
            out = json.loads(cache.read_text(encoding="utf-8"))
            out["stale"] = True
            return out
        raise


def overview() -> dict:
    """Résumé de chaque podcast (pochette, dernier épisode) à partir du cache, sans requête réseau."""
    groups = []
    for g in FEEDS["groups"]:
        feeds = []
        for f in g["feeds"]:
            item = {k: f[k] for k in ("id", "name", "by")}
            cache = CACHE / f"{f['id']}.json"
            if cache.exists():
                try:
                    data = json.loads(cache.read_text(encoding="utf-8"))
                    dates = [e["date"] for e in data["episodes"] if e.get("date")]
                    item.update(image=data.get("image", ""), latest=max(dates) if dates else None, count=len(data["episodes"]))
                except (ValueError, KeyError):
                    pass
            feeds.append(item)
        groups.append({"id": g["id"], "title": g["title"], "hint": g["hint"], "feeds": feeds})
    return {"groups": groups, "warming": WARMING.is_set()}


WARMING = threading.Event()


def warm_all() -> None:
    """Charge en arrière-plan les flux absents du cache ou trop anciens."""
    WARMING.set()
    try:
        for feed_id in BY_ID:
            try:
                get_feed(feed_id)
            except Exception:
                pass
    finally:
        WARMING.clear()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    def log_message(self, fmt, *args):  # journal discret
        if "/api/" in (args[0] if args else ""):
            super().log_message(fmt, *args)

    def _json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path in ("/api/feeds", "/api/overview"):
            return self._json(200, overview())
        if url.path == "/api/feed":
            q = parse_qs(url.query)
            feed_id = (q.get("id") or [""])[0]
            if feed_id not in BY_ID:
                return self._json(404, {"error": "podcast inconnu"})
            try:
                return self._json(200, get_feed(feed_id, force=(q.get("refresh") or ["0"])[0] == "1"))
            except Exception as exc:  # source indisponible et pas de cache
                return self._json(502, {"error": f"Le flux de ce podcast est indisponible pour le moment ({type(exc).__name__})."})
        return super().do_GET()


if __name__ == "__main__":
    threading.Thread(target=warm_all, daemon=True).start()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Listening Room : http://127.0.0.1:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass

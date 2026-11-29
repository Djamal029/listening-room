"""Build the static data of Listening Room from the public RSS feeds listed in feeds.json.

Writes site/data/overview.json and site/data/feeds/<id>.json.
Run locally (python build.py) or in the GitHub Action that publishes the site every day.
A feed that cannot be fetched keeps its previous file when one exists; otherwise it is marked unavailable.
"""
from __future__ import annotations

import hashlib
import html
import json
import re
import sys
import threading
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
        transcript, timed = "", {}
        for tr in item.findall("podcast:transcript", NS):
            url, kind = tr.get("url", ""), (tr.get("type") or "").lower()
            if not url.startswith("http"):
                continue
            if "json" in kind:
                timed["json"] = url
            elif "vtt" in kind:
                timed["vtt"] = url
            elif "srt" in kind or "subrip" in kind:
                timed["srt"] = url
            if not transcript or "html" in kind:
                transcript = url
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
            "_timed": timed,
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


# ---------- time-coded transcripts ----------
TR_OUT = OUT / "tr"
TR_PER_FEED = MAX_EPISODES  # every recent episode that has a time-coded transcript
TR_MAX_BYTES = 3_000_000
TR_BUDGET_BYTES = 700_000_000  # all transcripts together: keeps the site under GitHub Pages' 1 GB limit
_tr_lock = threading.Lock()
_tr_used = [0]
_TS = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})")


def _secs(stamp: str) -> float:
    m = _TS.search(stamp)
    if not m:
        raise ValueError(stamp)
    h, mi, s, ms = m.groups()
    return int(h or 0) * 3600 + int(mi) * 60 + int(s) + int(ms.ljust(3, "0")) / 1000


def _cues_text(raw: str) -> list[tuple[float, float, str, str]]:
    """Cues from WebVTT or SRT: (start, end, speaker, text)."""
    cues = []
    for block in re.split(r"\r?\n\s*\r?\n", raw.replace("﻿", "")):
        lines = [ln.strip() for ln in block.strip().splitlines() if ln.strip()]
        idx = next((i for i, ln in enumerate(lines) if "-->" in ln), None)
        if idx is None:
            continue
        a, b = lines[idx].split("-->")[:2]
        text = " ".join(lines[idx + 1:])
        speaker = ""
        sp = re.match(r"<v(?:\.[^ >]*)?\s+([^>]+)>", text)
        if sp:
            speaker = sp.group(1).strip()
        text = html.unescape(re.sub(r"<[^>]+>", "", text)).strip()
        if not speaker:
            sp = re.match(r"^([A-Z][\w .'-]{1,40}):\s+(.*)$", text)
            if sp:
                speaker, text = sp.group(1), sp.group(2)
        if text:
            cues.append((_secs(a), _secs(b.strip().split(" ")[0]), speaker, text))
    return cues


def _lines_from_cues(cues) -> list[dict]:
    """One line per cue; each word gets a start time spread over the cue by its length."""
    lines = []
    for s, e, sp, text in cues:
        words = text.split()
        if not words or e < s:
            continue
        total = sum(len(w) + 1 for w in words)
        t, out = s, []
        for w in words:
            out.append([round(t, 2), w])
            t += (e - s) * (len(w) + 1) / total
        lines.append({"s": round(s, 2), "e": round(e, 2), "sp": sp, "w": out})
    return lines


def _lines_from_json(raw: str) -> list[dict]:
    """Podcasting 2.0 JSON transcript. Segments may be words or phrases."""
    segs = json.loads(raw).get("segments", [])
    segs = [x for x in segs if str(x.get("body", "")).strip() and x.get("startTime") is not None]
    if not segs:
        return []
    wordy = sum(len(str(x["body"]).split()) for x in segs) / len(segs) < 1.6
    if not wordy:
        return _lines_from_cues([(float(x["startTime"]), float(x.get("endTime", x["startTime"])), str(x.get("speaker") or ""), str(x["body"]).strip()) for x in segs])
    lines, cur = [], None
    for x in segs:  # word-level timings: group words into readable lines
        sp = str(x.get("speaker") or "")
        word, s = str(x["body"]).strip(), float(x["startTime"])
        e = float(x.get("endTime", s))
        if cur is None or sp != cur["sp"] or len(cur["w"]) >= 16 or (cur["w"] and re.search(r"[.?!]$", cur["w"][-1][1]) and len(cur["w"]) >= 6):
            cur = {"s": round(s, 2), "e": round(e, 2), "sp": sp, "w": []}
            lines.append(cur)
        cur["w"].append([round(s, 2), word])
        cur["e"] = round(e, 2)
    return lines


TR_MAX_LINE_AVG = 20.0   # seconds: coarser timings make word highlighting meaningless
TR_COVER_MIN, TR_COVER_MAX = 0.6, 1.15   # transcript end / audio duration


def transcript_ok(lines: list[dict], duration: int | None) -> bool:
    """Rejects transcripts whose timing is too coarse, or whose length does not fit the audio."""
    if len(lines) < 5:
        return False
    avg = sum(ln["e"] - ln["s"] for ln in lines) / len(lines)
    if avg > TR_MAX_LINE_AVG:
        return False
    if duration:
        cover = lines[-1]["e"] / duration
        if not TR_COVER_MIN <= cover <= TR_COVER_MAX:
            return False
    return True


def fetch_transcript(feed_id: str, key: str, timed: dict, duration: int | None = None) -> str | None:
    """Download and convert one transcript. Returns its path relative to site/data, or None."""
    rel = f"tr/{feed_id}/{key}.json"
    path = OUT / rel
    if path.exists():
        try:
            if not transcript_ok(json.loads(path.read_text(encoding="utf-8"))["lines"], duration):
                return None
        except (ValueError, KeyError):
            return None
        with _tr_lock:
            _tr_used[0] += path.stat().st_size
        return rel
    for kind in ("json", "vtt", "srt"):
        url = timed.get(kind)
        if not url:
            continue
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read(TR_MAX_BYTES).decode("utf-8", "replace")
            lines = _lines_from_json(raw) if kind == "json" else _lines_from_cues(_cues_text(raw))
            if transcript_ok(lines, duration):
                blob = json.dumps({"lines": lines}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                with _tr_lock:
                    if _tr_used[0] + len(blob) > TR_BUDGET_BYTES:
                        return None
                    _tr_used[0] += len(blob)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(blob)
                return rel
        except Exception:
            continue
    return None


def attach_transcripts(out: dict) -> None:
    done = 0
    for ep in out["episodes"]:
        timed = ep.pop("_timed", {})
        if timed and done < TR_PER_FEED:
            key = hashlib.sha1(ep["id"].encode("utf-8")).hexdigest()[:16]
            rel = fetch_transcript(out["id"], key, timed, ep.get("duration"))
            if rel:
                ep["tr"] = rel
                done += 1


def fetch(meta: dict) -> tuple[str, dict | None, str | None]:
    path = FEEDS_OUT / f"{meta['id']}.json"
    try:
        req = urllib.request.Request(meta["url"], headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=40) as resp:
            data = resp.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError("feed too large")
        out = parse(data, meta)
        attach_transcripts(out)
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
                item.update(image=data["image"], latest=max(dates) if dates else None, count=len(data["episodes"]),
                            tr=sum(1 for e in data["episodes"] if e.get("tr")))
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

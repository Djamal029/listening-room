# Listening Room

Free podcasts in English, grouped by subject, with a player built for listening practice: speed control, 5-second jumps, an A-B loop, a "repeat sentence" key and live word-by-word transcripts.

Site: https://djamal029.github.io/listening-room/

## How it works

| File | Role |
|---|---|
| `feeds.json` | The podcasts, grouped by theme (public RSS feeds only). |
| `discovery.json` | Settings of the automatic search: themes, keywords, quality filters, caps, blocklist. |
| `discover.py` | Finds new podcasts and adds them to `feeds.json`. |
| `build.py` | Reads every feed, downloads time-coded transcripts and writes `site/data/`. |
| `site/` | The static website (HTML, CSS, JavaScript, no framework). |
| `serve.py` | Local preview on http://127.0.0.1:8030. |

Audio is streamed from each publisher. Personal progress (listening positions) stays in each visitor's browser.

## What runs by itself

| Workflow | When | What it does |
|---|---|---|
| **Build and publish** (`pages.yml`) | every day at 05:15 UTC, on every push, after each discovery | refreshes episode lists and transcripts, publishes the site |
| **Discover podcasts** (`discover.yml`) | the 1st of every month, 06:00 UTC | adds new podcasts to every theme, removes auto-added podcasts that broke or went silent for two years, commits `feeds.json` and `discovery-report.md` |

Nothing else is needed. To run a step now: GitHub > **Actions** > choose the workflow > **Run workflow** (Discover podcasts also accepts a single theme id).

## Find more podcasts yourself

```bash
pip install defusedxml
python discover.py                      # dry run: see discovery-report.md, nothing changes
python discover.py --apply              # add the best new podcasts to feeds.json
python discover.py --apply --theme stats
python discover.py --apply --prune      # also remove broken or silent auto-added podcasts
python build.py                         # rebuild the data, then: python serve.py
```

A podcast is accepted only if it is in English, has an episode from the last 12 months, at least 15 episodes, cover art and playable audio, and is not marked explicit. The directory used is fyyd (free, no API key).

### Common changes in `discovery.json`

- **More podcasts per theme**: raise `per_theme_max` (and `add_per_theme_per_run`).
- **A new theme**: add an entry under `themes` with a `title`, a `hint`, some `terms` (search keywords), optional `fyyd_categories` (ids from https://api.fyyd.de/0.2/categories) and an optional `must_match` regular expression that the title or description must contain. The next run creates the theme on the site.
- **Remove a podcast for good**: delete it from `feeds.json` and add its feed address to `blocklist.urls`.
- **Exclude a kind of podcast**: add a pattern to `blocklist.title_patterns` (checked on titles and descriptions).

Podcasts added by hand in `feeds.json` are never removed automatically; only entries marked `"auto": true` can be pruned.

## Add a single podcast by hand

Add an entry to the right group in `feeds.json`, then push (or run `python build.py` locally):

```json
{"id": "short-unique-id", "name": "Podcast name", "by": "Host or publisher", "url": "https://example.com/feed.rss"}
```

## Limits

- The site is static: GitHub Pages serves at most 1 GB, so transcripts are capped at about 700 MB in total (`TR_BUDGET_BYTES` in `build.py`).
- Transcripts come from the publishers and may contain errors; where only sentence timings exist, word timings are estimated.
- The visitor counter (abacus.jasoncameron.dev) counts each browser once; it cannot identify devices.

## Licence

All rights reserved (see [LICENSE](LICENSE)). The published site may be used freely for personal English practice; the code may not be copied, modified or redistributed without permission. Podcast audio, artwork and transcripts belong to their publishers.

# Listening Room

Free podcasts in English, sorted by theme, with a player built for listening practice: speed control, 5-second jumps, an A-B loop to repeat a sentence, live word-by-word transcripts, and a daily minutes counter.

About 160 podcasts in 16 themes: learner English, statistics and causal inference, data science and programming, machine learning and AI, pharma and medicine, finance, economics, business, consulting and strategy, communication and public speaking, work and careers, science, psychology and health, history and culture, news, and sport.

## How it works

- `feeds.json` lists the podcasts (public RSS feeds only).
- `build.py` reads every feed and writes `site/data/overview.json` and one `site/data/feeds/<id>.json` per podcast.
- `site/` is a static site (HTML, CSS, JavaScript, no framework). Audio is streamed from each publisher.
- Personal progress (positions, minutes) is stored in the browser that uses the site.

## Publish on GitHub Pages

1. Create an empty repository on GitHub and push this folder to its `main` branch.
2. In the repository, open **Settings > Pages** and set **Source** to **GitHub Actions**.
3. The workflow `.github/workflows/pages.yml` builds and publishes the site on every push and every day at 05:15 UTC, so the episode lists stay fresh. You can also run it by hand from the **Actions** tab.

The site is then available at `https://<your-user>.github.io/<repository>/`.

## Run it on your computer

```
pip install defusedxml
python serve.py
```

Then open http://127.0.0.1:8030 (on Windows, double-click `Ouvrir Listening Room.bat`).

## Add a podcast

Add an entry to the right group in `feeds.json`:

```json
{"id": "short-unique-id", "name": "Podcast name", "by": "Host or publisher", "url": "https://example.com/feed.rss"}
```

Then run `python build.py`. Feeds that fail are listed at the end of the build and simply hidden from the site.

## Licence

All rights reserved (see [LICENSE](LICENSE)). The published site may be used freely for personal English practice; the code may not be copied, modified or redistributed without permission. Podcast audio, artwork and transcripts belong to their publishers.

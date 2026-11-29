/* Listening Room: free podcasts in English, with a player built for listening practice.
   Static site: the episode lists come from data/*.json, rebuilt every day by build.py.
   Personal progress (positions) stays in this browser. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const ARCHIVE_DAYS = 365;
  const main = $("#main");

  // ---------- local storage, guarded ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem("lr:" + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem("lr:" + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };
  const state = {
    pos: store.get("pos", {}), done: store.get("done", {}), trAuto: store.get("trAuto", true), autoNext: store.get("autoNext", true), trOffset: store.get("trOffset", {}), 
    speed: store.get("speed", 1), last: store.get("last", null),
  };
  const save = (k) => store.set(k, state[k]);

  // ---------- formatting ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clock = (t) => {
    if (!isFinite(t) || t < 0) t = 0;
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  };
  const length = (t) => !t ? "" : t >= 3600 ? `${Math.floor(t / 3600)} h ${String(Math.round((t % 3600) / 60)).padStart(2, "0")}` : `${Math.max(1, Math.round(t / 60))} min`;
  const longDate = (iso) => iso ? new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
  const age = (iso) => iso ? Math.floor((Date.now() - new Date(iso + "T12:00:00")) / 864e5) : null;
  const status = (iso) => {
    const d = age(iso);
    if (d === null) return "";
    if (d > ARCHIVE_DAYS) return `<span class="tag archive">archive · ${new Date(iso).getFullYear()}</span>`;
    if (d <= 7) return `<span class="tag new">new · ${d <= 0 ? "today" : d + "d"}</span>`;
    return `<span class="tag">${d < 60 ? d + " days ago" : longDate(iso)}</span>`;
  };
  const img = (url, alt = "") => url ? `<img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" decoding="async">` : `<div class="cover-blank"></div>`;
  const icon = { play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>' };

  // ---------- data ----------
  let overview = null;
  const feedCache = {};
  const byId = {};
  async function getOverview() {
    if (overview) return overview;
    const r = await fetch("data/overview.json", { cache: "no-cache" });
    if (!r.ok) throw new Error("The podcast list is not built yet. Run python build.py.");
    overview = await r.json();
    overview.groups.forEach((g) => g.feeds.forEach((f) => (byId[f.id] = { ...f, group: g })));
    const built = new Date(overview.built_at * 1000);
    $("#foot").innerHTML = `Episode lists updated <span class="num">${built.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${built.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>. Audio is streamed directly from each publisher; every podcast listed is free to the public.`;
    return overview;
  }
  async function getFeed(id) {
    if (!feedCache[id]) {
      const r = await fetch(`data/feeds/${encodeURIComponent(id)}.json`, { cache: "no-cache" });
      if (!r.ok) throw new Error("This podcast is unavailable today.");
      feedCache[id] = await r.json();
    }
    return feedCache[id];
  }

  // ---------- visitor counter ----------
  // A website cannot read a visitor's MAC address. Each browser is counted once, on its first visit,
  // with the free public counter abacus.jasoncameron.dev (no cookie, no personal data stored by this site).
  const COUNTER = "https://abacus.jasoncameron.dev";
  const COUNTER_KEY = "listening-room-djamal029/visitors";
  async function renderVisitors() {
    const el = $("#visitors");
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) || location.protocol === "file:";
    const isNew = !store.get("counted", false) && !navigator.webdriver && !local;
    try {
      const r = await fetch(`${COUNTER}/${isNew ? "hit" : "get"}/${COUNTER_KEY}`);
      if (!r.ok) throw new Error();
      const { value } = await r.json();
      if (isNew) store.set("counted", true);
      el.textContent = Number(value).toLocaleString("en-GB");
      $("#visitors-label").textContent = Number(value) === 1 ? "visitor" : "visitors";
      el.closest(".visitors").hidden = false;
    } catch { /* counter unavailable: show nothing */ }
  }

  // ---------- routing ----------
  let currentFeed = null;
  let theme = "all", query = "";
  let onlyTr = store.get("onlyTr", false), epOnlyTr = false;
  async function route() {
    const h = location.hash.replace(/^#\/?/, "");
    const [page, arg] = h.split("/");
    $$(".tabs a").forEach((a) => a.toggleAttribute("aria-current", false));
    const tab = page === "method" ? "method" : "library";
    $(`.tabs a[data-tab="${tab}"]`).setAttribute("aria-current", "page");
    try {
      if (page === "p" && arg) await renderPodcast(decodeURIComponent(arg));
      else if (page === "method") renderMethod();
      else await renderLibrary();
    } catch (e) {
      main.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    }
  }
  window.addEventListener("hashchange", () => { route(); window.scrollTo(0, 0); });

  // ---------- library ----------
  async function renderLibrary() {
    currentFeed = null;
    const ov = await getOverview();
    const all = ov.groups.flatMap((g) => g.feeds);
    const live = all.filter((f) => f.ok);
    const fresh = live.filter((f) => age(f.latest) !== null && age(f.latest) <= 7).length;
    const last = state.last;
    const lastPos = last ? state.pos[last.ep.id] || 0 : 0;
    main.innerHTML = `
      <section class="intro">
        <div>
          <h1>Train your ear on <em>real</em> English.</h1>
          <p class="lede">Learn English easily with subjects that speak to you: statistics, machine learning, medicine, finance, consulting, communication, sport and more, at native speed. Slow them down, follow the live transcript word by word and repeat a sentence until you catch every word.</p>
        </div>
        <div class="figures">
          <div class="figure"><b>${live.length}</b><span>podcasts</span></div>
          <div class="figure"><b>${ov.groups.filter((g) => g.feeds.some((f) => f.ok)).length}</b><span>themes</span></div>
          <div class="figure"><b>${all.reduce((s, f) => s + (f.tr || 0), 0)}</b><span>live transcripts</span></div>
          <div class="figure"><b>${fresh}</b><span>new this week</span></div>
        </div>
      </section>
      ${last ? `
      <button class="card resume" type="button" id="resume">
        ${img(last.cover)}
        <span><span class="resume-kicker">Continue · ${esc(last.show)}</span><span class="resume-title" style="display:block">${esc(last.ep.title)}</span>
        <span class="resume-meta" style="display:block">${lastPos ? "at " + clock(lastPos) : "from the start"}${last.ep.duration ? " of " + clock(last.ep.duration) : ""}</span></span>
        <span class="round">${icon.play}</span>
      </button>` : ""}
      <section class="finder">
        <input class="field" id="q" type="search" placeholder="Search a podcast, a host or a topic" value="${esc(query)}" autocomplete="off" aria-label="Search podcasts">
        <div class="pill-row">
          <button class="pill toggle" type="button" id="only-tr" aria-pressed="${onlyTr}"><span class="box" aria-hidden="true"></span>Only podcasts with a live transcript<span class="num">${live.filter((f) => f.tr).length}</span></button>
        </div>
        <div class="pill-row" role="group" aria-label="Themes">
          <button class="pill" type="button" data-theme="all" aria-pressed="${theme === "all"}">All<span class="num">${live.length}</span></button>
          ${ov.groups.filter((g) => g.feeds.some((f) => f.ok)).map((g) => `<button class="pill" type="button" data-theme="${g.id}" aria-pressed="${theme === g.id}">${esc(g.title)}<span class="num">${g.feeds.filter((f) => f.ok).length}</span></button>`).join("")}
        </div>
      </section>
      <div id="shelves"></div>`;
    $("#resume")?.addEventListener("click", () => play(last.ep, { name: last.show, id: last.feed, image: last.cover }));
    $("#q").addEventListener("input", (e) => { query = e.target.value; renderShelves(); });
    $("#only-tr").addEventListener("click", (e) => {
      onlyTr = !onlyTr; store.set("onlyTr", onlyTr);
      e.currentTarget.setAttribute("aria-pressed", String(onlyTr));
      renderShelves();
    });
    $$(".pill[data-theme]").forEach((b) => b.addEventListener("click", () => {
      theme = b.dataset.theme;
      $$(".pill[data-theme]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      renderShelves();
    }));
    renderShelves();
  }

  // Long themes show their first podcasts only, until "Show all" is pressed (or a theme or a search is chosen)
  const SHELF = 12;
  const expanded = new Set();
  const collapse = (g, feeds) => theme === "all" && !query.trim() && !onlyTr && !expanded.has(g.id) && feeds.length > SHELF + 2;

  function renderShelves() {
    const q = query.trim().toLowerCase();
    const html = overview.groups
      .filter((g) => theme === "all" || g.id === theme)
      .map((g) => {
        const feeds = g.feeds.filter((f) => f.ok && (!onlyTr || f.tr) && (!q || `${f.name} ${f.by} ${g.title}`.toLowerCase().includes(q)));
        if (!feeds.length) return "";
        return `
          <section class="shelf">
            <div class="shelf-head">
              <div><h2>${esc(g.title)}</h2><p>${esc(g.hint)}</p></div>
              <span class="num">${feeds.length} podcast${feeds.length > 1 ? "s" : ""}</span>
            </div>
            <div class="grid">${(collapse(g, feeds) ? feeds.slice(0, SHELF) : feeds).map((f) => `
              <a class="show" href="#/p/${encodeURIComponent(f.id)}">
                ${img(f.image, f.name + " cover")}
                <span class="show-name">${esc(f.name)}</span>
                <span class="show-by">${esc(f.by)}</span>
                <span class="show-tags">${status(f.latest)}${f.tr ? `<span class="tag tr">transcripts</span>` : ""}</span>
              </a>`).join("")}</div>
            ${collapse(g, feeds) ? `<button class="btn more" type="button" data-more="${g.id}">Show all ${feeds.length} podcasts</button>` : ""}
          </section>`;
      }).join("");
    $("#shelves").innerHTML = html || `<div class="empty">No podcast matches “${esc(query)}”.</div>`;
    $$("[data-more]", $("#shelves")).forEach((btn) => btn.addEventListener("click", () => { expanded.add(btn.dataset.more); renderShelves(); }));
    $("#shelves").style.display = "grid";
    $("#shelves").style.gap = "44px";
  }

  // ---------- podcast page ----------
  async function renderPodcast(id) {
    await getOverview();
    main.innerHTML = `<p class="muted">Loading episodes…</p>`;
    const data = await getFeed(id);
    currentFeed = data;
    const meta = byId[id];
    const latest = data.episodes.find((e) => e.date)?.date;
    const total = data.episodes.reduce((s, e) => s + (e.duration || 0), 0);
    main.innerHTML = `
      <nav class="crumb"><a href="#/">Library</a>${meta ? ` / ${esc(meta.group.title)}` : ""}</nav>
      <header class="card pod-head">
        ${img(data.image, data.name + " cover")}
        <div>
          <h1>${esc(data.name)}</h1>
          <p class="pod-by">${esc(data.by)}</p>
          ${data.summary ? `<p class="pod-summary">${esc(data.summary)}</p>` : ""}
          <div class="pod-meta">
            <span>${data.episodes.length} recent episodes</span>
            ${total ? `<span>${Math.round(total / 3600)} h of listening</span>` : ""}
            ${status(latest)}
            ${data.site ? `<a class="btn sm" href="${esc(data.site)}" target="_blank" rel="noopener">Website</a>` : ""}
          </div>
        </div>
      </header>
      ${data.episodes.some((e) => e.tr) ? `<div class="pill-row"><button class="pill toggle" type="button" id="ep-only-tr" aria-pressed="${epOnlyTr}"><span class="box" aria-hidden="true"></span>Only episodes with a live transcript<span class="num">${data.episodes.filter((e) => e.tr).length}</span></button></div>` : ""}
      <ul class="eps">${data.episodes.map(episode).join("")}</ul>`;
    $$(".ep").forEach(bindEpisode);
    const applyEpFilter = () => $$(".ep").forEach((li) => { li.hidden = epOnlyTr && !currentFeed.episodes[+li.dataset.i].tr; });
    $("#ep-only-tr")?.addEventListener("click", (e) => {
      epOnlyTr = !epOnlyTr;
      e.currentTarget.setAttribute("aria-pressed", String(epOnlyTr));
      applyEpFilter();
    });
    applyEpFilter();
    markPlaying();
  }

  function episode(ep, i) {
    const pos = state.pos[ep.id] || 0;
    const pct = ep.duration ? Math.min(100, (pos / ep.duration) * 100) : 0;
    const transcriptHint = /bbc\.co/.test(ep.link) ? " · transcript" : "";
    return `
      <li class="card ep" data-i="${i}">
        <div class="ep-row">
          <button class="ep-play" type="button" aria-label="Play “${esc(ep.title)}”">${icon.play}</button>
          <div>
            <div class="ep-title">${esc(ep.title)}</div>
            <div class="ep-meta">
              <span>${esc(longDate(ep.date))}</span>
              ${ep.duration ? `<span>${length(ep.duration)}</span>` : ""}
              ${state.done[ep.id] ? `<span class="tag new">listened</span>` : pos > 5 ? `<span class="bar" title="${clock(pos)}"><i style="width:${pct}%"></i></span>` : ""}
              ${ep.tr ? `<span class="tag tr">live transcript</span>` : ""}
            </div>
          </div>
          <span class="ep-chev" aria-hidden="true">›</span>
        </div>
        <div class="ep-body">
          <div class="ep-links">
            ${ep.tr ? `<button class="btn sm primary follow-tr" type="button">Listen with the transcript</button>` : ""}
            ${ep.link ? `<a class="btn sm" href="${esc(ep.link)}" target="_blank" rel="noopener">Episode page${transcriptHint}</a>` : ""}
            ${ep.transcript && !ep.tr ? `<a class="btn sm" href="${esc(ep.transcript)}" target="_blank" rel="noopener">Text transcript (publisher)</a>` : ""}
            <button class="btn sm toggle-done" type="button">${state.done[ep.id] ? "Mark as not listened" : "Mark as listened"}</button>
          </div>
          <div class="ep-desc">${esc(ep.description)}</div>
        </div>
      </li>`;
  }

  function bindEpisode(li) {
    const ep = currentFeed.episodes[+li.dataset.i];
    $(".ep-row", li).addEventListener("click", (e) => { if (!e.target.closest(".ep-play")) li.classList.toggle("is-open"); });
    $(".ep-play", li).addEventListener("click", () => { play(ep, currentFeed); li.classList.add("is-open"); });
    $(".follow-tr", li)?.addEventListener("click", () => { play(ep, currentFeed); openTranscript(); });
    $(".toggle-done", li).addEventListener("click", () => {
      if (state.done[ep.id]) delete state.done[ep.id]; else state.done[ep.id] = true;
      save("done"); redrawEpisode(+li.dataset.i);
    });
  }

  function redrawEpisode(i) {
    const li = $(`.ep[data-i="${i}"]`); if (!li || !currentFeed) return;
    const open = li.classList.contains("is-open");
    const tmp = document.createElement("ul"); tmp.innerHTML = episode(currentFeed.episodes[i], i);
    const fresh = tmp.firstElementChild; li.replaceWith(fresh); bindEpisode(fresh);
    if (open) fresh.classList.add("is-open");
    markPlaying();
  }

  // ---------- method ----------
  function renderMethod() {
    currentFeed = null;
    main.innerHTML = `
      <div class="page-head"><h1>How to <em>practise</em></h1></div>
      <section class="steps">
        <article class="card"><h3>Listen once</h3><p>Play the episode without stopping. Aim for the general idea, not every word. Start with Learner English if native speed feels too fast.</p></article>
        <article class="card"><h3>Slow it down</h3><p>Set the speed to 0.9× or 0.85×. The voice stays natural, and you hear the linking between words.</p></article>
        <article class="card"><h3>Loop a sentence</h3><p>Press <kbd>A</kbd> where a hard sentence starts and <kbd>B</kbd> where it ends. It repeats until you clear it. Say it aloud with the speaker: this is shadowing.</p></article>
        <article class="card"><h3>Read along</h3><p>On podcasts marked “live transcript”, open the transcript: each word lights up as it is spoken, and a click on a word replays it.</p></article>
        <article class="card"><h3>Check the text</h3><p>BBC Learning English episode pages carry a full transcript, and some podcasts publish one in the feed. Read it after listening, not before.</p></article>
        <article class="card"><h3>Little and often</h3><p>Twenty minutes a day beats two hours on Sunday. The site remembers where you stopped in each episode.</p></article>
      </section>
      <section class="card keys">
        <span><kbd>Space</kbd> play or pause</span>
        <span><kbd>←</kbd> <kbd>→</kbd> back or forward 5 s</span>
        <span><kbd>A</kbd> <kbd>B</kbd> loop start and end</span>
        <span><kbd>L</kbd> clear the loop</span>
      </section>`;
  }

  // ---------- player ----------
  const audio = $("#audio"), player = $("#player");
  let playing = null, loopA = null, loopB = null, lastT = null, tick = 0, seeking = false;

  function play(ep, show) {
    if (playing?.ep.id !== ep.id) {
      playing = { ep, show: { id: show.id, name: show.name, image: show.image } };
      audio.src = ep.audio;
      clearLoop();
      const start = state.pos[ep.id] || 0;
      audio.addEventListener("loadedmetadata", () => { if (start > 5 && start < audio.duration - 10) audio.currentTime = start; }, { once: true });
      $("#p-title").textContent = ep.title;
      $("#p-show").textContent = show.name + (ep.date ? " · " + longDate(ep.date) : "");
      const pc = $("#p-cover"); pc.hidden = !show.image; if (show.image) pc.src = show.image;
      player.hidden = false;
      document.body.classList.add("has-player");
      state.last = { ep, show: show.name, feed: show.id, cover: show.image || "" }; save("last");
      transcript = null;
      const tb = $("#tr-btn");
      tb.hidden = false;
      tb.disabled = !ep.tr;
      tb.textContent = ep.tr ? "Transcript" : "No live transcript";
      tb.title = ep.tr ? "Show the live transcript (T)" : "This episode has no time-coded transcript";
      sizePlayer();
      if (!ep.tr) closeTranscript();
      else if (state.trAuto || !panel.hidden) openTranscript();
    }
    audio.playbackRate = state.speed;
    audio.play().catch(() => {});
    markPlaying();
  }
  function markPlaying() {
    $$(".ep").forEach((li) => li.classList.toggle("is-playing", !!(playing && currentFeed && currentFeed.episodes[+li.dataset.i]?.id === playing.ep.id)));
  }
  const toggle = () => { if (playing) audio.paused ? audio.play().catch(() => {}) : audio.pause(); };
  const skip = (s) => { if (playing) audio.currentTime = Math.max(0, Math.min((audio.duration || 0) - 0.5, audio.currentTime + s)); };

  function loopUI() {
    $("#loop-a").classList.toggle("set", loopA !== null);
    $("#loop-b").classList.toggle("set", loopB !== null);
    $("#loop-x").disabled = loopA === null && loopB === null;
    $("#loop-state").textContent = loopA !== null && loopB !== null ? `${clock(loopA)}–${clock(loopB)}` : loopA !== null ? `from ${clock(loopA)}` : "";
  }
  function clearLoop() { loopA = loopB = null; loopUI(); }
  function setA() { if (!playing) return; loopA = audio.currentTime; if (loopB !== null && loopB <= loopA) loopB = null; loopUI(); }
  function setB() { if (!playing || loopA === null) return; if (audio.currentTime > loopA + 0.5) { loopB = audio.currentTime; audio.currentTime = loopA; } loopUI(); }

  function persist() {
    if (playing && isFinite(audio.currentTime) && audio.currentTime > 5) { state.pos[playing.ep.id] = Math.floor(audio.currentTime); save("pos"); }
  }
  audio.addEventListener("play", () => { player.classList.add("is-playing"); lastT = null; });
  audio.addEventListener("pause", () => { player.classList.remove("is-playing"); persist(); });
  audio.addEventListener("loadedmetadata", () => { $("#t-dur").textContent = clock(audio.duration); });
  audio.addEventListener("ended", async () => {
    if (!playing) return;
    const finished = playing;
    state.done[finished.ep.id] = true; save("done"); delete state.pos[finished.ep.id]; save("pos");
    const i = currentFeed?.episodes.findIndex((e) => e.id === finished.ep.id);
    if (i >= 0) redrawEpisode(i);
    if (state.autoNext) await playNext(finished);
  });

  // Next episode of the same podcast, going down the list (older episodes), skipping those already listened.
  // When "Only episodes with a live transcript" is ticked, the next one with a transcript is chosen.
  async function playNext(finished) {
    let feed;
    try { feed = await getFeed(finished.show.id); } catch { return; }
    const eps = feed.episodes;
    const from = eps.findIndex((e) => e.id === finished.ep.id);
    const ok = (e) => !state.done[e.id] && (!epOnlyTr || e.tr);
    const next = eps.slice(from + 1).find(ok) || eps.slice(0, Math.max(from, 0)).find(ok);
    if (!next) return;
    play(next, { id: feed.id, name: feed.name, image: feed.image });
    if (currentFeed?.id === feed.id) {
      const li = $(`.ep[data-i="${eps.indexOf(next)}"]`);
      li?.classList.add("is-open");
      li?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }
  const autoBtn = $("#auto-next");
  autoBtn.setAttribute("aria-pressed", String(state.autoNext));
  autoBtn.addEventListener("click", () => {
    state.autoNext = !state.autoNext; save("autoNext");
    autoBtn.setAttribute("aria-pressed", String(state.autoNext));
  });
  audio.addEventListener("timeupdate", () => {
    const t = audio.currentTime;
    if (loopA !== null && loopB !== null && t >= loopB) { audio.currentTime = loopA; return; }
    $("#t-cur").textContent = clock(t);
    syncTranscript(t);
    if (!seeking && audio.duration) $("#seek").value = Math.round((t / audio.duration) * 1000);
    lastT = t;
    if (++tick % 20 === 0) persist();
  });
  const seek = $("#seek");
  seek.addEventListener("input", () => { seeking = true; $("#t-cur").textContent = clock((seek.value / 1000) * (audio.duration || 0)); });
  seek.addEventListener("change", () => { if (audio.duration) audio.currentTime = (seek.value / 1000) * audio.duration; seeking = false; lastT = null; });
  $("#play").onclick = toggle;
  $("#back5").onclick = () => skip(-5);
  $("#fwd5").onclick = () => skip(5);
  $("#loop-a").onclick = setA;
  $("#loop-b").onclick = setB;
  $("#loop-x").onclick = clearLoop;
  const speed = $("#speed");
  speed.value = String(state.speed);
  speed.onchange = () => { state.speed = +speed.value; save("speed"); audio.playbackRate = state.speed; };
  document.addEventListener("keydown", (e) => {
    if (e.target.closest("textarea, input, select") || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === " " && playing) { e.preventDefault(); toggle(); }
    else if (k === "arrowleft" && playing) { e.preventDefault(); skip(-5); }
    else if (k === "arrowright" && playing) { e.preventDefault(); skip(5); }
    else if (k === "a") setA();
    else if (k === "b") setB();
    else if (k === "l") clearLoop();
    else if (k === "r") repeatLine();
    else if (k === "t" && playing?.ep.tr) (panel.hidden ? openTranscript(true) : closeTranscript(true));
  });
  window.addEventListener("pagehide", persist);

  // ---------- live transcript ----------
  // Lines come from the publisher's time-coded transcript (VTT, SRT or JSON), converted by build.py.
  // Each word has a start time (exact when the publisher gives word timings, spread over the line otherwise).
  let transcript = null, words = [], wordEls = [], lineOf = [], nowIdx = -1, liveLine = -1, follow = true, userScrollAt = 0;
  const panel = $("#tr-panel"), body = $("#tr-body");

  function sizePlayer() {
    document.documentElement.style.setProperty("--player-h", player.offsetHeight + "px");
  }
  window.addEventListener("resize", sizePlayer);

  async function loadTranscript() {
    if (!playing?.ep.tr) return;
    const epId = playing.ep.id;
    body.innerHTML = `<div class="tr-text"><p class="muted">Loading the transcript…</p></div>`;
    try {
      const r = await fetch(`data/${playing.ep.tr}`);
      if (!r.ok) throw new Error();
      const data = await r.json();
      if (playing?.ep.id !== epId) return;
      transcript = data;
      renderTranscript();
    } catch {
      body.innerHTML = `<div class="tr-text"><p class="muted">The transcript of this episode could not be loaded.</p></div>`;
    }
  }

  function renderTranscript() {
    words = []; lineOf = [];
    let prevSp = null;
    const html = transcript.lines.map((ln, li) => {
      const sp = ln.sp && ln.sp !== prevSp ? `<span class="sp">${esc(ln.sp)}</span>` : "";
      prevSp = ln.sp || prevSp;
      const ws = ln.w.map(([t, w]) => { const i = words.push(t) - 1; lineOf.push(li); return `<span class="w" data-i="${i}">${esc(w)}</span>`; }).join(" ");
      return `<p class="tl" data-l="${li}">${sp}${ws}</p>`;
    }).join("");
    body.innerHTML = `<div class="tr-text">${html}</div>`;
    wordEls = $$(".w", body);
    nowIdx = -1; liveLine = -1;
    syncTranscript(audio.currentTime, true);
  }

  // Last word whose start time is before t (binary search)
  function wordAt(t) {
    let lo = 0, hi = words.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (words[mid] <= t + 0.05) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans;
  }

  const offset = () => (playing && state.trOffset[playing.ep.id]) || 0;
  function showOffset() {
    const o = offset();
    $("#tr-offset").textContent = o ? `${o > 0 ? "+" : ""}${o.toFixed(1)} s` : "in sync";
  }
  function setOffset(v) {
    if (!playing) return;
    v = Math.round(v * 10) / 10;
    if (Math.abs(v) < 0.05) delete state.trOffset[playing.ep.id]; else state.trOffset[playing.ep.id] = v;
    save("trOffset"); showOffset(); syncTranscript(audio.currentTime, true);
  }

  function syncTranscript(t, force = false) {
    if (!transcript || panel.hidden || !wordEls.length) return;
    const i = wordAt(t - offset());
    if (i === nowIdx && !force) return;
    const lines = $$(".tl", body);
    const li = i >= 0 ? lineOf[i] : -1;
    if (li !== liveLine || force) {
      // reset the previous line, then mark every earlier word as said
      $$(".w.said, .w.now", body).forEach((el) => el.classList.remove("said", "now"));
      lines.forEach((p) => p.classList.remove("live"));
      for (let k = 0; k <= i; k++) wordEls[k].classList.add("said");
      if (li >= 0) lines[li].classList.add("live");
      liveLine = li;
    } else {
      const from = Math.min(nowIdx, i), to = Math.max(nowIdx, i);
      for (let k = Math.max(0, from); k <= to; k++) wordEls[k].classList.toggle("said", k <= i);
    }
    if (nowIdx >= 0 && wordEls[nowIdx]) wordEls[nowIdx].classList.remove("now");
    if (i >= 0) wordEls[i].classList.add("now");
    nowIdx = i;
    if (follow && i >= 0 && Date.now() - userScrollAt > 4000) {
      const el = wordEls[i], top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - body.clientHeight * 0.3;
      if (Math.abs(body.scrollTop - top) > 24) body.scrollTo({ top });
    }
  }

  body.addEventListener("click", (e) => {
    const w = e.target.closest(".w");
    if (!w || !playing) return;
    if (syncMode) {   // "this is the word I hear now"
      setOffset(audio.currentTime - words[+w.dataset.i]);
      syncMode = false; panel.classList.remove("syncing"); $("#tr-sync").setAttribute("aria-pressed", "false");
      return;
    }
    audio.currentTime = Math.max(0, words[+w.dataset.i] + offset() - 0.05);
    lastT = null;
    if (audio.paused) audio.play().catch(() => {});
  });
  ["wheel", "touchmove"].forEach((ev) => body.addEventListener(ev, () => (userScrollAt = Date.now()), { passive: true }));

  function openTranscript(byUser = false) {
    if (!playing?.ep.tr) return;
    if (byUser) { state.trAuto = true; save("trAuto"); }
    panel.hidden = false;
    document.body.classList.add("has-tr");
    $("#tr-btn").setAttribute("aria-expanded", "true");
    sizePlayer();
    showOffset();
    if (!transcript) loadTranscript(); else syncTranscript(audio.currentTime, true);
  }
  function closeTranscript(byUser = false) {
    if (byUser) { state.trAuto = false; save("trAuto"); }
    panel.hidden = true;
    document.body.classList.remove("has-tr");
    $("#tr-btn").setAttribute("aria-expanded", "false");
  }
  $("#tr-btn").addEventListener("click", () => (panel.hidden ? openTranscript(true) : closeTranscript(true)));
  $("#tr-close").addEventListener("click", () => closeTranscript(true));
  $("#tr-repeat").addEventListener("click", repeatLine);
  let syncMode = false;
  $("#tr-sync").addEventListener("click", (e) => {
    syncMode = !syncMode;
    panel.classList.toggle("syncing", syncMode);
    e.currentTarget.setAttribute("aria-pressed", String(syncMode));
  });
  $("#tr-minus").addEventListener("click", () => setOffset(offset() - 1));
  $("#tr-plus").addEventListener("click", () => setOffset(offset() + 1));
  audio.addEventListener("seeked", () => syncTranscript(audio.currentTime, true));

  // Replays the sentence being spoken (from the first word of the current line)
  function repeatLine() {
    if (!playing) return;
    if (transcript && liveLine >= 0) {
      const first = lineOf.indexOf(liveLine);
      audio.currentTime = Math.max(0, words[first] + offset() - 0.15);
    } else {
      audio.currentTime = Math.max(0, audio.currentTime - 5);
    }
    lastT = null;
    if (audio.paused) audio.play().catch(() => {});
  }
  $("#tr-follow").addEventListener("click", (e) => {
    follow = !follow;
    e.currentTarget.setAttribute("aria-pressed", String(follow));
    if (follow) { userScrollAt = 0; syncTranscript(audio.currentTime, true); }
  });

  renderVisitors();
  loopUI();
  route();
})();

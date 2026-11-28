/* Listening Room : lecteur de podcasts pour s'entraîner à l'écoute en anglais.
   Tout l'état personnel (positions, minutes, notes) reste dans ce navigateur. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const GOAL_MIN = 20;
  const ARCHIVE_DAYS = 365;

  // Icônes de thème (trait simple, 24 x 24)
  const ICONS = {
    learner: '<path d="M4 6h10a4 4 0 0 1 4 4v8H8a4 4 0 0 1-4-4z"/><path d="M8 10h6M8 14h4"/>',
    stats: '<path d="M3 19h18"/><path d="M4 19c3 0 4-12 8-12s5 12 8 12"/>',
    ml: '<circle cx="6" cy="7" r="2"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="12" r="2"/><path d="M8 7l8 5M8 17l8-5"/>',
    pharma: '<rect x="3" y="9" width="18" height="6" rx="3" transform="rotate(-35 12 12)"/><path d="M10 8l4 8" transform="rotate(-35 12 12)"/>',
    finance: '<path d="M4 18l5-6 4 3 7-9"/><path d="M15 6h5v5"/>',
    econ: '<circle cx="12" cy="12" r="8"/><path d="M12 7v10M9.5 9.5c0-1.2 1.1-2 2.5-2s2.5.8 2.5 2-1.1 1.8-2.5 2.2-2.5 1-2.5 2.3 1.1 2 2.5 2 2.5-.8 2.5-2"/>',
    business: '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>',
    science: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3"/>',
    mind: '<path d="M12 20v-6"/><path d="M8 14a5 5 0 1 1 8 0"/><path d="M9 20h6"/>',
    history: '<path d="M4 20h16M6 20V10M10 20V10M14 20V10M18 20V10M3 10l9-6 9 6z"/>',
    news: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h10M7 13h6"/>',
    sport: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4v16M6.5 6.5c3 2.5 3 8.5 0 11M17.5 6.5c-3 2.5-3 8.5 0 11"/>',
  };
  const icon = (id) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[id] || ICONS.news}</svg>`;

  // ---------- stockage local (protégé si le navigateur le bloque) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem("lr:" + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem("lr:" + k, JSON.stringify(v)); } catch { /* ignoré */ } },
  };
  const state = {
    pos: store.get("pos", {}), done: store.get("done", {}), notes: store.get("notes", {}),
    minutes: store.get("minutes", {}), speed: store.get("speed", 1), last: store.get("last", null),
    collapsed: store.get("collapsed", {}),
  };
  const save = (k) => store.set(k, state[k]);

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (t) => {
    if (!isFinite(t) || t < 0) t = 0;
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  };
  const dur = (t) => !t ? "" : t >= 3600 ? `${Math.floor(t / 3600)} h ${Math.round((t % 3600) / 60)} min` : `${Math.max(1, Math.round(t / 60))} min`;
  const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
  const niceDate = (iso) => iso ? new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
  const daysAgo = (iso) => iso ? Math.floor((Date.now() - new Date(iso + "T12:00:00")) / 864e5) : null;
  const freshness = (iso) => {
    const d = daysAgo(iso);
    if (d === null) return "";
    if (d > ARCHIVE_DAYS) return `<span class="badge archive">Archive · last ${new Date(iso).getFullYear()}</span>`;
    if (d <= 1) return `<span class="badge new">New today</span>`;
    if (d <= 7) return `<span class="badge new">New this week</span>`;
    return `<span class="badge">${d} days ago</span>`;
  };
  const cover = (url, cls = "") => url ? `<img class="${cls}" src="${esc(url)}" alt="" loading="lazy" decoding="async">` : `<div class="${cls} cover-blank"></div>`;

  // ---------- statistiques ----------
  function renderStats() {
    const today = Math.floor((state.minutes[dayKey()] || 0) / 60);
    $("#today-min").textContent = today;
    $("#goal-bar").style.width = Math.min(100, (today / GOAL_MIN) * 100) + "%";
    let streak = 0; const d = new Date();
    if ((state.minutes[dayKey(d)] || 0) < 60) d.setDate(d.getDate() - 1);
    while ((state.minutes[dayKey(d)] || 0) >= 60) { streak++; d.setDate(d.getDate() - 1); }
    $("#streak").textContent = streak;
  }

  // ---------- bibliothèque ----------
  let groups = [], byId = {}, current = null, playing = null;

  async function loadLibrary() {
    const r = await fetch("/api/overview");
    const data = await r.json();
    groups = data.groups;
    byId = {}; groups.forEach((g) => g.feeds.forEach((f) => (byId[f.id] = { ...f, group: g.id })));
    renderSide();
    if (!current) renderHome();
    if (data.warming) setTimeout(() => loadLibrary().catch(() => {}), 6000); // pochettes au fil du préchargement
  }

  function renderSide() {
    const q = $("#filter").value.trim().toLowerCase();
    $("#side").innerHTML = groups.map((g) => {
      const feeds = g.feeds.filter((f) => !q || (f.name + " " + f.by + " " + g.title).toLowerCase().includes(q));
      if (!feeds.length) return "";
      const open = q || !state.collapsed[g.id];
      return `
        <details class="group" data-g="${g.id}" ${open ? "open" : ""}>
          <summary>${icon(g.id)}<span>${esc(g.title)}</span><span class="count">${feeds.length}</span></summary>
          ${feeds.map((f) => `<button class="feed-btn${current?.id === f.id ? " is-active" : ""}" data-feed="${esc(f.id)}" type="button">
              ${cover(f.image, "mini")}<span class="fb-text"><span class="n">${esc(f.name)}</span><span class="b">${esc(f.by)}</span></span></button>`).join("")}
        </details>`;
    }).join("") || `<p class="muted pad">No podcast matches.</p>`;
    $$(".feed-btn").forEach((b) => b.addEventListener("click", () => openFeed(b.dataset.feed)));
    $$("details.group").forEach((d) => d.addEventListener("toggle", () => {
      if ($("#filter").value) return;
      state.collapsed[d.dataset.g] = !d.open; save("collapsed");
    }));
  }
  $("#filter").addEventListener("input", renderSide);

  function renderHome() {
    current = null;
    renderSide();
    const covers = Object.values(byId).filter((f) => f.image).slice(0, 18);
    const last = state.last;
    const lastPos = last ? state.pos[last.ep.id] || 0 : 0;
    $("#main").innerHTML = `
      <section class="hero">
        <div class="hero-text">
          <p class="kicker">${Object.keys(byId).length} free podcasts · ${groups.length} themes</p>
          <h1>Train your ear with <em>real</em> English.</h1>
          <p class="lede">Statistics, machine learning, pharma, finance, history and more, at native speed. Slow down to 0.9x, loop a sentence with <kbd>A</kbd> and <kbd>B</kbd>, write down new words.</p>
          <div class="chips">${groups.map((g) => `<a class="chip" href="#sec-${g.id}">${icon(g.id)}${esc(g.title)}</a>`).join("")}</div>
        </div>
        <div class="mosaic" aria-hidden="true">${covers.map((f) => `<img src="${esc(f.image)}" alt="" loading="lazy">`).join("")}</div>
      </section>
      ${last ? `
      <section class="continue">
        <h2 class="sec-title">Continue listening</h2>
        <button class="continue-card" type="button" id="resume">
          ${cover(last.cover, "cc-cover")}
          <span class="cc-text"><span class="cc-show">${esc(last.show)}</span><span class="cc-title">${esc(last.ep.title)}</span>
          <span class="cc-meta">${lastPos ? `Resume at ${fmt(lastPos)}` : "Start"}${last.ep.duration ? ` · ${dur(last.ep.duration)}` : ""}</span></span>
          <span class="cc-play"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></span>
        </button>
      </section>` : ""}
      ${groups.map((g) => `
        <section class="shelf" id="sec-${g.id}">
          <div class="shelf-head">
            <h2 class="sec-title">${icon(g.id)}${esc(g.title)}</h2>
            <p class="muted">${esc(g.hint)}</p>
          </div>
          <div class="cards">${g.feeds.map((f) => `
            <button class="card" data-feed="${esc(f.id)}" type="button">
              ${cover(f.image, "card-cover")}
              <span class="card-name">${esc(f.name)}</span>
              <span class="card-by">${esc(f.by)}</span>
              ${freshness(f.latest)}
            </button>`).join("")}</div>
        </section>`).join("")}`;
    $$(".card").forEach((c) => c.addEventListener("click", () => openFeed(c.dataset.feed)));
    $("#resume")?.addEventListener("click", () => play(last.ep, { name: last.show, id: last.feed, image: last.cover }));
    window.scrollTo({ top: 0 });
  }

  async function openFeed(id, refresh = false) {
    current = { id };
    renderSide();
    const main = $("#main");
    main.innerHTML = `<p class="muted">Loading episodes…</p>`;
    let data;
    try {
      const r = await fetch(`/api/feed?id=${encodeURIComponent(id)}${refresh ? "&refresh=1" : ""}`);
      data = await r.json();
      if (!r.ok) throw new Error(data.error || "error");
    } catch (e) {
      main.innerHTML = `<p class="err">${esc(e.message || "This podcast could not be loaded.")}</p><button class="btn" type="button" id="retry">Try again</button>`;
      $("#retry").onclick = () => openFeed(id, true);
      return;
    }
    current = data;
    const g = groups.find((x) => x.id === byId[id]?.group);
    const latest = data.episodes.find((e) => e.date)?.date;
    main.innerHTML = `
      <button class="back" type="button" id="back-home">← All podcasts</button>
      <header class="show-head" style="--art:url('${esc(data.image)}')">
        <div class="show-bg" aria-hidden="true"></div>
        ${cover(data.image, "show-cover")}
        <div class="show-text">
          ${g ? `<p class="kicker">${icon(g.id)}${esc(g.title)}</p>` : ""}
          <h1>${esc(data.name)}</h1>
          <p class="by">${esc(data.by)}${data.site ? ` · <a href="${esc(data.site)}" target="_blank" rel="noopener">website</a>` : ""}</p>
          <p class="meta">${data.episodes.length} recent episodes ${freshness(latest)}
            <button class="btn ghost sm" id="refresh" type="button">Refresh</button></p>
          ${data.stale ? `<p class="stale">The feed is unreachable right now: showing the last saved list.</p>` : ""}
        </div>
      </header>
      <ul class="episodes">${data.episodes.map(epRow).join("")}</ul>`;
    $("#back-home").onclick = renderHome;
    $("#refresh").onclick = () => openFeed(id, true);
    $$(".ep").forEach(bindEp);
    markPlaying();
    window.scrollTo({ top: 0 });
  }

  function epRow(ep, i) {
    const pos = state.pos[ep.id] || 0;
    const pct = ep.duration ? Math.min(100, (pos / ep.duration) * 100) : 0;
    const note = state.notes[ep.id]?.text || "";
    return `
      <li class="ep" data-i="${i}">
        <div class="ep-row">
          <button class="ep-play" type="button" aria-label="Play this episode"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></button>
          <div class="ep-main">
            <div class="ep-title">${esc(ep.title)}</div>
            <div class="ep-meta">
              <span>${esc(niceDate(ep.date))}</span>
              ${ep.duration ? `<span>${dur(ep.duration)}</span>` : ""}
              ${state.done[ep.id] ? `<span class="done-tag">Listened</span>` : pos > 5 ? `<span class="ep-progress" title="${fmt(pos)}"><i style="width:${pct}%"></i></span>` : ""}
              ${note ? `<span class="note-tag">Notes</span>` : ""}
            </div>
          </div>
          <span class="ep-chev" aria-hidden="true">›</span>
        </div>
        <div class="ep-detail">
          <div class="ep-links">
            ${ep.link ? `<a href="${esc(ep.link)}" target="_blank" rel="noopener">Episode page${/bbc\.co/.test(ep.link) ? " (transcript)" : ""}</a>` : ""}
            ${ep.transcript ? `<a href="${esc(ep.transcript)}" target="_blank" rel="noopener">Transcript</a>` : ""}
            <a href="#" class="toggle-done">${state.done[ep.id] ? "Mark as not listened" : "Mark as listened"}</a>
          </div>
          <div class="ep-desc">${esc(ep.description)}</div>
          <div class="notes">
            <label for="n-${i}">My notes and new words</label>
            <textarea id="n-${i}" placeholder="e.g. to grapple with (sth) = to try hard to deal with a difficult problem">${esc(note)}</textarea>
            <div class="hint">Saved automatically in this browser.</div>
          </div>
        </div>
      </li>`;
  }

  function bindEp(li) {
    const ep = current.episodes[+li.dataset.i];
    $(".ep-row", li).addEventListener("click", (e) => { if (!e.target.closest(".ep-play")) li.classList.toggle("is-open"); });
    $(".ep-play", li).addEventListener("click", () => { play(ep, current); li.classList.add("is-open"); });
    $(".toggle-done", li).addEventListener("click", (e) => {
      e.preventDefault();
      if (state.done[ep.id]) delete state.done[ep.id]; else state.done[ep.id] = true;
      save("done"); rerenderRow(+li.dataset.i);
    });
    let t = 0;
    $("textarea", li).addEventListener("input", (e) => {
      clearTimeout(t);
      t = setTimeout(() => {
        const text = e.target.value.trim();
        if (text) state.notes[ep.id] = { text, title: ep.title, show: current.name, date: ep.date, link: ep.link };
        else delete state.notes[ep.id];
        save("notes");
      }, 400);
    });
  }

  function rerenderRow(i) {
    const ul = $(".episodes"); if (!ul || !current?.episodes) return;
    const li = ul.children[i]; if (!li) return;
    const wasOpen = li.classList.contains("is-open");
    const tmp = document.createElement("ul"); tmp.innerHTML = epRow(current.episodes[i], i);
    const fresh = tmp.firstElementChild; li.replaceWith(fresh); bindEp(fresh);
    if (wasOpen) fresh.classList.add("is-open");
    markPlaying();
  }

  // ---------- lecteur ----------
  const audio = $("#audio"), player = $("#player");
  let loopA = null, loopB = null, lastT = null, saveTick = 0;

  function play(ep, show) {
    if (playing?.ep.id !== ep.id) {
      playing = { ep, show };
      audio.src = ep.audio;
      clearLoop();
      const start = state.pos[ep.id] || 0;
      audio.addEventListener("loadedmetadata", () => { if (start > 5 && start < audio.duration - 10) audio.currentTime = start; }, { once: true });
      $("#p-title").textContent = ep.title;
      $("#p-show").textContent = show.name + (ep.date ? " · " + niceDate(ep.date) : "");
      const pc = $("#p-cover");
      if (show.image) { pc.src = show.image; pc.hidden = false; } else pc.hidden = true;
      player.hidden = false;
      document.body.classList.add("has-player");
      state.last = { ep, show: show.name, feed: show.id, cover: show.image || "" }; save("last");
    }
    audio.playbackRate = state.speed;
    audio.play().catch(() => {});
    markPlaying();
  }
  function markPlaying() {
    $$(".ep").forEach((li) => li.classList.toggle("is-playing", !!(playing && current?.episodes && current.episodes[+li.dataset.i]?.id === playing.ep.id)));
  }
  const toggle = () => { if (!playing) return; audio.paused ? audio.play().catch(() => {}) : audio.pause(); };
  const skip = (s) => { if (playing) audio.currentTime = Math.max(0, Math.min((audio.duration || 0) - 0.5, audio.currentTime + s)); };

  function setLoopUI() {
    $("#loop-a").classList.toggle("set", loopA !== null);
    $("#loop-b").classList.toggle("set", loopB !== null);
    $("#loop-x").disabled = loopA === null && loopB === null;
    $("#loop-state").textContent = loopA !== null && loopB !== null ? `Looping ${fmt(loopA)} to ${fmt(loopB)}` : loopA !== null ? `From ${fmt(loopA)}, press B` : "No loop";
  }
  function clearLoop() { loopA = loopB = null; setLoopUI(); }
  function setA() { if (!playing) return; loopA = audio.currentTime; if (loopB !== null && loopB <= loopA) loopB = null; setLoopUI(); }
  function setB() { if (!playing || loopA === null) return; if (audio.currentTime > loopA + 0.5) { loopB = audio.currentTime; audio.currentTime = loopA; } setLoopUI(); }

  audio.addEventListener("play", () => { player.classList.add("is-playing"); lastT = null; });
  audio.addEventListener("pause", () => { player.classList.remove("is-playing"); persistPos(); });
  audio.addEventListener("loadedmetadata", () => { $("#t-dur").textContent = fmt(audio.duration); });
  audio.addEventListener("ended", () => {
    if (!playing) return;
    state.done[playing.ep.id] = true; save("done"); delete state.pos[playing.ep.id]; save("pos");
    const i = current?.episodes?.findIndex((e) => e.id === playing.ep.id);
    if (i >= 0) rerenderRow(i);
  });
  audio.addEventListener("timeupdate", () => {
    const t = audio.currentTime;
    if (loopA !== null && loopB !== null && t >= loopB) { audio.currentTime = loopA; return; }
    $("#t-cur").textContent = fmt(t);
    if (!seeking && audio.duration) $("#seek").value = Math.round((t / audio.duration) * 1000);
    if (!audio.paused && lastT !== null) {
      const dt = t - lastT;
      if (dt > 0 && dt < 2) { const k = dayKey(); state.minutes[k] = (state.minutes[k] || 0) + dt / (audio.playbackRate || 1); }
    }
    lastT = t;
    if (++saveTick % 20 === 0) persistPos();
  });
  function persistPos() {
    if (playing && isFinite(audio.currentTime) && audio.currentTime > 5) { state.pos[playing.ep.id] = Math.floor(audio.currentTime); save("pos"); }
    save("minutes"); renderStats();
  }

  let seeking = false;
  const seek = $("#seek");
  seek.addEventListener("input", () => { seeking = true; $("#t-cur").textContent = fmt((seek.value / 1000) * (audio.duration || 0)); });
  seek.addEventListener("change", () => { if (audio.duration) audio.currentTime = (seek.value / 1000) * audio.duration; seeking = false; lastT = null; });

  $("#play").onclick = toggle;
  $("#back5").onclick = () => skip(-5);
  $("#fwd5").onclick = () => skip(5);
  $("#loop-a").onclick = setA;
  $("#loop-b").onclick = setB;
  $("#loop-x").onclick = clearLoop;
  const speedSel = $("#speed");
  speedSel.value = String(state.speed);
  speedSel.onchange = () => { state.speed = +speedSel.value; save("speed"); audio.playbackRate = state.speed; };

  document.addEventListener("keydown", (e) => {
    if (e.target.closest("textarea, input, select") || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === " ") { if (playing) { e.preventDefault(); toggle(); } }
    else if (k === "arrowleft") { e.preventDefault(); skip(-5); }
    else if (k === "arrowright") { e.preventDefault(); skip(5); }
    else if (k === "a") setA();
    else if (k === "b") setB();
    else if (k === "l") clearLoop();
  });
  window.addEventListener("beforeunload", persistPos);

  // ---------- vocabulaire ----------
  function renderVocab() {
    const items = Object.values(state.notes).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    $("#vocab-list").innerHTML = items.length ? items.map((n) => `
      <article class="vocab-item">
        <h3>${esc(n.title)}</h3>
        <div class="muted small">${esc(n.show)}${n.date ? " · " + esc(niceDate(n.date)) : ""}${n.link ? ` · <a href="${esc(n.link)}" target="_blank" rel="noopener">episode page</a>` : ""}</div>
        <pre>${esc(n.text)}</pre>
      </article>`).join("") : `<p class="muted">No notes yet. Open an episode and write the new words you hear: they will appear here.</p>`;
  }
  $("#export-vocab").onclick = () => {
    const txt = Object.values(state.notes).map((n) => `${n.title} (${n.show}${n.date ? ", " + n.date : ""})\n${n.text}\n`).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt || "No notes yet.\n"], { type: "text/plain" }));
    a.download = `my-english-vocabulary-${dayKey()}.txt`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  function showView(v) {
    $$(".tab").forEach((x) => x.classList.toggle("is-active", x.dataset.view === v));
    $("#view-library").hidden = v !== "library";
    $("#view-vocab").hidden = v !== "vocab";
    if (v === "vocab") renderVocab();
  }
  $$(".tab").forEach((t) => t.addEventListener("click", () => showView(t.dataset.view)));
  $("#home-btn").addEventListener("click", () => { showView("library"); renderHome(); });

  renderStats();
  setLoopUI();
  loadLibrary().catch(() => { $("#main").innerHTML = `<p class="err">The local server is not running. Start it with « Ouvrir Listening Room.bat ».</p>`; });
})();

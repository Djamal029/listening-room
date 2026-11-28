/* Listening Room : lecteur de podcasts pour s'entraîner à l'écoute en anglais.
   Tout l'état personnel (positions, minutes, notes) reste dans ce navigateur. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const GOAL_MIN = 20;

  // ---------- stockage local (protégé si le navigateur le bloque) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem("lr:" + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem("lr:" + k, JSON.stringify(v)); } catch { /* ignoré */ } },
  };
  const state = {
    pos: store.get("pos", {}),        // épisode -> secondes
    done: store.get("done", {}),      // épisode -> true
    notes: store.get("notes", {}),    // épisode -> {text, title, show, date}
    minutes: store.get("minutes", {}),// "AAAA-MM-JJ" -> secondes écoutées
    speed: store.get("speed", 1),
    lastFeed: store.get("lastFeed", null),
  };
  const save = (k) => store.set(k, state[k]);

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (t) => {
    if (!isFinite(t) || t < 0) t = 0;
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  };
  const dayKey = (d = new Date()) => d.toISOString().slice(0, 10);
  const niceDate = (iso) => iso ? new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";

  // ---------- statistiques ----------
  function renderStats() {
    const today = Math.floor((state.minutes[dayKey()] || 0) / 60);
    $("#today-min").textContent = today;
    $("#goal-bar").style.width = Math.min(100, (today / GOAL_MIN) * 100) + "%";
    let streak = 0;
    const d = new Date();
    if ((state.minutes[dayKey(d)] || 0) < 60) d.setDate(d.getDate() - 1); // aujourd'hui pas encore commencé
    while ((state.minutes[dayKey(d)] || 0) >= 60) { streak++; d.setDate(d.getDate() - 1); }
    $("#streak").textContent = streak;
  }

  // ---------- bibliothèque ----------
  let groups = [], current = null, playing = null;

  async function loadLibrary() {
    const r = await fetch("/api/feeds");
    groups = (await r.json()).groups;
    $("#side").innerHTML = groups.map((g) => `
      <section class="group">
        <h2>${esc(g.title)}</h2><p>${esc(g.hint)}</p>
        ${g.feeds.map((f) => `<button class="feed-btn" data-feed="${esc(f.id)}" type="button"><span class="n">${esc(f.name)}</span><span class="b">${esc(f.by)}</span></button>`).join("")}
      </section>`).join("");
    $$(".feed-btn").forEach((b) => b.addEventListener("click", () => openFeed(b.dataset.feed)));
    if (state.lastFeed) openFeed(state.lastFeed);
  }

  async function openFeed(id, refresh = false) {
    $$(".feed-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.feed === id));
    state.lastFeed = id; save("lastFeed");
    const main = $("#main");
    main.innerHTML = `<p class="ep-meta">Loading episodes…</p>`;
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
    const fetched = new Date(data.fetched_at * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    main.innerHTML = `
      <div class="show-head">
        ${data.image ? `<img src="${esc(data.image)}" alt="" loading="lazy">` : ""}
        <div>
          <h1>${esc(data.name)}</h1>
          <div class="by">${esc(data.by)}${data.site ? ` · <a href="${esc(data.site)}" target="_blank" rel="noopener">website</a>` : ""}</div>
          <div class="meta">${data.episodes.length} recent episodes · updated ${esc(fetched)} <button class="btn ghost" id="refresh" type="button" style="padding:2px 8px;margin-left:6px">Refresh</button></div>
          ${data.stale ? `<div class="stale">The feed is unreachable right now: showing the last saved list.</div>` : ""}
        </div>
      </div>
      <ul class="episodes">${data.episodes.map(epRow).join("")}</ul>`;
    $("#refresh").onclick = () => openFeed(id, true);
    $$(".ep").forEach(bindEp);
    markPlaying();
  }

  function epRow(ep, i) {
    const pos = state.pos[ep.id] || 0;
    const pct = ep.duration ? Math.min(100, (pos / ep.duration) * 100) : 0;
    const note = state.notes[ep.id]?.text || "";
    return `
      <li class="ep" data-i="${i}">
        <div class="ep-row">
          <div>
            <div class="ep-title">${esc(ep.title)}</div>
            <div class="ep-meta">
              <span>${esc(niceDate(ep.date))}</span>
              ${ep.duration ? `<span>${fmt(ep.duration)}</span>` : ""}
              ${state.done[ep.id] ? `<span class="done-tag">Listened</span>` : pos > 5 ? `<span class="ep-progress"><i style="width:${pct}%"></i></span>` : ""}
              ${note ? `<span>notes</span>` : ""}
            </div>
          </div>
          <button class="ep-play" type="button" aria-label="Play this episode"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></button>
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
    $(".ep-row", li).addEventListener("click", (e) => {
      if (e.target.closest(".ep-play")) return;
      li.classList.toggle("is-open");
    });
    $(".ep-play", li).addEventListener("click", () => { play(ep, current); li.classList.add("is-open"); });
    $(".toggle-done", li).addEventListener("click", (e) => {
      e.preventDefault();
      if (state.done[ep.id]) delete state.done[ep.id]; else state.done[ep.id] = true;
      save("done"); openFeedKeepOpen(li.dataset.i);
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

  function openFeedKeepOpen(i) {
    const ul = $(".episodes"); if (!ul || !current) return;
    const li = ul.children[i]; const wasOpen = li.classList.contains("is-open");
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
      playing = { ep, show: { name: show.name, id: show.id } };
      audio.src = ep.audio;
      audio.currentTime = 0;
      clearLoop();
      const start = state.pos[ep.id] || 0;
      audio.addEventListener("loadedmetadata", () => { if (start > 5 && start < audio.duration - 10) audio.currentTime = start; }, { once: true });
      $("#p-title").textContent = ep.title;
      $("#p-show").textContent = show.name + (ep.date ? " · " + niceDate(ep.date) : "");
      player.hidden = false;
    }
    audio.playbackRate = state.speed;
    audio.play().catch(() => {});
    markPlaying();
  }
  function markPlaying() {
    $$(".ep").forEach((li) => li.classList.toggle("is-playing", !!(playing && current && current.episodes[+li.dataset.i]?.id === playing.ep.id)));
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
  function setB() {
    if (!playing || loopA === null) return;
    if (audio.currentTime > loopA + 0.5) { loopB = audio.currentTime; audio.currentTime = loopA; }
    setLoopUI();
  }

  audio.addEventListener("play", () => { player.classList.add("is-playing"); lastT = null; });
  audio.addEventListener("pause", () => { player.classList.remove("is-playing"); persistPos(); });
  audio.addEventListener("loadedmetadata", () => { $("#t-dur").textContent = fmt(audio.duration); });
  audio.addEventListener("ended", () => {
    if (playing) { state.done[playing.ep.id] = true; save("done"); delete state.pos[playing.ep.id]; save("pos"); refreshRow(); }
  });
  audio.addEventListener("timeupdate", () => {
    const t = audio.currentTime;
    if (loopA !== null && loopB !== null && t >= loopB) { audio.currentTime = loopA; return; }
    $("#t-cur").textContent = fmt(t);
    if (!seeking && audio.duration) $("#seek").value = Math.round((t / audio.duration) * 1000);
    // minutes réellement écoutées (on ignore les sauts)
    if (!audio.paused && lastT !== null) {
      const dt = t - lastT;
      if (dt > 0 && dt < 2) { const k = dayKey(); state.minutes[k] = (state.minutes[k] || 0) + dt / (audio.playbackRate || 1); }
    }
    lastT = t;
    if (++saveTick % 20 === 0) { persistPos(); save("minutes"); renderStats(); }
  });
  function persistPos() {
    if (!playing || !isFinite(audio.currentTime)) return;
    if (audio.currentTime > 5) { state.pos[playing.ep.id] = Math.floor(audio.currentTime); save("pos"); }
    save("minutes"); renderStats();
  }
  function refreshRow() {
    if (!current || !playing) return;
    const i = current.episodes.findIndex((e) => e.id === playing.ep.id);
    if (i >= 0) openFeedKeepOpen(i);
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
    if (k === " ") { e.preventDefault(); toggle(); }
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
        <div class="src">${esc(n.show)}${n.date ? " · " + esc(niceDate(n.date)) : ""}${n.link ? ` · <a href="${esc(n.link)}" target="_blank" rel="noopener">episode page</a>` : ""}</div>
        <pre>${esc(n.text)}</pre>
      </article>`).join("") : `<p class="ep-meta">No notes yet. Open an episode and write the new words you hear: they will appear here.</p>`;
  }
  $("#export-vocab").onclick = () => {
    const txt = Object.values(state.notes).map((n) => `${n.title} (${n.show}${n.date ? ", " + n.date : ""})\n${n.text}\n`).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt || "No notes yet.\n"], { type: "text/plain" }));
    a.download = `my-english-vocabulary-${dayKey()}.txt`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  $$(".tab").forEach((t) => t.addEventListener("click", () => {
    $$(".tab").forEach((x) => x.classList.toggle("is-active", x === t));
    const v = t.dataset.view;
    $("#view-library").hidden = v !== "library";
    $("#view-vocab").hidden = v !== "vocab";
    if (v === "vocab") renderVocab();
  }));

  renderStats();
  setLoopUI();
  loadLibrary().catch(() => { $("#side").innerHTML = `<p class="err" style="padding:0 20px">The local server is not running. Start it with « Ouvrir Listening Room.bat ».</p>`; });
})();

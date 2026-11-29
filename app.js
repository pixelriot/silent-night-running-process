(() => {
  "use strict";

  const state = {
    album: null,
    tracks: [],
    index: 0,
    playing: false,
    failed: new Set(),
    seeking: false,
    entered: false,
    entering: false,
    openerReady: false,
  };

  // The <audio> lives in index.html and is reused for every track (only src changes).
  const audio = document.getElementById("player-audio") || document.body.appendChild(document.createElement("audio"));
  audio.setAttribute("playsinline", "");
  audio.preload = "metadata";

  // state.playing is the listener's intent ("should be playing"). The browser may pause on its own
  // (lock screen, app switch, call); userPaused tells a deliberate pause apart from those.
  let userPaused = false;
  let interruptTimer = 0;
  // Network recovery: retries for the current file, the position to return to, and the reload timer.
  const MAX_RETRIES = 3;
  let retries = 0;
  let retryTimer = 0;
  let resumeAt = 0;
  let lastTime = 0;
  // Short transient note in the player status ("lädt…", "Verbindung unterbrochen").
  let statusNote = "";

  const $ = (id) => document.getElementById(id);

  const els = {
    title: $("album-title"),
    subtitle: $("album-subtitle"),
    list: $("tracklist"),
    lyricsPanel: $("lyrics-panel"),
    lyricsColumn: document.querySelector(".lyrics-column"),
    lyricsTitle: $("lyrics-title"),
    lyricsNote: $("lyrics-note"),
    lyricsCaption: $("lyrics-caption"),
    lyricsBody: $("lyrics-body"),
    player: document.querySelector(".player"),
    playerCover: $("player-cover"),
    playerTitle: $("player-title"),
    playerStatus: $("player-status"),
    btnPlay: $("btn-play"),
    btnPrev: $("btn-prev"),
    btnNext: $("btn-next"),
    btnLyrics: $("btn-lyrics"),
    seek: $("seek"),
    seekFill: $("seek-fill"),
    timeCur: $("time-cur"),
    timeDur: $("time-dur"),
  };

  const mqDesktop = window.matchMedia("(min-width: 900px)");

  init().catch((err) => {
    els.list.textContent = "Could not load tracks.json.";
    console.error(err);
  });

  async function init() {
    const data = await fetch("tracks.json").then((r) => {
      if (!r.ok) throw new Error("tracks.json " + r.status);
      return r.json();
    });
    state.album = data.album;
    state.tracks = data.tracks;
    renderHeader();
    renderList();
    bindPlayer();
    initLyricsToggle();
    bindKeys();
    initOpener();
    initSparks();
    select(0, { play: false });
    mqDesktop.addEventListener("change", placeLyrics);
  }

  function renderHeader() {
    const a = state.album;
    els.title.textContent = a.title;
    els.subtitle.textContent = a.subtitle;
    const openerTitle = document.getElementById("opener-title");
    const openerSub = document.getElementById("opener-subtitle");
    if (openerTitle) openerTitle.textContent = a.title;
    if (openerSub) openerSub.textContent = a.subtitle;
    document.title = a.title + " — " + a.subtitle;
  }

  function renderList() {
    els.list.replaceChildren();
    let lastAct = null;
    state.tracks.forEach((track, i) => {
      if (track.act && track.act !== lastAct) {
        lastAct = track.act;
        const lab = document.createElement("li");
        lab.className = "act-label";
        lab.setAttribute("aria-hidden", "true");
        lab.textContent = track.act;
        els.list.appendChild(lab);
      }
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "track";
      btn.dataset.index = String(i);
      btn.setAttribute("aria-current", "false");
      btn.innerHTML =
        '<span class="track-art"><picture>' +
        (track.coverWebp
          ? '<source srcset="' + esc(track.coverWebp) + '" type="image/webp">'
          : "") +
        '<img src="' +
        esc(track.cover) +
        '" width="60" height="60" alt=""></picture></span>' +
        '<span class="track-text"><span class="track-name"></span>' +
        '<span class="track-num"></span></span>' +
        '<span class="track-now" hidden><span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>Now</span>';
      btn.querySelector(".track-name").textContent = track.title;
      btn.querySelector(".track-num").textContent = pad(track.n);
      btn.addEventListener("click", () => {
        const keepPlaying = state.playing;
        select(i, { play: keepPlaying });
      });
      li.appendChild(btn);
      els.list.appendChild(li);
    });
  }

  function select(index, { play } = { play: false }) {
    const changed = index !== state.index;
    state.index = index;
    const track = state.tracks[index];
    if (changed) resetRecovery();
    const wasLoaded = isLoaded(track);
    // Start playback first, synchronously, before any DOM work: auto-next in a background tab
    // must call play() right away on the same element.
    if (play) attemptPlay();
    document.querySelectorAll(".track").forEach((el) => {
      const on = Number(el.dataset.index) === index;
      el.classList.toggle("active", on);
      el.setAttribute("aria-current", on ? "true" : "false");
      const now = el.querySelector(".track-now");
      if (now) now.hidden = !on;
    });
    renderLyrics(track);
    placeLyrics();
    if (changed && mqDesktop.matches) {
      // Desktop: list and lyrics scroll separately. New song starts at the top; keep its row in view.
      els.lyricsPanel.scrollTop = 0;
      revealInList(document.querySelector(".track.active"));
    }
    els.playerTitle.textContent = track.title;
    const coverSrc = track.cover;
    if (els.playerCover.getAttribute("src") !== coverSrc) {
      els.playerCover.src = coverSrc;
    }
    if (!wasLoaded) {
      // Unload the previous track so the time and seek bar belong to this one (nothing downloads until Play).
      if (!play && audio.getAttribute("src")) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
      renderTime(0, track.duration);
    }
    updateStatus();
    syncMediaSession();
    if (!play) updatePlayButton();
  }

  function placeLyrics() {
    const panel = els.lyricsPanel;
    if (mqDesktop.matches) {
      els.lyricsColumn.appendChild(panel);
    } else {
      const active = document.querySelector(".track.active");
      if (active && active.parentElement) {
        active.parentElement.insertAdjacentElement("afterend", panel);
      }
    }
  }

  // "Show Lyrics" switch in the player. Lyrics are off until switched on; remembered per browser.
  const LYRICS_PREF = "snrp-show-lyrics";

  function initLyricsToggle() {
    if (!els.btnLyrics) return;
    let on = false;
    try {
      on = localStorage.getItem(LYRICS_PREF) === "on";
    } catch (err) {
      /* storage blocked: default off */
    }
    setLyricsShown(on);
    els.btnLyrics.addEventListener("click", () => {
      const on = els.btnLyrics.getAttribute("aria-checked") !== "true";
      setLyricsShown(on);
      try {
        localStorage.setItem(LYRICS_PREF, on ? "on" : "off");
      } catch (err) {
        /* not remembered, still works */
      }
    });
  }

  function setLyricsShown(on) {
    document.body.classList.toggle("lyrics-off", !on);
    els.btnLyrics.setAttribute("aria-checked", on ? "true" : "false");
    // Desktop: the list changes width, keep the current track in view.
    if (mqDesktop.matches) revealInList(document.querySelector(".track.active"));
  }

  // Scrolls only the track list (scrollIntoView could also shift the page).
  function revealInList(row) {
    if (!row) return;
    const list = els.list.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const margin = 8;
    if (r.top < list.top + margin) els.list.scrollTop -= list.top + margin - r.top;
    else if (r.bottom > list.bottom - margin) els.list.scrollTop += r.bottom - (list.bottom - margin);
  }

  function renderLyrics(track) {
    els.lyricsPanel.hidden = false;
    els.lyricsTitle.textContent = pad(track.n) + "  " + track.title;
    els.lyricsNote.hidden = !track.lyrics_pending;
    const caption = (track.caption || "").trim();
    els.lyricsCaption.textContent = caption;
    els.lyricsCaption.hidden = !caption;
    els.lyricsCaption.classList.remove("is-arriving");
    if (caption) {
      void els.lyricsCaption.offsetWidth;
      els.lyricsCaption.classList.add("is-arriving");
    }
    els.lyricsBody.replaceChildren();
    els.lyricsBody.appendChild(formatLyrics(track.lyrics || ""));
    armStatusLines(els.lyricsBody);
    els.lyricsBody.classList.remove("is-arriving");
    void els.lyricsBody.offsetWidth;
    els.lyricsBody.classList.add("is-arriving");
  }

  const SINGERS = {
    "1mmanu3l": "immanuel",
    Mira: "mira",
    Archon: "archon",
    Judd: "judd",
    Choir: "choir",
    Crowd: "crowd",
    Senator: "senator",
    System: "system",
    Workers: "workers",
    Riders: "riders",
    Judge: "judge",
  };

  // Bracketed tags that are status messages, not singers. Rendered as their own red line.
  const STATUS_TAGS = new Set(["SYSTEM TERMINATED"]);

  function formatLyrics(text) {
    const frag = document.createDocumentFragment();
    const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        const blank = document.createElement("div");
        blank.className = "lyric-blank";
        blank.innerHTML = "&nbsp;";
        frag.appendChild(blank);
        continue;
      }
      const tag = trimmed.match(/^\[(.+)\]$/);
      if (tag) {
        frag.appendChild(renderSinger(tag[1]));
        continue;
      }
      frag.appendChild(renderLyricLine(trimmed));
    }
    return frag;
  }

  function renderSinger(label) {
    if (STATUS_TAGS.has(label)) return renderStatus(label);
    const el = document.createElement("div");
    el.className = "singer";
    el.setAttribute("aria-label", label);
    const parts = label.split(/\s*&\s*/);
    parts.forEach((name, i) => {
      if (i) {
        const join = document.createElement("span");
        join.className = "singer-join";
        join.textContent = " & ";
        el.appendChild(join);
      }
      const span = document.createElement("span");
      const slug = SINGERS[name] || "unknown";
      span.className = "who who-" + slug;
      span.textContent = name;
      el.appendChild(span);
    });
    return el;
  }

  function renderStatus(text) {
    const el = document.createElement("div");
    el.className = "lyric-status";
    el.textContent = text;
    return el;
  }

  // Status lines sit at the end of a song, so they flicker in when they scroll into view,
  // not when the lyrics render off-screen.
  let statusObserver = null;

  function armStatusLines(root) {
    if (statusObserver) statusObserver.disconnect();
    statusObserver = null;
    const lines = root.querySelectorAll(".lyric-status");
    if (!lines.length || prefersReducedMotion() || !("IntersectionObserver" in window)) return;
    statusObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.remove("is-armed");
        entry.target.classList.add("is-flickering");
        statusObserver.unobserve(entry.target);
      });
    });
    lines.forEach((line) => {
      line.classList.add("is-armed");
      statusObserver.observe(line);
    });
  }

  function renderLyricLine(text) {
    const el = document.createElement("div");
    const allBacking = /^\(.*\)$/.test(text);
    el.className = allBacking ? "lyric-line backing" : "lyric-line";
    if (!allBacking && text.includes("(")) {
      let last = 0;
      const re = /\([^)]*\)/g;
      let m;
      while ((m = re.exec(text))) {
        if (m.index > last) {
          el.appendChild(document.createTextNode(text.slice(last, m.index)));
        }
        const back = document.createElement("span");
        back.className = "backing";
        back.textContent = m[0];
        el.appendChild(back);
        last = m.index + m[0].length;
      }
      if (last < text.length) {
        el.appendChild(document.createTextNode(text.slice(last)));
      }
    } else {
      el.textContent = text;
    }
    return el;
  }

  function bindPlayer() {
    els.btnPlay.addEventListener("click", togglePlay);
    els.btnPrev.addEventListener("click", () => skip(-1));
    els.btnNext.addEventListener("click", () => skip(1));

    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("durationchange", () => {
      onTime();
      syncPositionState();
    });
    audio.addEventListener("loadedmetadata", () => {
      // After a network retry, continue where the stream broke off.
      if (resumeAt > 0 && Number.isFinite(audio.duration) && resumeAt < audio.duration) {
        audio.currentTime = resumeAt;
      }
      resumeAt = 0;
    });
    audio.addEventListener("seeked", syncPositionState);
    audio.addEventListener("ratechange", syncPositionState);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("playing", () => {
      state.playing = true;
      userPaused = false;
      retries = 0;
      clearTimeout(interruptTimer);
      state.failed.delete(current().audio);
      setLoading(false);
      updatePlayButton();
      updateStatus();
      setPlaybackState("playing");
      syncPositionState();
    });
    audio.addEventListener("pause", onPause);
    // Buffering is not the end of the track: keep the intent, show a short note.
    audio.addEventListener("waiting", () => {
      if (state.playing) setLoading(true);
    });
    audio.addEventListener("canplay", () => setLoading(false));
    audio.addEventListener("error", onAudioError);

    // Resume after a system pause (lock screen, app switch, call) once the page is back.
    // Never pause on hidden/pagehide/blur.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) resumeIfWanted();
    });
    window.addEventListener("pageshow", resumeIfWanted);
    window.addEventListener("online", () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = 0;
        reloadCurrent();
      }
    });

    bindMediaSession();

    els.seek.addEventListener("pointerdown", onSeekPointer);
    els.seek.addEventListener("keydown", (e) => {
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
      const step = e.shiftKey ? 10 : 5;
      if (e.key === "ArrowRight" || e.key === "ArrowUp") {
        e.preventDefault();
        audio.currentTime = Math.min(audio.duration, audio.currentTime + step);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
        e.preventDefault();
        audio.currentTime = Math.max(0, audio.currentTime - step);
      } else if (e.key === "Home") {
        e.preventDefault();
        audio.currentTime = 0;
      } else if (e.key === "End") {
        e.preventDefault();
        audio.currentTime = audio.duration;
      }
    });
  }

  function bindKeys() {
    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || e.target.isContentEditable) return;
      if (!state.entered) {
        if (e.repeat) return;
        if (!state.openerReady) {
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta" || e.key === "Tab" || /^F\d+$/.test(e.key)) return;
          e.preventDefault();
          finishOpenerIntro(true);
          return;
        }
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          enterApp();
        }
        return;
      }
      if (e.key === " " && e.target === els.btnLyrics) {
        // Space flips the focused switch, as it should, instead of play/pause.
      } else if (e.key === " " && !e.repeat) {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowLeft" && e.target !== els.seek) {
        // don't steal seek keys
      } else if ((e.key === "[" || e.key === "ArrowUp") && !e.metaKey && !e.ctrlKey) {
        if (e.key === "ArrowUp" && e.target === els.seek) return;
        e.preventDefault();
        skip(-1);
      } else if ((e.key === "]" || e.key === "ArrowDown") && !e.metaKey && !e.ctrlKey) {
        if (e.key === "ArrowDown" && e.target === els.seek) return;
        e.preventDefault();
        skip(1);
      }
    });
  }

  function current() {
    return state.tracks[state.index];
  }

  function togglePlay() {
    if (state.playing) {
      pauseByUser();
      return;
    }
    attemptPlay();
  }

  // A deliberate pause (button, Space, lock-screen / headset pause). The only place userPaused is set.
  function pauseByUser() {
    userPaused = true;
    state.playing = false;
    clearTimeout(interruptTimer);
    clearTimeout(retryTimer);
    retryTimer = 0;
    audio.pause();
    setLoading(false);
    updatePlayButton();
    setPlaybackState("paused");
  }

  function attemptPlay() {
    const track = current();
    const url = track.audio;
    userPaused = false;
    clearTimeout(interruptTimer);
    if (state.failed.has(url)) {
      state.playing = false;
      // Don't let the previous track keep playing under a "paused" button.
      if (!audio.paused) audio.pause();
      updatePlayButton();
      updateStatus();
      setPlaybackState("paused");
      return;
    }
    state.playing = true;
    if (!isLoaded(track)) {
      lastTime = 0;
      resumeAt = 0;
      audio.src = url;
    } else if (audio.error) {
      // A broken stream doesn't restart on play(): reload and continue from the last position.
      clearTimeout(retryTimer);
      retryTimer = 0;
      resumeAt = lastTime;
      audio.src = url;
    }
    playNow();
    updatePlayButton();
  }

  function playNow() {
    const p = audio.play();
    if (p && typeof p.catch === "function") p.catch(onPlayRejected);
  }

  function onPlayRejected(err) {
    const name = err && err.name;
    // AbortError: superseded by a newer src or a pause. NotSupportedError: the error event decides.
    if (name === "AbortError" || name === "NotSupportedError") return;
    if (!audio.paused) return; // a later play() already succeeded
    console.warn("Playback blocked:", err);
    if (document.hidden && state.playing && !userPaused) {
      // e.g. NotAllowedError in the background: keep the intent, resumeIfWanted() retries once the page is visible.
      return;
    }
    state.playing = false;
    setLoading(false);
    updatePlayButton();
    setPlaybackState("paused");
  }

  function onPause() {
    // Track ended (auto-next follows) or already playing again after a src switch: not a real pause.
    if (audio.ended || !audio.paused) return;
    setLoading(false);
    setPlaybackState("paused");
    syncPositionState();
    if (userPaused || !state.playing) {
      state.playing = false;
      updatePlayButton();
      return;
    }
    // System pause (lock screen, app switch, call, audio focus): keep the intent and resume when the page is back.
    clearTimeout(interruptTimer);
    interruptTimer = setTimeout(() => {
      // Still visible and still paused (e.g. headphones unplugged): don't restart on our own, show it as paused.
      if (document.hidden || !audio.paused || userPaused || retryTimer) return;
      state.playing = false;
      updatePlayButton();
    }, 1500);
  }

  function resumeIfWanted() {
    if (userPaused || !state.playing) return;
    if (retryTimer) {
      // A network retry was waiting (timers are throttled in the background): try now.
      clearTimeout(retryTimer);
      retryTimer = 0;
      reloadCurrent();
      return;
    }
    if (!audio.paused || audio.ended || !audio.getAttribute("src")) return;
    playNow();
  }

  function onAudioError() {
    const err = audio.error;
    const track = current();
    if (!err || !audio.getAttribute("src") || !isLoaded(track)) return;
    if (err.code === MediaError.MEDIA_ERR_ABORTED) return;
    const unplayable =
      err.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED && navigator.onLine !== false && lastTime === 0;
    if (unplayable) {
      // The file itself can't be played (missing or unsupported format): "Audio kommt bald".
      state.failed.add(track.audio);
      state.playing = false;
      resetRecovery();
      audio.removeAttribute("src");
      audio.load();
      updatePlayButton();
      updateStatus();
      setPlaybackState("paused");
      return;
    }
    // Network drop, decode hiccup or offline: reload and continue from the last position.
    scheduleRetry();
  }

  function scheduleRetry() {
    if (retryTimer) return;
    if (retries >= MAX_RETRIES) {
      state.playing = false;
      setStatusNote("Verbindung unterbrochen");
      updatePlayButton();
      setPlaybackState("paused");
      return;
    }
    retries++;
    setLoading(true);
    retryTimer = setTimeout(() => {
      retryTimer = 0;
      reloadCurrent();
    }, 1000 * retries);
  }

  function reloadCurrent() {
    const track = current();
    if (state.failed.has(track.audio)) return;
    resumeAt = lastTime;
    audio.src = track.audio;
    if (state.playing && !userPaused) playNow();
  }

  function resetRecovery() {
    clearTimeout(retryTimer);
    retryTimer = 0;
    retries = 0;
    resumeAt = 0;
    lastTime = 0;
    setStatusNote("");
  }

  function skip(dir) {
    const next = state.index + dir;
    if (next < 0 || next >= state.tracks.length) return;
    select(next, { play: state.playing });
  }

  function isLoaded(track) {
    return audio.src === new URL(track.audio, location.href).href;
  }

  // Same <audio>, new src, play() right away (select() calls attemptPlay before touching the DOM),
  // so the next song also starts with the screen locked or the browser in the background.
  function onEnded() {
    if (state.index < state.tracks.length - 1) {
      select(state.index + 1, { play: true });
    } else {
      state.playing = false;
      updatePlayButton();
      setPlaybackState("paused");
    }
  }

  function onTime() {
    if (audio.currentTime > 0 && !audio.error) lastTime = audio.currentTime;
    if (state.seeking) return;
    const dur = audio.duration;
    // Before the file's metadata arrives, show the length from tracks.json.
    const fallback = state.failed.has(current().audio) ? NaN : current().duration;
    const known = Number.isFinite(dur) && dur > 0 ? dur : fallback;
    renderTime(audio.currentTime || 0, known);
  }

  function renderTime(cur, dur) {
    const ok = Number.isFinite(dur) && dur > 0;
    els.timeCur.textContent = fmt(cur);
    els.timeDur.textContent = ok ? fmt(dur) : "—";
    const pct = ok ? Math.min(100, (cur / dur) * 100) : 0;
    els.seekFill.style.width = pct + "%";
    els.seek.setAttribute("aria-valuemax", ok ? String(Math.round(dur)) : "0");
    els.seek.setAttribute("aria-valuenow", String(Math.round(cur)));
  }

  function onSeekPointer(e) {
    const dur = audio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    e.preventDefault();
    state.seeking = true;
    const move = (ev) => {
      const rect = els.seek.getBoundingClientRect();
      const t = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
      els.seekFill.style.width = t * 100 + "%";
      els.timeCur.textContent = fmt(t * dur);
    };
    const up = (ev) => {
      move(ev);
      const rect = els.seek.getBoundingClientRect();
      const t = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
      audio.currentTime = t * dur;
      state.seeking = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    move(e);
  }

  function updatePlayButton() {
    els.player.classList.toggle("is-playing", state.playing);
    document.body.classList.toggle("is-playing", state.playing);
    els.btnPlay.setAttribute("aria-label", state.playing ? "Pause" : "Play");
  }

  // "Audio kommt bald" only when the file actually failed to load (e.g. missing).
  function updateStatus() {
    const track = current();
    const failed = state.failed.has(track.audio);
    els.player.classList.toggle("is-unavailable", failed);
    els.playerStatus.classList.toggle("soon", failed);
    els.playerStatus.textContent = failed ? "Audio kommt bald" : statusNote || track.act || state.album.subtitle;
    if (failed) els.timeDur.textContent = "—";
  }

  function setStatusNote(text) {
    if (statusNote === text) return;
    statusNote = text;
    if (state.tracks.length) updateStatus();
  }

  function setLoading(on) {
    setStatusNote(on ? "lädt…" : "");
  }

  function syncMediaSession() {
    if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    const track = current();
    const a = state.album;
    const abs = (path) => new URL(path, location.href).href;
    const artwork = [{ src: abs(track.cover), sizes: "600x600", type: "image/jpeg" }];
    if (track.coverWebp) artwork.push({ src: abs(track.coverWebp), sizes: "600x600", type: "image/webp" });
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: a.title,
      album: a.subtitle,
      artwork,
    });
    syncPositionState();
  }

  // Lock screen / notification / headset controls. Registered once; they always act on the current track.
  function bindMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const set = (action, handler) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (err) {
        /* action not supported by this browser */
      }
    };
    set("play", () => attemptPlay());
    set("pause", () => pauseByUser());
    set("previoustrack", () => skip(-1));
    set("nexttrack", () => skip(1));
    set("seekbackward", (d) => seekBy(-((d && d.seekOffset) || 10)));
    set("seekforward", (d) => seekBy((d && d.seekOffset) || 10));
    set("seekto", (d) => {
      const dur = audio.duration;
      if (!d || !Number.isFinite(d.seekTime) || !Number.isFinite(dur) || dur <= 0) return;
      const t = Math.min(dur, Math.max(0, d.seekTime));
      if (d.fastSeek && typeof audio.fastSeek === "function") audio.fastSeek(t);
      else audio.currentTime = t;
      syncPositionState();
    });
  }

  function seekBy(sec) {
    const dur = audio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    audio.currentTime = Math.min(dur, Math.max(0, audio.currentTime + sec));
    syncPositionState();
  }

  function setPlaybackState(value) {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.playbackState = value;
    } catch (err) {
      /* not supported */
    }
  }

  function syncPositionState() {
    if (!("mediaSession" in navigator) || typeof navigator.mediaSession.setPositionState !== "function") return;
    const track = current();
    if (!track) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        position: Math.min(dur, Math.max(0, audio.currentTime || 0)),
        playbackRate: audio.playbackRate || 1,
      });
    } catch (err) {
      /* invalid state while loading; next event fixes it */
    }
  }

  function prefersReducedMotion() {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  /* ——— Opener arrival (cover powers on, then title decodes, then subtitle). Does not replace intro.js. ——— */

  const openerIntro = {
    timers: [],
    tick: 0,
    done: false,
  };

  function laterOpener(ms, fn) {
    const id = setTimeout(() => {
      if (openerIntro.done) return;
      fn();
    }, ms);
    openerIntro.timers.push(id);
    return id;
  }

  function clearOpenerIntroTimers() {
    openerIntro.timers.forEach(clearTimeout);
    openerIntro.timers = [];
    if (openerIntro.tick) {
      clearInterval(openerIntro.tick);
      openerIntro.tick = 0;
    }
  }

  function openerEls() {
    return {
      opener: document.getElementById("opener"),
      title: document.getElementById("opener-title"),
      sub: document.getElementById("opener-subtitle"),
      hint: document.getElementById("opener-enter"),
      art: document.querySelector(".opener-cover-art"),
    };
  }

  function finishOpenerIntro(grace) {
    if (openerIntro.done) return;
    openerIntro.done = true;
    clearOpenerIntroTimers();
    const { title, sub, hint, art } = openerEls();
    const finalTitle = (state.album && state.album.title) || (title && title.dataset.final) || (title && title.textContent) || "";
    if (title) {
      title.textContent = finalTitle;
      title.classList.remove("is-assembling", "is-flaring");
    }
    if (sub) sub.classList.remove("is-slamming");
    if (sub) sub.classList.add("is-on");
    if (hint) hint.classList.add("is-on");
    if (art) {
      art.classList.remove("is-powering");
      art.classList.add("is-on");
    }
    document.body.classList.remove("is-opener-intro");
    document.body.classList.add("is-opener-ready");
    laterReady(280);
  }

  function laterReady(ms) {
    setTimeout(() => {
      state.openerReady = true;
    }, ms);
  }

  function startOpenerIntro() {
    const { title, sub, hint, art } = openerEls();
    document.body.classList.add("is-opener-intro");
    document.body.classList.remove("is-opener-ready");
    state.openerReady = false;
    openerIntro.done = false;

    if (prefersReducedMotion()) {
      if (art) art.classList.add("is-on");
      if (title) title.classList.add("is-assembling");
      if (sub) sub.classList.add("is-on");
      if (hint) hint.classList.add("is-on");
      const fadeTargets = [art, title, sub, hint].filter(Boolean);
      fadeTargets.forEach((el) => {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: "ease", fill: "forwards" });
      });
      laterOpener(450, finishOpenerIntro);
      return;
    }

    const finalTitle = (state.album && state.album.title) || (title && title.textContent) || "";
    if (title) title.dataset.final = finalTitle;

    // ~2.6s: cover 0–1100, title decode 700–1750 + flare, subtitle slam 1750–2230, PRESS START 2200, ready 2550.
    if (art) art.classList.add("is-powering");

    laterOpener(650, () => {
      if (!title) return;
      title.classList.add("is-assembling");
      runTitleDecode(title, finalTitle.toUpperCase(), () => {
        title.textContent = finalTitle;
        title.classList.add("is-flaring");
        laterOpener(280, () => title.classList.remove("is-flaring"));
      });
    });

    laterOpener(1750, () => {
      if (!sub) return;
      sub.classList.add("is-on", "is-slamming");
      laterOpener(480, () => sub.classList.remove("is-slamming"));
    });

    laterOpener(2200, () => {
      if (hint) hint.classList.add("is-on");
    });

    laterOpener(2550, finishOpenerIntro);
    // Safety: never leave the opener locked if a timer is dropped.
    laterOpener(4000, finishOpenerIntro);
  }

  function runTitleDecode(el, finalUpper, onDone) {
    const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$*<>/+";
    const chars = finalUpper.split("");
    const lockable = chars.map((ch, i) => (/[A-Z0-9]/.test(ch) ? i : -1)).filter((i) => i >= 0);
    let locked = 0;
    const render = () => {
      el.textContent = chars
        .map((ch, i) => {
          if (!/[A-Z0-9]/.test(ch)) return ch;
          const lockAt = lockable.indexOf(i);
          if (lockAt < locked) return finalUpper[i];
          return GLYPHS[(Math.random() * GLYPHS.length) | 0];
        })
        .join("");
    };
    render();
    openerIntro.tick = setInterval(render, 32);
    const lockStep = 36;
    lockable.forEach((_, n) => {
      laterOpener(120 + n * lockStep, () => {
        locked = n + 1;
        if (locked >= lockable.length) {
          if (openerIntro.tick) {
            clearInterval(openerIntro.tick);
            openerIntro.tick = 0;
          }
          el.textContent = finalUpper;
          onDone();
        }
      });
    });
  }

  function initOpener() {
    const opener = document.getElementById("opener");
    const enterBtn = document.getElementById("opener-enter");
    if (!opener) {
      state.entered = true;
      state.openerReady = true;
      document.body.classList.remove("is-opener", "is-opener-intro");
      document.body.classList.add("is-entered");
      const app = document.getElementById("app");
      if (app) app.removeAttribute("inert");
      return;
    }
    const go = () => {
      if (!state.openerReady) {
        finishOpenerIntro(true);
        return;
      }
      enterApp();
    };
    opener.addEventListener("click", go);
    if (enterBtn) {
      enterBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        go();
      });
    }
    startOpenerIntro();
  }


  function enterApp() {
    if (state.entered || state.entering) return;
    state.entering = true;
    const opener = document.getElementById("opener");
    const app = document.getElementById("app");
    const finish = () => {
      if (state.entered) return;
      state.entered = true;
      state.entering = false;
      document.body.classList.remove("is-opener", "is-leaving");
      document.body.classList.add("is-entered");
      if (opener) {
        opener.hidden = true;
        opener.setAttribute("aria-hidden", "true");
      }
      if (app) app.removeAttribute("inert");
      const play = document.getElementById("btn-play");
      if (play) play.focus({ preventScroll: true });
    };
    if (!opener) {
      finish();
      return;
    }
    // The boot transition lives in intro.js; the short fade below is only a fallback if it can't run.
    const intro = window.SNRPIntro;
    if (intro) {
      document.body.classList.add("has-intro");
      if (intro.run(prefersReducedMotion() ? "fade" : "boot", { opener, app, done: finish })) return;
      document.body.classList.remove("has-intro");
    }
    if (prefersReducedMotion()) {
      finish();
      return;
    }
    document.body.classList.add("is-leaving");
    const fallback = setTimeout(finish, 800);
    opener.addEventListener(
      "animationend",
      (e) => {
        if (e.target !== opener) return;
        clearTimeout(fallback);
        finish();
      },
      { once: true }
    );
  }

  function initSparks() {
    if (prefersReducedMotion()) return;
    const canvas = document.createElement("canvas");
    canvas.className = "sparks";
    canvas.setAttribute("aria-hidden", "true");
    document.body.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    let width = 0;
    let height = 0;
    let dpr = 1;
    const particles = [];

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function spawn(resetY) {
      return {
        x: Math.random() * width,
        y: resetY ? height + 6 : Math.random() * height,
        v: 0.12 + Math.random() * 0.35,
        drift: (Math.random() - 0.5) * 0.2,
        size: Math.random() < 0.35 ? 3 : 2,
        plus: Math.random() < 0.35,
        phase: Math.random() * Math.PI * 2,
        speed: 0.02 + Math.random() * 0.03,
        color: Math.random() < 0.25 ? "#f7c86e" : "#e0a040",
      };
    }

    function tick() {
      if (!document.hidden) {
        ctx.clearRect(0, 0, width, height);
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          p.y -= p.v;
          p.x += p.drift;
          p.phase += p.speed;
          if (p.y < -8 || p.x < -8 || p.x > width + 8) {
            particles[i] = spawn(true);
            continue;
          }
          const twinkle = 0.25 + 0.75 * Math.abs(Math.sin(p.phase));
          ctx.globalAlpha = twinkle * 0.7;
          ctx.fillStyle = p.color;
          const s = p.size;
          if (p.plus) {
            ctx.fillRect(p.x - s, p.y, s * 3, s);
            ctx.fillRect(p.x, p.y - s, s, s * 3);
          } else {
            ctx.fillRect(p.x, p.y, s, s);
          }
        }
        ctx.globalAlpha = 1;
      }
      requestAnimationFrame(tick);
    }

    resize();
    const count = width < 600 ? 14 : 22;
    for (let i = 0; i < count; i++) particles.push(spawn(false));
    window.addEventListener("resize", resize);
    requestAnimationFrame(tick);
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function fmt(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec % 60);
    const m = Math.floor(sec / 60);
    return m + ":" + String(s).padStart(2, "0");
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;");
  }
})();

/*
 * Opener → main view transition: the cover freezes, a terminal boots, the page prints itself row by row.
 *
 * app.js calls SNRPIntro.run("boot", env), or run("fade", env) when the visitor prefers reduced motion.
 * A click or key press during the transition skips straight to the main view.
 */
(() => {
  "use strict";

  const GOLD_SOFT = "#f7c86e";
  const SKIP_GRACE = 300; // ms; the second click of a double click must not skip right away
  const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "Fn", "Tab"]);

  const VARIANTS = { boot, fade };

  window.SNRPIntro = { run };
  prewarm();

  function run(name, env) {
    if (!has(VARIANTS, name)) return false;
    const s = session(env);
    let ok = false;
    try {
      VARIANTS[name](s, env);
      ok = true;
    } catch (err) {
      console.error(err);
    }
    kitCache = null; // the running transition keeps what it needs
    if (!ok) {
      s.dispose();
      return false;
    }
    s.arm();
    return true;
  }

  /* ——— Session: timers, animations, nodes and the skip handling of one transition ——— */

  function session(env) {
    const t0 = performance.now();
    const timers = [];
    const anims = [];
    const nodes = [];
    const undo = [];
    let canvas = null;
    let revealed = false;
    let disposed = false;

    function later(ms, fn) {
      timers.push(
        setTimeout(() => {
          if (revealed || disposed) return;
          try {
            fn();
          } catch (err) {
            console.error(err);
            reveal();
          }
        }, ms)
      );
    }

    function animate(el, keyframes, timing) {
      const a = el.animate(keyframes, timing);
      anims.push(a);
      return a;
    }

    function add(node, parent) {
      (parent || document.body).appendChild(node);
      nodes.push(node);
      return node;
    }

    function set(el, prop, value) {
      const prev = el.style.getPropertyValue(prop);
      el.style.setProperty(prop, value);
      undo.push(() => el.style.setProperty(prop, prev));
    }

    // Full-viewport canvas above the opener.
    function stage(dpr) {
      dropStage();
      canvas = document.createElement("canvas");
      canvas.className = "intro-fx";
      canvas.setAttribute("aria-hidden", "true");
      canvas.width = Math.round(window.innerWidth * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      document.body.appendChild(canvas);
      return { ctx: canvas.getContext("2d") };
    }

    function dropStage() {
      if (canvas) canvas.remove();
      canvas = null;
    }

    function clean() {
      timers.forEach(clearTimeout);
      anims.forEach((a) => a.cancel());
      undo.reverse().forEach((f) => f());
      nodes.forEach((n) => n.remove());
      dropStage();
      timers.length = anims.length = undo.length = nodes.length = 0;
    }

    // Natural end and skip both land here.
    function reveal() {
      if (revealed || disposed) return;
      revealed = true;
      disarm();
      env.done();
      clean();
    }

    function dispose() {
      disposed = true;
      disarm();
      clean();
    }

    function onKey(e) {
      if (MODIFIER_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || performance.now() - t0 < SKIP_GRACE) return;
      // Focus lands on the play button; don't let this key's keyup press it.
      if (e.key === " " || e.key === "Enter") swallowKeyUp(e.key);
      reveal();
    }

    function onClick(e) {
      e.preventDefault();
      e.stopPropagation();
      if (performance.now() - t0 < SKIP_GRACE) return;
      reveal();
    }

    function onVisibility() {
      if (document.hidden) reveal();
    }

    function arm() {
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("click", onClick, true);
      document.addEventListener("visibilitychange", onVisibility);
    }

    function disarm() {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("click", onClick, true);
      document.removeEventListener("visibilitychange", onVisibility);
    }

    return { later, animate, add, set, stage, dropStage, reveal, dispose, arm };
  }

  function swallowKeyUp(key) {
    const h = (e) => {
      if (e.key !== key) return;
      e.preventDefault();
      e.stopPropagation();
      window.removeEventListener("keyup", h, true);
    };
    window.addEventListener("keyup", h, true);
    setTimeout(() => window.removeEventListener("keyup", h, true), 1500);
  }

  /* ——— fade: reduced motion ——— */

  function fade(s, env) {
    const duration = 320;
    s.animate(env.opener, [{ opacity: 1 }, { opacity: 0 }], { duration, easing: "ease", fill: "forwards" });
    s.animate(env.app, [{ opacity: 0 }, { opacity: 1 }], { duration, easing: "ease", fill: "both" });
    s.later(duration, s.reveal);
  }

  /* ——— boot: freeze, terminal, page prints itself ——— */

  function boot(s, env) {
    const { opener, app } = env;
    const inner = opener.querySelector(".opener-inner");
    const img = opener.querySelector(".opener-cover img");
    const FREEZE = 300;
    const TERM = 1240;

    // 1. The cover locks up: RGB split, torn bands, scanlines.
    const kit = img && img.complete && img.naturalWidth ? coverKit(img, stageDpr()) : null;
    if (kit) {
      const { rect, layers, dpr } = kit;
      const { ctx } = s.stage(dpr);
      const box = layerBox(rect, dpr, layers);
      const pad = Math.ceil(16 * dpr);
      const comp = makeCanvas(layers.w + pad * 2, layers.h);
      const draw = (split, jx, bandCount) => {
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        const bands = Array.from({ length: bandCount }, () => ({
          y: 0.1 + Math.random() * 0.75,
          h: 0.03 + Math.random() * 0.07,
          dx: (Math.random() - 0.5) * 0.14,
        }));
        glitchFrame(ctx, layers, comp, pad, box, split * dpr, jx * dpr, bands);
        crtOverlay(ctx, box, dpr);
      };
      // Draw the first frozen frame before hiding the real cover, so no frame is empty.
      draw(3, 1, 0);
      s.set(img, "visibility", "hidden");
      s.later(70, () => draw(8, -2, 2));
    }
    opener.querySelectorAll("#opener-title, .opener-subtitle, .opener-hint").forEach((el) => {
      s.animate(
        el,
        [
          { opacity: 1, transform: "translateX(1px)", textShadow: rgbSplit(2), easing: "steps(1, end)" },
          { opacity: 1, transform: "translateX(-3px)", textShadow: rgbSplit(5), offset: 0.25 },
          { opacity: 1, transform: "translateX(-3px)", textShadow: rgbSplit(5) },
        ],
        { duration: FREEZE, fill: "forwards" }
      );
    });

    // 2. Hard cut to a terminal.
    s.later(FREEZE, () => {
      s.dropStage();
      s.set(inner, "visibility", "hidden");
      bootTerminal(s, opener);
    });

    // 3. The terminal clears and the page prints itself, row by row.
    s.later(FREEZE + TERM, () => {
      s.animate(opener, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "steps(4, end)", fill: "forwards" });
      s.later(buildPage(s, app), s.reveal);
    });
  }

  function bootTerminal(s, parent) {
    const term = s.add(div("boot-term"), parent);
    term.setAttribute("aria-hidden", "true");
    const screen = term.appendChild(div("boot-screen"));
    const cursor = span("boot-cursor", "");
    const WIDTH = 28;
    let line = null;

    const newLine = (cls) => {
      line = screen.appendChild(div("boot-line" + (cls ? " " + cls : "")));
      line.appendChild(cursor);
      return line;
    };
    const put = (node, target) => {
      const l = target || line;
      l.insertBefore(node, cursor.parentNode === l ? cursor : null);
      return node;
    };
    const write = (text, cls, target) => put(cls ? span(cls, text) : document.createTextNode(text), target);
    const lead = (label, status, at) => {
      let l;
      s.later(at, () => {
        l = newLine();
        write(label + " " + ".".repeat(Math.max(2, WIDTH - label.length - status.length - 2)) + " ");
      });
      s.later(at + 45, () => write(status, "boot-ok", l));
    };

    newLine("boot-dim");
    write("SNRP-BIOS 24.12 NIGHT SHIFT");
    lead("MEMCHECK", "640K OK", 70);
    lead("MOUNT /dev/manger", "OK", 140);
    s.later(215, () => {
      newLine("boot-hot");
      write("WARN no room in the cloud");
    });
    lead("STAR SIGNAL", "LOCKED", 285);

    const cmd = "booting 1mmanu3l.exe";
    let typed;
    s.later(380, () => {
      newLine();
      write("> ");
      typed = write("");
    });
    for (let i = 1; i <= cmd.length; i++) {
      s.later(390 + i * 14, () => {
        typed.data = cmd.slice(0, i);
      });
    }
    s.later(390 + cmd.length * 14 + 25, () => write("…"));

    let fill;
    let pct;
    s.later(740, () => {
      newLine();
      const bar = put(span("boot-bar", ""));
      fill = bar.appendChild(document.createElement("i"));
      pct = write("   0%");
    });
    for (let k = 1; k <= 16; k++) {
      s.later(740 + k * 18, () => {
        fill.style.width = (k / 16) * 100 + "%";
        pct.data = String(Math.round((k / 16) * 100)).padStart(4) + "%";
      });
    }
    s.later(1070, () => {
      newLine("boot-ok boot-glow");
      write("ALL IS CALM. ALL IS BRIGHT.");
    });
  }

  // Animates the main view in like a terminal printing it. Returns the total duration in ms.
  function buildPage(s, app) {
    const vh = window.innerHeight;
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.height > 0 && r.bottom > 0 && r.top < vh;
    };
    let end = 0;
    const play = (el, keyframes, timing) => {
      s.animate(el, keyframes, Object.assign({ fill: "backwards" }, timing));
      end = Math.max(end, (timing.delay || 0) + timing.duration);
    };
    const wipeRight = [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)" }];
    const wipeDown = [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0% 0)" }];

    const hero = app.querySelector(".hero");
    if (hero && visible(hero)) play(hero, wipeDown, { duration: 240, easing: "steps(6, end)" });
    const player = app.querySelector(".player");
    if (player) {
      play(player, [{ transform: "translateY(100%)" }, { transform: "none" }], { duration: 240, delay: 60, easing: "steps(5, end)" });
    }

    // On phones the lyrics panel sits inside the list, right after the active track.
    const panel = document.getElementById("lyrics-panel");
    const rows = Array.from(app.querySelectorAll("#tracklist > *")).filter(visible);
    rows.forEach((row, i) => {
      const delay = 140 + i * 40;
      if (row === panel) {
        play(row, wipeDown, { duration: 360, delay, easing: "steps(10, end)" });
        return;
      }
      play(row, wipeRight, { duration: 180, delay, easing: "steps(6, end)" });
      const track = row.querySelector(".track");
      if (track) {
        const cs = getComputedStyle(track);
        play(
          track,
          [
            { backgroundColor: "#4a3414", borderColor: GOLD_SOFT },
            { backgroundColor: cs.backgroundColor, borderColor: cs.borderTopColor },
          ],
          { duration: 420, delay, easing: "ease-out" }
        );
      }
    });
    if (panel && !rows.includes(panel) && visible(panel)) {
      play(panel, wipeDown, { duration: 420, delay: 220, easing: "steps(12, end)" });
    }
    return end;
  }

  /* ——— Canvas helpers ——— */

  function stageDpr() {
    return Math.min(window.devicePixelRatio || 1, 2);
  }

  // The cover split into colour layers. prewarm() builds it while the opener idles:
  // a page's first canvas work is slow and would otherwise delay the reaction to the click.
  let kitCache = null;

  function coverKit(img, dpr) {
    const rect = img.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 16) return null;
    const key = [rect.left, rect.top, rect.width, rect.height, dpr].join();
    if (kitCache && kitCache.key === key) return kitCache;
    const crop = coverCrop(img, rect.width, rect.height);
    kitCache = { key, rect, dpr, layers: coverLayers(img, crop, rect, dpr) };
    return kitCache;
  }

  function prewarm() {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const img = document.querySelector(".opener-cover img");
    if (!img) return;
    const idle = window.requestIdleCallback
      ? (fn, opts) => window.requestIdleCallback(fn, opts)
      : (fn) => setTimeout(fn, 200);
    const go = () =>
      idle(
        () => {
          if (!document.body.classList.contains("is-opener")) return;
          try {
            coverKit(img, stageDpr());
          } catch (err) {
            /* boot() builds it on demand */
          }
        },
        { timeout: 1500 }
      );
    if (img.complete && img.naturalWidth) go();
    else img.addEventListener("load", go, { once: true });
  }

  // Source rect of an object-fit: cover image drawn into a w × h box.
  function coverCrop(img, w, h) {
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const k = Math.max(w / iw, h / ih);
    const sw = w / k;
    const sh = h / k;
    return [(iw - sw) / 2, (ih - sh) / 2, sw, sh];
  }

  // The cover at screen resolution, split into red, green and blue layers.
  function coverLayers(img, crop, rect, dpr) {
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    const src = makeCanvas(w, h);
    const sctx = src.getContext("2d");
    sctx.imageSmoothingQuality = "high";
    sctx.drawImage(img, crop[0], crop[1], crop[2], crop[3], 0, 0, w, h);
    const channel = (color) => {
      const c = makeCanvas(w, h);
      const x = c.getContext("2d");
      x.drawImage(src, 0, 0);
      x.globalCompositeOperation = "multiply";
      x.fillStyle = color;
      x.fillRect(0, 0, w, h);
      return c;
    };
    return { w, h, r: channel("#f00"), g: channel("#0f0"), b: channel("#00f") };
  }

  function layerBox(rect, dpr, layers) {
    return { x: Math.round(rect.left * dpr), y: Math.round(rect.top * dpr), w: layers.w, h: layers.h };
  }

  // RGB split (channels added back together with "lighter"), then horizontal bands torn sideways.
  function glitchFrame(ctx, layers, comp, pad, box, split, jx, bands) {
    const c = comp.getContext("2d");
    c.clearRect(0, 0, comp.width, comp.height);
    c.globalCompositeOperation = "lighter";
    c.drawImage(layers.r, pad - split, 0);
    c.drawImage(layers.g, pad, 0);
    c.drawImage(layers.b, pad + split, 0);
    c.globalCompositeOperation = "source-over";
    const x0 = box.x - pad + jx;
    const y0 = box.y;
    ctx.drawImage(comp, x0, y0);
    for (const b of bands) {
      const by = Math.round(b.y * box.h);
      const bh = Math.max(1, Math.min(box.h - by, Math.round(b.h * box.h)));
      ctx.clearRect(x0, y0 + by, comp.width, bh);
      ctx.drawImage(comp, 0, by, comp.width, bh, x0 + b.dx * box.w, y0 + by, comp.width, bh);
    }
  }

  // Scanlines, a little static and one bright tear line over the frozen cover.
  function crtOverlay(ctx, box, dpr) {
    const step = Math.max(2, Math.round(3 * dpr));
    const lineH = Math.max(1, Math.round(dpr));
    ctx.fillStyle = "rgba(0, 0, 0, 0.42)";
    for (let y = box.y; y < box.y + box.h; y += step) ctx.fillRect(box.x, y, box.w, lineH);
    ctx.fillStyle = "rgba(255, 255, 255, 0.8)";
    for (let i = 0; i < 70; i++) {
      ctx.fillRect(box.x + Math.random() * box.w, box.y + Math.random() * box.h, lineH * (1 + Math.floor(Math.random() * 3)), lineH);
    }
    ctx.fillStyle = "rgba(255, 240, 210, 0.35)";
    ctx.fillRect(box.x - 6 * dpr, box.y + box.h * (0.3 + Math.random() * 0.4), box.w + 12 * dpr, 2 * lineH);
  }

  /* ——— Small helpers ——— */

  function rgbSplit(px) {
    return `${-px}px 0 rgba(255, 46, 64, 0.85), ${px}px 0 rgba(46, 220, 255, 0.85)`;
  }

  function makeCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  function div(className) {
    const el = document.createElement("div");
    el.className = className;
    return el;
  }

  function span(className, text) {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    return el;
  }

  function has(obj, key) {
    return key != null && Object.prototype.hasOwnProperty.call(obj, key);
  }
})();

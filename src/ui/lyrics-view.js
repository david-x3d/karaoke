// THE karaoke renderer.
//
// Layout: every lyric line is an absolutely positioned "item" moved with the
// individual `translate` property. Item heights are measured only when the
// lyrics, size, prefs or mode change; positions are recomputed only when the
// focused line changes (or the user scrolls). Each item's translate
// transitions with a per-line delay so the column ripples like a spring.
//
// Per frame (one rAF loop) we only touch the units of the currently active
// line(s): a `--p` custom property drives a background-clip:text gradient wipe,
// `--l` a small lift, `--g` a glow. Everything is derived from the playback
// clock, so pausing freezes the animation exactly and seeking is exact.
//
// Never fabricate timing: line-synced lyrics get a line-level highlight (and a
// deliberately non-word-like progress hairline) only.

import { bus } from '../core/bus.js';
import { el, clamp, prefersReducedMotion } from '../core/util.js';
import { syncLabel } from '../lyrics/model.js';
import { t as tr } from '../core/i18n.js';

const GAP_MIN = 5000;          // instrumental gap that earns a breathing indicator
const INTRO_MIN = 2500;        // pre-roll before the first line that earns an intro cue
const LOOKAHEAD = 160;         // scroll slightly before a line starts
const LONG_UNIT = 1000;        // sustained unit → per-letter emphasis
const FOLLOW_IDLE = 3000;      // manual scroll detaches auto-follow for this long
const STAGGER = 42;            // ms per line in the ripple
const MAX_STAGGER_LINES = 7;

const easeOut = (t) => 1 - (1 - t) ** 3;
const smooth = (t) => t * t * (3 - 2 * t);

/**
 * @param {{ mount: HTMLElement, clock: {now():number, playing:boolean, onJump(fn):Function},
 *           store?: {get():any, subscribe(sel, cb, opts?):Function} }} opts
 */
export function createLyricsView({ mount, clock, store }) {
  const col = el('div.lv-col');
  const badge = el('div.lv-badge');
  const ret = el('button.lv-return', { type: 'button', title: tr('lyrics.back') },
    el('span.lv-return-ico', { 'aria-hidden': 'true' }, '↓'), tr('lyrics.back'));
  const root = el('div.lv', { 'data-status': 'idle' }, col, badge, ret);
  mount.append(root);

  /** @type {import('../lyrics/model.js').Lyrics|null} */
  let lyrics = null;
  let status = 'idle';
  let mode = 'empty';          // 'synced' | 'static' | 'empty'
  let stage = false;
  let prefs = { lyricsScale: 1, showTranslation: true, showRomanization: false, reduceMotion: false };
  let reduced = false;

  /** @type {any[]} */ let items = [];
  /** @type {any[]} */ let timed = [];   // items with timing, sorted by start (lines + gaps)
  let focus = -1;              // index into items
  let activeLines = [];        // items currently active (time t)
  let activeGap = null;
  let lastT = NaN;
  let needMeasure = false;
  let needLayout = false;
  let instant = true;
  let viewH = 0;
  let totalH = 0;

  // follow / manual scroll
  let detached = false;
  let freeBase = 0;            // content y at anchor when detached
  let freeDelta = 0;
  let idleTimer = 0;
  let dragMoved = 0;

  // ---------------------------------------------------------------------------
  // Building
  // ---------------------------------------------------------------------------

  function buildUnits(container, words, unitsOut) {
    // Words: group joinNext units in a nowrap wrapper so a word never breaks.
    let w = null;
    for (let i = 0; i < words.length; i++) {
      const u = words[i];
      if (!w) w = el('span.lv-w');
      const dur = Math.max(1, u.end - u.start);
      const chars = [...u.text];
      const long = dur >= LONG_UNIT && chars.length > 0 && chars.length <= 14 && u.text.trim().length > 0;
      const node = el('span.lv-u');
      const rec = { el: node, start: u.start, end: u.end, dur, long, chars: null, amp: 0, p: -1, l: -1, g: -1, glow: false };
      if (long) {
        rec.amp = clamp((dur - LONG_UNIT) / 2200 + 0.45, 0.45, 1);
        node.classList.add('lv-u--long');
        node.style.setProperty('--amp', rec.amp.toFixed(3));
        rec.chars = chars.map((ch, k) => {
          const c = el('span.lv-c.lv-fill', ch === ' ' ? ' ' : ch);
          node.append(c);
          return { el: c, k, n: chars.length, p: -1, e: -1 };
        });
      } else {
        node.classList.add('lv-fill');
        node.textContent = u.text;
      }
      w.append(node);
      unitsOut.push(rec);
      if (!u.joinNext || i === words.length - 1) {
        container.append(w);
        w = null;
        if (i < words.length - 1) container.append(' ');
      }
    }
  }

  function buildVocal(cls, vocal, words, unitsOut) {
    const node = el(cls);
    if (words?.length) buildUnits(node, words, unitsOut);
    else node.append(el('span.lv-text', vocal));
    return node;
  }

  function lineItem(line, index) {
    const units = [];
    const main = buildVocal('div.lv-main', line.text, line.words, units);
    const node = el('div.lv-item.lv-line', { 'data-i': index });
    node.append(main);
    let bg = null;
    if (line.background) {
      const b = line.background;
      bg = buildVocal('div.lv-bgv', b.text, b.words, units);
      node.append(bg);
      node.classList.add('has-bg');
    }
    if (line.romanization) node.append(el('div.lv-sub.lv-rom', line.romanization));
    if (line.translation) node.append(el('div.lv-sub.lv-tr', line.translation));
    let cue = null;
    if (!line.words?.length) {
      // line-level only: a hairline that tracks the *line*, clearly not words
      cue = el('div.lv-cue', { 'aria-hidden': 'true' });
      node.append(cue);
      node.classList.add('is-linesync');
    }
    if (line.alignEnd) node.classList.add('is-end');
    if (line.agent === 'v1000') node.classList.add('is-group');

    let start = line.start, end = line.end;
    if (line.background) {
      start = Math.min(start, line.background.start ?? start);
      end = Math.max(end, line.background.end ?? end);
    }
    return {
      kind: 'line', el: node, line, start, end, units, cue,
      state: '', d: NaN, y: 0, h: 0, ty: NaN, off: false, rank: 0, collapsed: false,
    };
  }

  function gapItem(start, end, intro) {
    const dots = el('div.lv-dots', el('i.lv-dot'), el('i.lv-dot'), el('i.lv-dot'));
    const label = el('div.lv-gap-label', tr(intro ? 'lyrics.intro' : 'lyrics.instrumental'));
    const node = el('div.lv-item.lv-gap', { 'aria-hidden': 'true' }, dots, label);
    if (intro) node.classList.add('is-intro');
    return {
      kind: 'gap', el: node, start, end, intro, dots, label, dotEls: [...dots.children],
      state: '', d: NaN, y: 0, h: 0, ty: NaN, off: false, rank: 0, collapsed: true, lastSec: -1,
      dp: [-1, -1, -1],
    };
  }

  function footItem(ly) {
    const node = el('div.lv-item.lv-foot');
    if (ly.songwriters?.length) {
      node.append(el('div.lv-foot-writers', tr('lyrics.writtenBy', { names: ly.songwriters.join(', ') })));
    }
    node.append(el('div.lv-foot-src', sourceText(ly)));
    if (ly.source?.attribution) node.append(el('div.lv-foot-attr', ly.source.attribution));
    return { kind: 'foot', el: node, start: Infinity, end: Infinity, state: '', d: NaN, y: 0, h: 0, ty: NaN, off: false, rank: 0, collapsed: false };
  }

  function sourceText(ly) {
    const parts = [syncLabel(ly.sync)];
    if (ly.source?.name) parts.push(ly.source.name);
    return parts.filter(Boolean).join(' · ');
  }

  function clear() {
    col.replaceChildren();
    items = [];
    timed = [];
    focus = -1;
    activeLines = [];
    activeGap = null;
    lastT = NaN;
    setDetached(false);
  }

  function buildSynced(ly) {
    const lines = ly.lines;
    const out = [];
    if (lines.length && lines[0].start >= INTRO_MIN) out.push(gapItem(0, lines[0].start, true));
    let maxEnd = -Infinity;
    lines.forEach((line, i) => {
      if (i > 0 && line.start - maxEnd >= GAP_MIN) out.push(gapItem(maxEnd, line.start, false));
      const it = lineItem(line, i);
      out.push(it);
      maxEnd = Math.max(maxEnd, it.end);
    });
    out.push(footItem(ly));
    items = out;
    timed = out.filter((it) => it.kind !== 'foot'); // already in start order
    out.forEach((it, i) => { it.index = i; });
    const frag = document.createDocumentFragment();
    for (const it of out) frag.append(it.el);
    col.append(frag);
  }

  function buildStatic(ly) {
    const sheet = el('div.lv-sheet');
    sheet.append(el('div.lv-sheet-label', el('span.lv-sheet-dot', { 'aria-hidden': 'true' }), tr('lyrics.unsynced')));
    for (const line of ly.lines) {
      const p = el('p.lv-sheet-line', line.text);
      if (line.alignEnd) p.classList.add('is-end');
      sheet.append(p);
      if (line.background?.text) sheet.append(el('p.lv-sheet-line.lv-sheet-bg', line.background.text));
      if (line.romanization) sheet.append(el('p.lv-sheet-sub.lv-rom', line.romanization));
      if (line.translation) sheet.append(el('p.lv-sheet-sub.lv-tr', line.translation));
    }
    const foot = footItem(ly).el;
    foot.classList.remove('lv-item');
    sheet.append(foot);
    col.append(sheet);
  }

  function buildSkeleton() {
    const sk = el('div.lv-skel', { 'aria-label': tr('lyrics.loading'), role: 'status' });
    sk.append(el('div.lv-skel-label', tr('lyrics.loading')));
    for (const w of [62, 78, 48, 70, 55]) sk.append(el('div.lv-skel-line', { style: { width: `${w}%` } }));
    col.append(sk);
  }

  function buildEmpty(kind) {
    const msg = tr(kind === 'error' ? 'lyrics.errorTitle' : 'lyrics.missingTitle');
    const sub = tr(kind === 'error' ? 'lyrics.errorSub' : 'lyrics.missingSub');
    col.append(el('div.lv-empty', { role: 'status' },
      el('div.lv-empty-mark', { 'aria-hidden': 'true' }, '♪'),
      el('div.lv-empty-title', msg),
      el('div.lv-empty-sub', sub)));
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  function setLyrics(next, { status: st } = {}) {
    st = st || (next ? 'ready' : 'idle');
    // Same content, new object (e.g. offset nudged): keep the DOM.
    if (st === 'ready' && next && lyrics && status === 'ready' && next.lines === lyrics.lines) {
      lyrics = next;
      lastT = NaN;
      updateBadge();
      return;
    }
    clear();
    status = st;
    lyrics = st === 'ready' ? next : null;
    root.dataset.status = st;
    if (st === 'ready' && lyrics?.lines?.length) {
      root.dataset.sync = lyrics.sync;
      if (lyrics.sync === 'none') { mode = 'static'; buildStatic(lyrics); }
      else { mode = 'synced'; buildSynced(lyrics); needMeasure = true; instant = true; }
    } else {
      delete root.dataset.sync;
      mode = 'empty';
      if (st === 'ready') { root.dataset.status = 'missing'; buildEmpty('missing'); }
      else if (st === 'loading') buildSkeleton();
      else if (st === 'missing' || st === 'error') buildEmpty(st);
    }
    root.classList.toggle('lv--synced', mode === 'synced');
    updateBadge();
  }

  function updateBadge() {
    if (lyrics && status === 'ready') {
      const attr = lyrics.source?.attribution;
      // attribution (e.g. mandatory provider credit) wins over the plain name
      badge.textContent = attr ? `${syncLabel(lyrics.sync)} · ${attr}` : sourceText(lyrics);
      badge.title = lyrics.source?.url || '';
      badge.classList.toggle('has-attr', !!attr);
      badge.hidden = false;
    } else {
      badge.textContent = '';
      badge.hidden = true;
    }
  }

  function setStageMode(on) {
    stage = !!on;
    root.classList.toggle('lv--stage', stage);
    needMeasure = true;
    instant = true;
  }

  function applyPrefs(p) {
    prefs = { ...prefs, ...(p || {}) };
    root.style.setProperty('--lyrics-scale', String(prefs.lyricsScale || 1));
    root.classList.toggle('lv--no-tr', !prefs.showTranslation);
    root.classList.toggle('lv--no-rom', !prefs.showRomanization);
    updateReduced();
    needMeasure = true;
  }

  const mq = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  function updateReduced() {
    const r = !!prefs.reduceMotion || prefersReducedMotion();
    if (r !== reduced) { reduced = r; instant = true; needLayout = true; }
    root.classList.toggle('lv--rm', reduced);
  }
  mq?.addEventListener?.('change', updateReduced);

  // ---------------------------------------------------------------------------
  // Measure + layout
  // ---------------------------------------------------------------------------

  function measure() {
    needMeasure = false;
    if (mode !== 'synced') return;
    viewH = root.clientHeight || innerHeight;
    // One batched read pass (writes happen later in layout()).
    for (const it of items) it.h = it.el.offsetHeight;
    needLayout = true;
    instant = true;
  }

  function anchorY() {
    const narrow = root.clientWidth < 640;
    return viewH * (stage ? 0.38 : narrow ? 0.3 : 0.34);
  }

  function computePositions() {
    let y = 0, rank = 0;
    for (const it of items) {
      it.collapsed = it.kind === 'gap' && it.index !== focus;
      it.y = y;
      it.rank = rank;
      if (!it.collapsed) { y += it.h; rank++; }
    }
    totalH = y;
  }

  function scrollPos() {
    if (detached) {
      return clamp(freeBase + freeDelta, -anchorY() + 40, Math.max(0, totalH - anchorY()));
    }
    const f = items[focus];
    return f ? f.y : 0;
  }

  function layout(animate) {
    needLayout = false;
    if (mode !== 'synced' || !items.length) return;
    computePositions();
    const base = anchorY() - scrollPos();
    const fr = items[focus]?.rank ?? 0;
    const lo = -viewH * 0.6, hi = viewH * 1.6;
    // Reduced motion: translate has no transition in CSS (lines cut, opacity fades)
    const doInstant = !animate;
    if (doInstant) root.classList.add('lv--instant');

    for (const it of items) {
      const ty = Math.round((base + it.y) * 10) / 10;
      const d = it.rank - fr;
      const inView = (y) => y + it.h > lo && y < hi;
      // keep an item rendered while it animates out of view
      const nowOff = !(inView(ty) || (!doInstant && Number.isFinite(it.ty) && inView(it.ty)));
      if (nowOff !== it.off) { it.off = nowOff; it.el.classList.toggle('is-off', nowOff); }
      const dd = clamp(d, -4, 6);
      if (dd !== it.d) { it.d = dd; it.el.dataset.d = String(dd); }
      it.el.classList.toggle('is-collapsed', !!it.collapsed);
      if (ty !== it.ty) {
        if (!doInstant && !detached && !reduced) {
          const delay = d <= 0 ? 0 : Math.min(d, MAX_STAGGER_LINES) * STAGGER;
          it.el.style.setProperty('--lv-delay', `${delay}ms`);
        } else {
          it.el.style.setProperty('--lv-delay', '0ms');
        }
        it.ty = ty;
        it.el.style.translate = `0 ${ty}px`;
      }
    }
    if (doInstant) {
      void root.offsetWidth; // flush with transitions disabled
      root.classList.remove('lv--instant');
    }
  }

  // ---------------------------------------------------------------------------
  // Timing
  // ---------------------------------------------------------------------------

  /** index in `timed` of the last item with start <= x, or -1 */
  function lastStarted(x) {
    let lo = 0, hi = timed.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (timed[mid].start <= x) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function activeAt(x, out) {
    out.length = 0;
    const ls = lastStarted(x);
    for (let i = ls; i >= 0 && i >= ls - 8; i--) {
      const it = timed[i];
      if (it.start <= x && x < it.end) out.push(it);
    }
    out.reverse();
    return out;
  }

  const tmpActive = [];
  function focusAt(x) {
    const act = activeAt(x, tmpActive);
    if (act.length) return act[0].index;
    const ls = lastStarted(x);
    if (ls < 0) return timed[0]?.index ?? 0;
    return timed[ls].index;
  }

  // ---------------------------------------------------------------------------
  // Frame
  // ---------------------------------------------------------------------------

  let raf = 0;
  const nowActive = [];

  function frame() {
    raf = requestAnimationFrame(frame);
    if (mode !== 'synced' || !lyrics) return;
    if (needMeasure) measure();

    const t = clock.now() + (Number(lyrics.offsetMs) || 0);
    if (t === lastT && !needLayout) return; // paused & nothing changed
    lastT = t;

    const nf = focusAt(t + LOOKAHEAD);
    if (nf !== focus || needLayout) {
      const animate = !instant && focus !== -1;
      focus = nf;
      layout(animate);
      instant = false;
    }

    // States (cheap arithmetic over all items; DOM writes only on change)
    activeAt(t, nowActive);
    for (const it of timed) {
      const st = t >= it.end ? 'past' : t >= it.start ? 'active' : 'future';
      if (st !== it.state) {
        const was = it.state;
        it.state = st;
        it.el.classList.toggle('is-active', st === 'active');
        it.el.classList.toggle('is-past', st === 'past');
        it.el.classList.toggle('is-future', st === 'future');
        if (was === 'active' && it.kind === 'line') resetLine(it);
        if (was === 'active' && it.kind === 'gap') resetGap(it);
      }
    }

    for (const it of nowActive) {
      if (it.kind === 'line') updateLine(it, t);
      else if (it.kind === 'gap') updateGap(it, t);
    }
  }

  function resetLine(it) {
    for (const u of it.units) {
      const s = u.el.style;
      s.removeProperty('--p'); s.removeProperty('--l'); s.removeProperty('--g');
      u.p = u.l = u.g = -1;
      if (u.glow) { u.glow = false; u.el.classList.remove('is-glow'); }
      if (u.chars) for (const c of u.chars) {
        c.el.style.removeProperty('--p'); c.el.style.removeProperty('--e');
        c.p = c.e = -1;
      }
    }
    if (it.cue) it.cue.style.removeProperty('--p');
  }

  function resetGap(it) {
    it.dots.style.removeProperty('scale');
    it.dots.style.removeProperty('opacity');
    for (const d of it.dotEls) d.style.removeProperty('--p');
    it.dp = [-1, -1, -1];
    it.lastSec = -1;
  }

  function updateLine(it, t) {
    for (const u of it.units) {
      const p = t <= u.start ? 0 : t >= u.end ? 1 : (t - u.start) / u.dur;
      if (Math.abs(p - u.p) > 0.0015 || (p !== u.p && (p === 0 || p === 1))) {
        u.p = p;
        if (!u.chars) u.el.style.setProperty('--p', p.toFixed(4));
      }
      const l = t <= u.start ? 0 : easeOut(clamp((t - u.start) / Math.max(420, u.dur), 0, 1));
      if (Math.abs(l - u.l) > 0.004 || (l !== u.l && (l === 0 || l === 1))) {
        u.l = l;
        u.el.style.setProperty('--l', l.toFixed(3));
      }
      // glow: swells while sung, then decays; long notes glow brighter
      let g = 0;
      if (t > u.start) {
        const peak = u.long ? 0.55 + 0.45 * u.amp : 0.5;
        g = t < u.end
          ? peak * Math.min(1, (t - u.start) / 220) * (u.long ? 0.55 + 0.45 * smooth(p) : 1)
          : peak * Math.exp(-(t - u.end) / (u.long ? 900 : 520));
        if (g < 0.02) g = 0;
      }
      if (Math.abs(g - u.g) > 0.01 || (g === 0 && u.g !== 0)) {
        u.g = g;
        const on = g > 0;
        if (on !== u.glow) { u.glow = on; u.el.classList.toggle('is-glow', on); }
        if (on) u.el.style.setProperty('--g', g.toFixed(3));
        else u.el.style.removeProperty('--g');
      }
      if (u.chars) {
        // Each letter wipes in turn and swells as the wipe passes, then the
        // whole word settles once the note is over.
        const relax = t > u.end ? smooth(clamp((t - u.end) / 650, 0, 1)) : 0;
        for (const c of u.chars) {
          const cp = clamp(p * c.n - c.k, 0, 1);
          if (Math.abs(cp - c.p) > 0.002 || (cp !== c.p && (cp === 0 || cp === 1))) {
            c.p = cp;
            c.el.style.setProperty('--p', cp.toFixed(4));
          }
          const e = smooth(clamp(p * c.n - c.k + 0.35, 0, 1)) * (1 - relax);
          if (Math.abs(e - c.e) > 0.004 || (e !== c.e && (e === 0 || e === 1))) {
            c.e = e;
            c.el.style.setProperty('--e', e.toFixed(3));
          }
        }
      }
    }
    if (it.cue) {
      const lp = clamp((t - it.start) / Math.max(1, it.end - it.start), 0, 1);
      it.cue.style.setProperty('--p', lp.toFixed(4));
    }
  }

  function updateGap(it, t) {
    const dur = Math.max(1, it.end - it.start);
    const p = clamp((t - it.start) / dur, 0, 1);
    for (let k = 0; k < 3; k++) {
      const dp = clamp(p * 3 - k, 0, 1);
      if (Math.abs(dp - it.dp[k]) > 0.003) {
        it.dp[k] = dp;
        it.dotEls[k].style.setProperty('--p', dp.toFixed(3));
      }
    }
    // breathe (clock-driven: freezes on pause), enter, and exit before the line
    const enter = smooth(clamp((t - it.start) / 500, 0, 1));
    const exit = smooth(clamp((it.end - t) / 650, 0, 1));
    const breath = reduced ? 1 : 1 + 0.085 * Math.sin(((t - it.start) / 2600) * Math.PI * 2 - Math.PI / 2) + 0.04 * p;
    const s = (0.55 + 0.45 * enter) * (0.2 + 0.8 * exit) * breath;
    it.dots.style.scale = s.toFixed(4);
    it.dots.style.opacity = (enter * exit).toFixed(3);
    const sec = Math.ceil((it.end - t) / 1000);
    if (sec !== it.lastSec) {
      it.lastSec = sec;
      it.label.textContent = `${tr(it.intro ? 'lyrics.intro' : 'lyrics.instrumental')} · ${sec}`;
    }
  }

  // ---------------------------------------------------------------------------
  // Interaction: manual scroll + click-to-seek
  // ---------------------------------------------------------------------------

  function setDetached(on) {
    clearTimeout(idleTimer);
    if (on === detached) return;
    detached = on;
    root.classList.toggle('lv--free', on);
    if (!on) { freeDelta = 0; needLayout = true; }
  }

  function nudge(dy) {
    if (mode !== 'synced') return;
    if (!detached) {
      freeBase = scrollPos();
      freeDelta = 0;
      setDetached(true);
    }
    freeDelta += dy;
    freeDelta = clamp(freeBase + freeDelta, -anchorY() + 40, Math.max(0, totalH - anchorY())) - freeBase;
    layout(true);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => setDetached(false), FOLLOW_IDLE);
  }

  function onWheel(e) {
    if (mode !== 'synced') return;
    const k = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? viewH : 1;
    nudge(e.deltaY * k);
  }

  let touchY = null;
  function onTouchStart(e) {
    if (mode !== 'synced' || e.touches.length !== 1) return;
    touchY = e.touches[0].clientY;
    dragMoved = 0;
  }
  function onTouchMove(e) {
    if (touchY == null) return;
    const y = e.touches[0].clientY;
    const dy = touchY - y;
    touchY = y;
    dragMoved += Math.abs(dy);
    if (dragMoved > 6) nudge(dy);
  }
  function onTouchEnd() { touchY = null; }

  function onClick(e) {
    if (mode !== 'synced' || dragMoved > 6) { dragMoved = 0; return; }
    const node = e.target.closest?.('.lv-line');
    if (!node || !root.contains(node)) return;
    const it = items.find((x) => x.el === node);
    if (!it?.line) return;
    setDetached(false);
    const positionMs = Math.max(0, it.line.start - (Number(lyrics?.offsetMs) || 0));
    bus.emit('seek', { positionMs });
  }

  ret.addEventListener('click', (e) => { e.stopPropagation(); setDetached(false); });
  root.addEventListener('wheel', onWheel, { passive: true });
  root.addEventListener('touchstart', onTouchStart, { passive: true });
  root.addEventListener('touchmove', onTouchMove, { passive: true });
  root.addEventListener('touchend', onTouchEnd, { passive: true });
  root.addEventListener('click', onClick);

  const offJump = clock.onJump?.(() => {
    instant = true;
    needLayout = true;
    lastT = NaN;
    setDetached(false);
  });

  const ro = new ResizeObserver(() => { needMeasure = true; });
  ro.observe(root);
  const onFonts = () => { needMeasure = true; lastT = NaN; };
  document.fonts?.ready?.then(onFonts);
  document.fonts?.addEventListener?.('loadingdone', onFonts);

  const offPrefs = store?.subscribe
    ? store.subscribe((s) => s.prefs, (p) => { applyPrefs(p); lastT = NaN; }, { immediate: true })
    : (applyPrefs(prefs), null);

  raf = requestAnimationFrame(frame);

  return {
    setLyrics,
    setStageMode,
    /** Force re-measure (e.g. after the container was shown/resized by CSS). */
    refresh() { needMeasure = true; lastT = NaN; },
    destroy() {
      cancelAnimationFrame(raf);
      clearTimeout(idleTimer);
      offJump?.();
      offPrefs?.();
      ro.disconnect();
      mq?.removeEventListener?.('change', updateReduced);
      document.fonts?.removeEventListener?.('loadingdone', onFonts);
      root.remove();
    },
  };
}

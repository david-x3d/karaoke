// Ambient album-art light field ("Cinematic stage").
//
// A tiny canvas (≈160px wide) is drawn at ~30fps and scaled up by the
// compositor, so the cost is independent of screen size (4K TVs included):
//   1. two slowly counter-rotating, heavily pre-blurred copies of the artwork
//   2. 5 soft radial "lights" in palette colors drifting on Lissajous paths
//   3. a dark veil so lyrics stay readable
// CSS adds a vignette and a static film-grain overlay (dithers banding).
// Drift eases to a stop when paused and the loop sleeps when idle / hidden.
//
// Also publishes --light-1/2/3, --accent, --accent-ink on <html> (smoothly
// transitioned via @property registrations in styles/lyrics.css).

import { DEFAULT_PALETTE, paletteFromUrl, mixRgb, toCss } from '../core/color.js';

const W = 160;               // internal canvas width (px)
const FRAME_MS = 1000 / 30;  // drift is slow; 30fps is plenty
const XFADE_MS = 1800;       // song-to-song crossfade

// Blob layout: base position (0..1), radius (× diagonal), drift amplitude,
// angular speeds (rad/s), phase, palette slot, alpha.
const BLOBS = [
  { x: 0.18, y: 0.22, r: 0.62, ax: 0.16, ay: 0.12, sx: 0.041, sy: 0.033, p: 0.0, c: 0, a: 0.55 },
  { x: 0.84, y: 0.30, r: 0.55, ax: 0.14, ay: 0.16, sx: 0.029, sy: 0.047, p: 1.7, c: 1, a: 0.5 },
  { x: 0.62, y: 0.86, r: 0.66, ax: 0.18, ay: 0.10, sx: 0.037, sy: 0.026, p: 3.1, c: 2, a: 0.48 },
  { x: 0.12, y: 0.88, r: 0.48, ax: 0.10, ay: 0.12, sx: 0.052, sy: 0.031, p: 4.4, c: 3, a: 0.4 },
  { x: 0.50, y: 0.45, r: 0.42, ax: 0.22, ay: 0.16, sx: 0.023, sy: 0.039, p: 2.2, c: 4, a: 0.32 },
];

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const perfNow = () => performance.now();

function blobColors(palette) {
  const [a, b, c] = palette.lights;
  return [a, b, c, mixRgb(a, palette.dominant, 0.45), mixRgb(b, c, 0.5)];
}

/**
 * Heavily blurred copy of the art (downsampling is the blur), upscaled into a
 * 64px canvas with a soft radial alpha falloff so rotating copies never show
 * hard square edges.
 */
function tinyArt(img) {
  if (!img) return null;
  try {
    const t = document.createElement('canvas');
    t.width = t.height = 12;
    const tc = t.getContext('2d');
    tc.imageSmoothingQuality = 'high';
    tc.drawImage(img, 0, 0, 12, 12);
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(t, 0, 0, 64, 64);
    ctx.globalCompositeOperation = 'destination-in';
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgb(0 0 0 / 1)');
    g.addColorStop(0.55, 'rgb(0 0 0 / 0.85)');
    g.addColorStop(1, 'rgb(0 0 0 / 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return c;
  } catch { return null; }
}

let grainUrl = null;
function grainDataUrl() {
  if (grainUrl) return grainUrl;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(128, 128);
  let seed = 1337;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const v = seed & 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  grainUrl = c.toDataURL('image/png');
  return grainUrl;
}

/**
 * @param {{ mount: HTMLElement }} opts
 */
export function createBackground({ mount }) {
  const root = document.createElement('div');
  root.className = 'amb';
  root.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  canvas.className = 'amb-canvas';
  const veil = document.createElement('div');
  veil.className = 'amb-veil';
  const grain = document.createElement('div');
  grain.className = 'amb-grain';
  try { grain.style.backgroundImage = `url(${grainDataUrl()})`; } catch { /* no canvas */ }
  root.append(canvas, veil, grain);
  mount.append(root);

  const ctx = canvas.getContext('2d', { alpha: false });
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  let from = { colors: blobColors(DEFAULT_PALETTE), art: null };
  let to = { colors: from.colors, art: null };
  let mixStart = -Infinity;
  let colors = from.colors;

  let playing = false;
  let speed = 0;          // current drift speed (eases toward target)
  let phase = 40;         // seconds of drift accumulated
  let raf = 0, lastTick = 0, lastDraw = 0;
  let token = 0;
  let abort = null;
  let destroyed = false;

  function resize() {
    const vw = Math.max(1, root.clientWidth || innerWidth);
    const vh = Math.max(1, root.clientHeight || innerHeight);
    const h = Math.round(Math.min(420, Math.max(60, (W * vh) / vw)));
    if (canvas.width !== W || canvas.height !== h) {
      canvas.width = W;
      canvas.height = h;
      draw(perfNow());
    }
  }

  function draw(now) {
    const w = canvas.width, h = canvas.height;
    const m = Math.min(1, (now - mixStart) / XFADE_MS);
    const k = ease(Math.max(0, m));
    colors = m >= 1 ? to.colors : to.colors.map((c, i) => mixRgb(from.colors[i], c, k));

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#060608';
    ctx.fillRect(0, 0, w, h);

    // 1) rotating artwork copies
    const t = phase;
    const cover = Math.hypot(w, h) * 1.5;
    const layers = [];
    if (from.art && m < 1) layers.push([from.art, 1 - k]);
    if (to.art) layers.push([to.art, m < 1 ? k : 1]);
    for (const [art, a] of layers) {
      ctx.save();
      ctx.translate(w * 0.5, h * 0.5);
      ctx.rotate(t * 0.035);
      ctx.globalAlpha = 0.5 * a;
      ctx.drawImage(art, -cover / 2, -cover / 2, cover, cover);
      ctx.restore();
      ctx.save();
      ctx.translate(w * (0.32 + 0.08 * Math.sin(t * 0.021)), h * (0.66 + 0.06 * Math.cos(t * 0.027)));
      ctx.rotate(-t * 0.05 + 1.3);
      ctx.globalAlpha = 0.38 * a;
      const s = cover * 0.7;
      ctx.drawImage(art, -s / 2, -s / 2, s, s);
      ctx.restore();
    }

    // 2) drifting lights
    ctx.globalCompositeOperation = 'screen';
    const diag = Math.hypot(w, h);
    for (const b of BLOBS) {
      const x = (b.x + b.ax * Math.sin(t * b.sx + b.p)) * w;
      const y = (b.y + b.ay * Math.cos(t * b.sy + b.p * 1.3)) * h;
      const r = b.r * diag * (0.9 + 0.1 * Math.sin(t * 0.06 + b.p));
      const [cr, cg, cb] = colors[b.c];
      const alpha = b.a * (to.art ? 0.7 : 0.9);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgb(${cr} ${cg} ${cb} / ${alpha})`);
      g.addColorStop(0.45, `rgb(${cr} ${cg} ${cb} / ${alpha * 0.42})`);
      g.addColorStop(1, `rgb(${cr} ${cg} ${cb} / 0)`);
      ctx.globalAlpha = 1;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }

    // 3) dark veil (keeps lyrics readable no matter how bright the art)
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgb(6 6 8 / 0.48)';
    ctx.fillRect(0, 0, w, h);
  }

  function tick(now) {
    raf = 0;
    if (destroyed || document.hidden) return;
    const dt = Math.min(0.1, (now - lastTick) / 1000);
    lastTick = now;
    const target = playing && !reduce.matches ? 1 : 0;
    speed += (target - speed) * Math.min(1, dt * 1.6);
    if (Math.abs(target - speed) < 0.002) speed = target;
    phase += dt * speed;

    const fading = now - mixStart < XFADE_MS + 50;
    if (now - lastDraw >= FRAME_MS - 2) {
      lastDraw = now;
      draw(now);
    }
    if (speed > 0 || fading) raf = requestAnimationFrame(tick);
  }

  function wake() {
    if (raf || destroyed || document.hidden) return;
    lastTick = perfNow();
    raf = requestAnimationFrame(tick);
  }

  function setVars(palette) {
    const s = document.documentElement.style;
    s.setProperty('--light-1', toCss(palette.lights[0]));
    s.setProperty('--light-2', toCss(palette.lights[1]));
    s.setProperty('--light-3', toCss(palette.lights[2]));
    s.setProperty('--accent', toCss(palette.accent));
    s.setProperty('--accent-ink', toCss(palette.accentInk));
  }

  function apply(palette, img) {
    from = { colors: colors.slice(), art: to.art };
    to = { colors: blobColors(palette), art: tinyArt(img) };
    mixStart = perfNow();
    setVars(palette);
    wake();
  }

  const onVis = () => { if (!document.hidden) wake(); };
  document.addEventListener('visibilitychange', onVis);
  const ro = new ResizeObserver(resize);
  ro.observe(root);
  resize();
  draw(perfNow());

  return {
    /** @param {string|null} url album art (https://i.scdn.co/..., blob:, data:) */
    async setArtwork(url) {
      const my = ++token;
      abort?.abort();
      if (!url) { apply(DEFAULT_PALETTE, null); return; }
      abort = new AbortController();
      try {
        const { img, palette } = await paletteFromUrl(url, { signal: abort.signal });
        if (my !== token || destroyed) return;
        apply(palette, img);
      } catch {
        /* aborted: a newer artwork superseded this one */
      }
    },
    /** Drift only while music plays (eases to a stop). */
    setPlaying(v) {
      playing = !!v;
      wake();
    },
    /** Current palette colors (for debugging / other modules). */
    get colors() { return colors.map((c) => c.slice()); },
    destroy() {
      destroyed = true;
      token++;
      abort?.abort();
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      root.remove();
    },
  };
}

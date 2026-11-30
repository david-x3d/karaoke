// Album-art palette extraction.
//
// Pipeline: downscale the image on a small canvas → k-means in OKLab
// (perceptual space, deterministic seeding) → rank clusters by
// population × chroma → normalize to "light" colors that glow nicely on the
// near-black stage, plus a readable accent.
//
// Pure helpers (paletteFromPixels, OKLab conversions, contrast) have no DOM
// dependency and can be unit-tested in node.

/** @typedef {[number, number, number]} RGB  0..255 sRGB */

/**
 * @typedef {Object} Palette
 * @property {RGB[]} lights      3 vivid-but-tasteful light colors (for the ambient field)
 * @property {RGB}   accent      interactive accent, >= 4.5:1 contrast on the stage
 * @property {RGB}   accentInk   text color on top of the accent
 * @property {RGB}   dominant    most populous color (unmodified)
 * @property {RGB[]} swatches    all clusters, most populous first (unmodified)
 * @property {boolean} mono      the artwork is (nearly) grayscale
 * @property {boolean} fallback  true when this is the default palette
 */

const STAGE = [6, 6, 8];

/** Default palette mirrors styles/tokens.css. */
export const DEFAULT_PALETTE = Object.freeze({
  lights: [[255, 79, 123], [123, 92, 255], [25, 195, 176]],
  accent: [255, 79, 123],
  accentInk: [11, 11, 15],
  dominant: [40, 30, 60],
  swatches: [],
  mono: false,
  fallback: true,
});

// ---------------------------------------------------------------------------
// Color math
// ---------------------------------------------------------------------------

const toLin = (c) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLin = (c) => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return v * 255;
};

// Lookup table: sRGB byte -> linear
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) LIN[i] = toLin(i);

/** @param {RGB} rgb @returns {[number, number, number]} OKLab [L, a, b] */
export function rgbToOklab([r, g, b]) {
  return linToOklab(LIN[r | 0] ?? toLin(r), LIN[g | 0] ?? toLin(g), LIN[b | 0] ?? toLin(b));
}

function linToOklab(r, g, b) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab -> linear sRGB (may be out of gamut) */
function oklabToLin([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (lin) => lin.every((c) => c >= -1e-4 && c <= 1 + 1e-4);

/** OKLCH -> sRGB bytes, reducing chroma until in gamut. */
export function oklchToRgb(L, C, h) {
  let c = C;
  for (let i = 0; i < 24; i++) {
    const lin = oklabToLin([L, c * Math.cos(h), c * Math.sin(h)]);
    if (inGamut(lin) || c < 0.002) {
      return /** @type {RGB} */ (lin.map((v) => Math.round(Math.min(255, Math.max(0, fromLin(Math.min(1, Math.max(0, v))))))));
    }
    c *= 0.88;
  }
  const lin = oklabToLin([L, 0, 0]);
  return /** @type {RGB} */ (lin.map((v) => Math.round(fromLin(Math.min(1, Math.max(0, v))))));
}

/** @returns {{L:number, C:number, h:number}} */
export function rgbToOklch(rgb) {
  const [L, a, b] = rgbToOklab(rgb);
  return { L, C: Math.hypot(a, b), h: Math.atan2(b, a) };
}

export function relativeLuminance([r, g, b]) {
  return 0.2126 * LIN[r | 0] + 0.7152 * LIN[g | 0] + 0.0722 * LIN[b | 0];
}

export function contrastRatio(a, b) {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export const toCss = ([r, g, b], alpha) =>
  alpha == null ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${alpha})`;

export const toHex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

/** Lerp two RGB colors in OKLab (perceptually smooth crossfades). */
export function mixRgb(a, b, t) {
  const A = rgbToOklab(a), B = rgbToOklab(b);
  const lin = oklabToLin([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]);
  return /** @type {RGB} */ (lin.map((v) => Math.round(fromLin(Math.min(1, Math.max(0, v))))));
}

// ---------------------------------------------------------------------------
// Palette extraction
// ---------------------------------------------------------------------------

/** Tiny deterministic PRNG so the same art always yields the same palette. */
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Compute a palette from raw RGBA pixels (e.g. ImageData.data).
 * @param {Uint8ClampedArray|number[]} data RGBA bytes
 * @param {{k?: number, iterations?: number}} [opts]
 * @returns {Palette}
 */
export function paletteFromPixels(data, { k = 6, iterations = 10 } = {}) {
  // Collect OKLab points (skip transparent pixels).
  const pts = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    pts.push(linToOklab(LIN[data[i]], LIN[data[i + 1]], LIN[data[i + 2]]));
  }
  if (pts.length < 8) return DEFAULT_PALETTE;
  k = Math.min(k, pts.length);

  // k-means++ seeding with a deterministic PRNG.
  const rand = mulberry32(pts.length * 2654435761);
  const cents = [pts[Math.floor(rand() * pts.length)].slice()];
  const d2 = new Float64Array(pts.length).fill(Infinity);
  while (cents.length < k) {
    const c = cents[cents.length - 1];
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
      if (d < d2[i]) d2[i] = d;
      sum += d2[i];
    }
    if (sum === 0) break;
    let r = rand() * sum, idx = 0;
    for (; idx < pts.length - 1; idx++) { r -= d2[idx]; if (r <= 0) break; }
    cents.push(pts[idx].slice());
  }

  const assign = new Int32Array(pts.length);
  const counts = new Float64Array(cents.length);
  for (let it = 0; it < iterations; it++) {
    const sums = cents.map(() => [0, 0, 0]);
    counts.fill(0);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      let best = 0, bd = Infinity;
      for (let j = 0; j < cents.length; j++) {
        const c = cents[j];
        const d = (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;
        if (d < bd) { bd = d; best = j; }
      }
      assign[i] = best;
      counts[best]++;
      sums[best][0] += p[0]; sums[best][1] += p[1]; sums[best][2] += p[2];
    }
    for (let j = 0; j < cents.length; j++) {
      if (counts[j]) cents[j] = [sums[j][0] / counts[j], sums[j][1] / counts[j], sums[j][2] / counts[j]];
    }
  }

  const total = pts.length;
  const clusters = cents
    .map((c, j) => {
      const C = Math.hypot(c[1], c[2]);
      return { lab: c, L: c[0], C, h: Math.atan2(c[2], c[1]), weight: counts[j] / total };
    })
    .filter((c) => c.weight > 0.005)
    .sort((a, b) => b.weight - a.weight);

  const toRgb = (c) => {
    const lin = oklabToLin(c.lab);
    return /** @type {RGB} */ (lin.map((v) => Math.round(fromLin(Math.min(1, Math.max(0, v))))));
  };

  const avgChroma = clusters.reduce((s, c) => s + c.C * c.weight, 0);
  const mono = avgChroma < 0.025 && clusters.every((c) => c.C < 0.06);

  // Rank for "light": population matters, but vivid mid-lightness colors win.
  const score = (c) => {
    const lightOk = c.L < 0.12 ? 0.15 : c.L > 0.96 ? 0.35 : 1;
    return Math.sqrt(c.weight) * (c.C + 0.015) * lightOk;
  };
  const ranked = [...clusters].sort((a, b) => score(b) - score(a));

  // Pick up to 3 perceptually distinct clusters.
  const picked = [];
  for (const c of ranked) {
    if (picked.every((p) => hueDist(p, c) > 0.45 || Math.abs(p.L - c.L) > 0.22)) picked.push(c);
    if (picked.length === 3) break;
  }
  // Synthesize harmonious companions if the art has fewer distinct colors.
  while (picked.length < 3) {
    const base = picked[0] || ranked[0];
    const n = picked.length;
    const rot = n === 1 ? 0.7 : -0.7; // ~40° hue rotations (analogous)
    picked.push({ L: base.L, C: base.C * 0.9, h: base.h + rot, weight: 0, lab: null });
  }

  const lights = picked.map((c, i) => {
    // Lights glow on black: medium-high lightness, keep chroma tasteful.
    const L = mono ? clamp(c.L * 0.5 + 0.2, 0.34, 0.52) - i * 0.04 : clamp(c.L * 0.6 + 0.3, 0.52, 0.76) - i * 0.03;
    const C = mono ? Math.min(c.C, 0.025) : clamp(c.C * 1.25, 0.08, 0.2);
    return oklchToRgb(L, C, c.h);
  });

  // Accent: the most vivid pick, made readable on the stage.
  const a = picked[0];
  const accent = readableOn(STAGE, a.L, mono ? Math.min(a.C, 0.02) : clamp(a.C * 1.15, 0.09, 0.19), a.h, 6);

  return {
    lights,
    accent,
    accentInk: [11, 11, 15],
    dominant: toRgb(clusters[0]),
    swatches: clusters.map(toRgb),
    mono,
    fallback: false,
  };
}

function hueDist(a, b) {
  if (a.C < 0.03 || b.C < 0.03) return Math.abs(a.C - b.C) > 0.05 ? 1 : 0;
  let d = Math.abs(a.h - b.h) % (Math.PI * 2);
  return d > Math.PI ? Math.PI * 2 - d : d;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Raise OKLCH lightness until the color reaches `ratio` contrast on `bg`. */
export function readableOn(bg, L, C, h, ratio = 4.5) {
  let l = Math.max(L, 0.62);
  let rgb = oklchToRgb(l, C, h);
  while (contrastRatio(rgb, bg) < ratio && l < 0.99) {
    l += 0.02;
    rgb = oklchToRgb(l, C, h);
  }
  return rgb;
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

/**
 * Load an image. Tries CORS first (needed to read pixels); if the server
 * rejects CORS, retries without it so the image can still be *displayed*
 * (resolves with `tainted: true`; palette extraction will then fall back).
 * i.scdn.co sends `Access-Control-Allow-Origin: *`, blob:/data: URLs are fine.
 * @returns {Promise<{img: HTMLImageElement, tainted: boolean}>}
 */
export function loadImage(url, { signal } = {}) {
  const attempt = (cors) => new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    if (cors && !/^(blob|data):/.test(url)) img.crossOrigin = 'anonymous';
    const abort = () => { img.src = ''; reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', abort, { once: true });
    img.onload = () => { signal?.removeEventListener('abort', abort); resolve(img); };
    img.onerror = () => { signal?.removeEventListener('abort', abort); reject(new Error('image load failed')); };
    img.src = url;
  });
  return attempt(true)
    .then((img) => ({ img, tainted: false }))
    .catch((e) => {
      if (e?.name === 'AbortError' || /^(blob|data):/.test(url)) throw e;
      return attempt(false).then((img) => ({ img, tainted: true }));
    });
}

/**
 * Extract a palette from an image element / bitmap / canvas.
 * Never throws: returns DEFAULT_PALETTE when pixels can't be read (tainted).
 * @param {CanvasImageSource} source
 * @returns {Palette}
 */
export function extractPalette(source, { size = 48 } = {}) {
  try {
    const w = source.naturalWidth || source.width;
    const h = source.naturalHeight || source.height;
    if (!w || !h) return DEFAULT_PALETTE;
    const scale = size / Math.max(w, h);
    const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(cw, ch)
      : Object.assign(document.createElement('canvas'), { width: cw, height: ch });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(source, 0, 0, cw, ch);
    return paletteFromPixels(ctx.getImageData(0, 0, cw, ch).data);
  } catch {
    return DEFAULT_PALETTE; // SecurityError (tainted canvas) or no canvas support
  }
}

/** Convenience: url -> { palette, img|null } (never rejects except on abort). */
export async function paletteFromUrl(url, opts = {}) {
  try {
    const { img, tainted } = await loadImage(url, opts);
    return { img, palette: tainted ? DEFAULT_PALETTE : extractPalette(img) };
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    return { img: null, palette: DEFAULT_PALETTE };
  }
}

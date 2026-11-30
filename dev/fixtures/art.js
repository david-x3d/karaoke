// Dev fixture: procedurally generated "album covers" as blob: URLs
// (exercises the same-origin blob path of background.js / color.js).

const cache = new Map();

const PRESETS = {
  1: { // Ember: magenta → orange sunset, lantern dots
    bg: ['#2a0a2e', '#8a1f4f', '#ff7a3d'],
    dots: ['#ffd27a', '#ff9a4a', '#ff5f7e'],
  },
  2: { // Tide: deep blue → teal
    bg: ['#04121f', '#0e4d6e', '#2fd1c1'],
    dots: ['#bff6ff', '#5ec8ff', '#7b8cff'],
  },
  3: { // Mono: grayscale photo-ish
    bg: ['#0c0c0c', '#4a4a4a', '#cfcfcf'],
    dots: ['#ffffff', '#9a9a9a', '#e0e0e0'],
  },
};

export async function makeArt(n = 1) {
  if (cache.has(n)) return cache.get(n);
  const p = PRESETS[n] || PRESETS[1];
  const c = document.createElement('canvas');
  c.width = c.height = 600;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 600);
  g.addColorStop(0, p.bg[0]); g.addColorStop(0.55, p.bg[1]); g.addColorStop(1, p.bg[2]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 600, 600);
  let seed = n * 977;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 26; i++) {
    const x = rnd() * 600, y = 80 + rnd() * 420, r = 8 + rnd() * 46;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    const col = p.dots[i % p.dots.length];
    rg.addColorStop(0, col); rg.addColorStop(0.6, col + 'aa'); rg.addColorStop(1, col + '00');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = 'rgb(0 0 0 / 0.35)';
  ctx.fillRect(0, 520, 600, 80);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const url = URL.createObjectURL(blob);
  cache.set(n, url);
  return url;
}

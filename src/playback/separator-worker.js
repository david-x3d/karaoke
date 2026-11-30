// Web Worker: vocal stem separation with HT-Demucs (Meta AI, MIT) running in
// onnxruntime-web (WebGPU when available, WebAssembly otherwise).
//
// Protocol (main → worker):
//   { type: 'separate', id, left: Float32Array, right: Float32Array, model, ortUrl }
//     left/right: 44.1 kHz stereo PCM of the whole song
//   { type: 'cancel', id }
// Worker → main:
//   { type: 'progress', id, phase: 'download'|'init'|'separate', progress: 0..1, loaded?, total?, backend? }
//   { type: 'done', id, left: Float32Array, right: Float32Array, backend }   vocals stem
//   { type: 'error', id, message }
//
// The model (HT-Demucs v4, 4 stems: drums, bass, other, vocals) takes fixed
// 7.8 s windows. Long songs are cut into windows overlapping by a quarter and
// cross-faded (trapezoid weights, normalized), exactly like demucs' apply_model.

const SEG = 343980;                 // model window (samples @ 44.1 kHz)
const OVERLAP = Math.round(SEG / 4);
const HOP = SEG - OVERLAP;
const VOCALS = 3;                   // stem order: drums, bass, other, vocals
const MODEL_CACHE = 'karaoke-models-v1';

let ort = null;
let session = null;
let backend = null;
let modelBytes = null;              // kept only while on WebGPU (for a WASM fallback)
const cancelled = new Set();

// Jobs run strictly one after another (never two session.run() in flight).
let busy = Promise.resolve();
/** Error the main thread translates (see separator.js). */
const coded = (reason, extra) => Object.assign(new Error(reason), { reason, ...extra });

self.onmessage = ({ data }) => {
  if (data.type === 'cancel') { cancelled.add(data.id); return; }
  if (data.type !== 'separate') return;
  busy = busy.then(() => handle(data));
};

async function handle(data) {
  const { id } = data;
  try {
    const out = await separate(data);
    if (!out) return; // cancelled
    self.postMessage({ type: 'done', id, left: out.left, right: out.right, backend }, [out.left.buffer, out.right.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String(err?.message || err), reason: err?.reason, status: err?.status });
  } finally {
    cancelled.delete(id);
  }
}

const progress = (id, phase, value, extra = {}) =>
  self.postMessage({ type: 'progress', id, phase, progress: value, backend, ...extra });

async function fetchModel(id, model) {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch { /* no Cache API (e.g. private mode) */ }
  const hit = cache && await cache.match(model.url).catch(() => null);
  if (hit) return new Uint8Array(await hit.arrayBuffer());

  const res = await fetch(model.url);
  if (!res.ok || !res.body) throw coded('downloadFailed', { status: res.status });
  const total = Number(res.headers.get('content-length')) || model.bytes || 0;
  const bytes = new Uint8Array(total || model.bytes);
  const reader = res.body.getReader();
  let loaded = 0;
  let lastTick = 0;
  let buf = bytes;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > buf.length) { // unknown/short length: grow
      const bigger = new Uint8Array(Math.max(buf.length * 1.5, loaded + value.length));
      bigger.set(buf.subarray(0, loaded));
      buf = bigger;
    }
    buf.set(value, loaded);
    loaded += value.length;
    const now = performance.now();
    if (now - lastTick > 150) { lastTick = now; progress(id, 'download', total ? loaded / total : 0, { loaded, total }); }
  }
  const data = buf.subarray(0, loaded);
  if (cache) await cache.put(model.url, new Response(data, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
  return data;
}

async function gpuUsable() {
  try {
    if (!self.navigator?.gpu) return false;
    return !!(await navigator.gpu.requestAdapter());
  } catch { return false; }
}

async function ensureSession(id, model, ortUrl) {
  if (session) return session;
  if (!ort) {
    ort = await import(ortUrl);
    ort.env.wasm.numThreads = 1; // no SharedArrayBuffer without cross-origin isolation
  }
  const bytes = await fetchModel(id, model);
  progress(id, 'init', 0);
  const tries = (await gpuUsable()) ? ['webgpu', 'wasm'] : ['wasm'];
  let lastErr = null;
  for (const ep of tries) {
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' });
      backend = ep;
      modelBytes = ep === 'webgpu' ? bytes : null;
      return session;
    } catch (err) { lastErr = err; }
  }
  throw lastErr || coded('noBackend');
}

async function runWindow(input) {
  const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 2, SEG]) };
  try {
    const out = await session.run(feeds);
    return out[session.outputNames[0]];
  } catch (err) {
    if (backend !== 'webgpu') throw err;
    // GPU lost / out of memory: fall back to WebAssembly for the rest.
    if (!modelBytes) throw err;
    session = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    backend = 'wasm';
    modelBytes = null;
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 2, SEG]) });
    return out[session.outputNames[0]];
  }
}

function weights() {
  const w = new Float32Array(SEG);
  for (let i = 0; i < SEG; i++) w[i] = Math.min(1, (i + 1) / OVERLAP, (SEG - i) / OVERLAP);
  return w;
}

async function separate({ id, left, right, model, ortUrl }) {
  await ensureSession(id, model, ortUrl);
  const n = left.length;
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  const wsum = new Float32Array(n);
  const w = weights();
  const input = new Float32Array(2 * SEG);
  const windows = Math.max(1, Math.ceil(Math.max(0, n - SEG) / HOP) + 1);
  progress(id, 'separate', 0);
  for (let k = 0; k < windows; k++) {
    if (cancelled.has(id)) return null;
    const start = k * HOP;
    const len = Math.min(SEG, n - start);
    input.fill(0);
    input.set(left.subarray(start, start + len), 0);
    input.set(right.subarray(start, start + len), SEG);
    const t = await runWindow(input);
    const d = t.data;
    const base = VOCALS * 2 * SEG;
    for (let i = 0; i < len; i++) {
      // First/last window: full weight at the song's edges.
      const wi = (k === 0 && i < OVERLAP) || (k === windows - 1 && i >= len - OVERLAP) ? 1 : w[i];
      outL[start + i] += d[base + i] * wi;
      outR[start + i] += d[base + SEG + i] * wi;
      wsum[start + i] += wi;
    }
    t.dispose?.();
    progress(id, 'separate', (k + 1) / windows);
  }
  for (let i = 0; i < n; i++) {
    const s = wsum[i] || 1;
    outL[i] /= s;
    outR[i] /= s;
  }
  return { left: outL, right: outR };
}

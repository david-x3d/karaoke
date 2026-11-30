// Vocal stem separation service (main thread side). Decodes a local audio file
// at 44.1 kHz, runs HT-Demucs in a Web Worker (separator-worker.js) and caches
// the vocal stem in IndexedDB, so every file is separated only once.
import { idb } from '../core/persist.js';
import { t } from '../core/i18n.js';

export const SAMPLE_RATE = 44100;

/** HT-Demucs v4 (Meta AI, MIT). ONNX export by StemSplit (MIT), constant-folded
 *  fp16 build for onnxruntime-web by Reigningwet (MIT). Runs on WebGPU and WASM. */
export const MODEL = {
  url: 'https://huggingface.co/Reigningwet/wet-stems-hd/resolve/main/htdemucs-wet.onnx',
  bytes: 173753840,
  sizeLabel: '174 MB',
  name: 'HT-Demucs v4',
  license: 'MIT',
};
// Pinned, >2 weeks old. The WebGPU bundle also contains the WASM backend.
const ORT_URL = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.webgpu.bundle.min.mjs';

const STEM_TTL = 60 * 24 * 3600e3;
const stemKey = (trackKey) => `stems:v1:${trackKey}`;

/** Decode an audio file to 44.1 kHz stereo. */
export async function decodeFile(file) {
  const bytes = await file.arrayBuffer();
  const Ctx = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const ctx = new Ctx(2, 1, SAMPLE_RATE);
  const buf = await ctx.decodeAudioData(bytes);
  if (buf.numberOfChannels >= 2) return buf;
  // Mono → stereo
  const st = new AudioBuffer({ numberOfChannels: 2, length: buf.length, sampleRate: buf.sampleRate });
  st.copyToChannel(buf.getChannelData(0), 0);
  st.copyToChannel(buf.getChannelData(0), 1);
  return st;
}

const toI16 = (f) => {
  const o = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) { const v = f[i]; o[i] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767); }
  return o;
};
const toF32 = (i16) => {
  const o = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) o[i] = i16[i] / 32767;
  return o;
};

/** Cached vocal stem for a track, or null. @returns {Promise<{left:Float32Array,right:Float32Array}|null>} */
export async function getCachedVocals(trackKey) {
  const v = await idb.get(stemKey(trackKey));
  if (!v?.l || !v?.r) return null;
  return { left: toF32(new Int16Array(v.l)), right: toF32(new Int16Array(v.r)) };
}

async function cacheVocals(trackKey, left, right) {
  // 16-bit is transparent for a stem that's only ever subtracted from the mix.
  await idb.set(stemKey(trackKey), { sr: SAMPLE_RATE, l: toI16(left).buffer, r: toI16(right).buffer }, STEM_TTL);
}

export async function hasModelCached() {
  try { return !!(await (await caches.open('karaoke-models-v1')).match(MODEL.url)); } catch { return false; }
}

// ---- Worker job queue (one model instance, one job at a time) -------------
let worker = null;
let seq = 0;
const jobs = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./separator-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const job = jobs.get(data.id);
    if (!job) return;
    if (data.type === 'progress') job.onProgress?.(data);
    else if (data.type === 'done') { jobs.delete(data.id); job.resolve({ left: data.left, right: data.right, backend: data.backend }); }
    else if (data.type === 'error') {
      jobs.delete(data.id);
      // The worker sends codes for its own failures; the text is resolved here.
      job.reject(new Error(data.reason ? t(`separator.${data.reason}`, data) : data.message));
    }
  };
  worker.onerror = (e) => {
    for (const [id, job] of jobs) { jobs.delete(id); job.reject(new Error(e.message || t('separator.workerError'))); }
    worker?.terminate();
    worker = null;
  };
  return worker;
}

let chain = Promise.resolve();

/**
 * Separate the vocals of `audio` (44.1 kHz AudioBuffer). Jobs run one after another.
 * @param {string} trackKey
 * @param {AudioBuffer} audio
 * @param {{ onProgress?: (p:{phase:string, progress:number, loaded?:number, total?:number, backend?:string}) => void, signal?: AbortSignal }} [opts]
 * @returns {Promise<{left:Float32Array, right:Float32Array, backend:string}>}
 */
export function separateVocals(trackKey, audio, { onProgress, signal } = {}) {
  const run = async () => {
    if (signal?.aborted) throw new DOMException(t('separator.aborted'), 'AbortError');
    const cached = await getCachedVocals(trackKey);
    if (cached) return { ...cached, backend: 'cache' };
    const id = ++seq;
    const w = getWorker();
    const result = await new Promise((resolve, reject) => {
      jobs.set(id, { resolve, reject, onProgress });
      signal?.addEventListener('abort', () => {
        w.postMessage({ type: 'cancel', id });
        jobs.delete(id);
        reject(new DOMException(t('separator.aborted'), 'AbortError'));
      }, { once: true });
      // Copies (not transfers): the AudioBuffer keeps playing on the main thread.
      w.postMessage({
        type: 'separate', id, model: MODEL, ortUrl: ORT_URL,
        left: audio.getChannelData(0).slice(), right: audio.getChannelData(1).slice(),
      });
    });
    await cacheVocals(trackKey, result.left, result.right).catch(() => {});
    return result;
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

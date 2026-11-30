// Global event bus.
const handlers = new Map();

export const bus = {
  on(name, fn) {
    if (!handlers.has(name)) handlers.set(name, new Set());
    handlers.get(name).add(fn);
    return () => handlers.get(name)?.delete(fn);
  },
  once(name, fn) {
    const off = bus.on(name, (p) => { off(); fn(p); });
    return off;
  },
  emit(name, payload) {
    for (const fn of [...(handlers.get(name) || [])]) {
      try { fn(payload); } catch (e) { console.error(`[bus] ${name} handler failed`, e); }
    }
  },
};

/** Minimal emitter mixin for classes (players etc.). */
export class Emitter {
  #h = new Map();
  on(name, fn) {
    if (!this.#h.has(name)) this.#h.set(name, new Set());
    this.#h.get(name).add(fn);
    return () => this.#h.get(name)?.delete(fn);
  }
  emit(name, payload) {
    for (const fn of [...(this.#h.get(name) || [])]) {
      try { fn(payload); } catch (e) { console.error(`[emitter] ${name}`, e); }
    }
  }
}

// A fixed pool of compute threads behind one interface: run(job, start, count) -> {pixels, ms}.
// `spawn()` returns an object with postMessage/onmessage/terminate (a Web Worker in the browser,
// a wrapped worker_threads Worker in Node).
export class ThreadPool {
  constructor(size, spawn) {
    this.size = size;
    this.idle = [];
    this.waiting = [];
    this.pending = new Map();
    this.nextId = 1;
    this.workers = [];
    for (let i = 0; i < size; i++) {
      const w = spawn(i);
      w.onmessage = ev => this.#onDone(w, ev.data ?? ev);
      this.workers.push(w);
      this.idle.push(w);
    }
  }

  run(job, start, count) {
    return new Promise((resolve, reject) => {
      const msg = { id: this.nextId++, job, start, count };
      this.pending.set(msg.id, { resolve, reject });
      const w = this.idle.pop();
      if (w) w.postMessage(msg);
      else this.waiting.push(msg);
    });
  }

  #onDone(w, data) {
    const p = this.pending.get(data.id);
    this.pending.delete(data.id);
    const next = this.waiting.shift();
    if (next) w.postMessage(next);
    else this.idle.push(w);
    if (!p) return;
    if (data.error) p.reject(new Error(data.error));
    else p.resolve({ pixels: new Uint8Array(data.pixels.buffer ?? data.pixels, data.pixels.byteOffset ?? 0,
                                            data.pixels.byteLength), ms: data.ms });
  }

  terminate() {
    for (const w of this.workers) w.terminate();
    this.workers = []; this.idle = []; this.waiting = [];
    this.pending.clear();
  }
}

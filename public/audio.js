// Plays voice clips one after another as they arrive. Pause, resume and stop
// act at once. Works on iPhone Safari once unlock() runs inside a tap.
export class Player {
  constructor(onChange) {
    this.ctx = null; this.queue = []; this.src = null; this.paused = false; this.onChange = onChange || (() => {});
    this.current = null; this.gen = 0;
  }
  unlock() {
    if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === 'suspended' && !this.paused) this.ctx.resume();
    // A silent buffer so iOS treats audio as user-started.
    const b = this.ctx.createBuffer(1, 1, 22050); const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(this.ctx.destination); s.start(0);
  }
  get active() { return !!this.src || this.queue.length > 0; }
  async add(b64, text) {
    if (!this.ctx) this.unlock();
    const gen = this.gen;
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const buf = await this.ctx.decodeAudioData(bytes.buffer);
    if (gen !== this.gen) return; // stopped while decoding
    this.queue.push({ buf, text });
    if (!this.src) this.next();
    this.onChange();
  }
  next() {
    const item = this.queue.shift();
    if (!item) { this.src = null; this.current = null; this.onChange(); return; }
    const s = this.ctx.createBufferSource();
    s.buffer = item.buf; s.connect(this.ctx.destination);
    s.onended = () => { if (this.src === s) { this.src = null; this.next(); } };
    this.src = s; this.current = item.text;
    if (this.firstPlayAt == null) this.firstPlayAt = performance.now();
    s.start(0);
    this.onChange();
  }
  pause() { if (this.ctx && this.active) { this.paused = true; this.ctx.suspend(); this.onChange(); } }
  resume() { if (this.ctx) { this.paused = false; this.ctx.resume(); this.onChange(); } }
  stop() {
    const t = performance.now();
    this.gen++;
    this.queue = [];
    if (this.src) { this.src.onended = null; try { this.src.stop(); } catch {} this.src = null; }
    this.current = null;
    if (this.paused) { this.paused = false; this.ctx?.resume(); }
    this.lastStopMs = performance.now() - t;
    this.onChange();
  }
}

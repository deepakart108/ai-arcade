// Local, opt-in microphone capture. PCM 16k mono WAV for whisper.cpp.
export const canRecord = () => !!(globalThis.isSecureContext && navigator.mediaDevices?.getUserMedia && (window.AudioContext || window.webkitAudioContext));
export function toWav(samples, sourceRate, targetRate = 16000) {
  if (!samples.length || sourceRate <= 0) throw new Error('No recording captured');
  const count = Math.max(1, Math.floor(samples.length * targetRate / sourceRate));
  const buf = new ArrayBuffer(44 + count * 2), v = new DataView(buf);
  const ascii = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF'); v.setUint32(4, 36 + count * 2, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, targetRate, true);
  v.setUint32(28, targetRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ascii(36, 'data'); v.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const at = i * sourceRate / targetRate, a = Math.floor(at), b = Math.min(a + 1, samples.length - 1);
    const x = Math.max(-1, Math.min(1, samples[a] + (samples[b] - samples[a]) * (at - a)));
    v.setInt16(44 + i * 2, Math.round(x * (x < 0 ? 32768 : 32767)), true);
  }
  return new Uint8Array(buf);
}
export function encodeBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(binary);
}
export class MicRecorder {
  constructor() { this.cancelled = false; this.chunks = []; this.count = 0; }
  async start() {
    if (!canRecord()) throw new Error('Live microphone needs a secure browser connection. Use keyboard dictation instead.');
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    try {
      await this.ctx.resume();
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (this.cancelled) { this.cleanup(); throw new Error('Recording cancelled'); }
      this.rate = this.ctx.sampleRate;
      this.cap = Math.ceil(this.rate * 45);
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
      this.silent = this.ctx.createGain(); this.silent.gain.value = 0;
      this.processor.onaudioprocess = (e) => {
        if (this.cancelled || this.count >= this.cap) return;
        const a = e.inputBuffer.getChannelData(0);
        const c = new Float32Array(a.subarray(0, Math.min(a.length, this.cap - this.count)));
        this.chunks.push(c); this.count += c.length;
      };
      this.source.connect(this.processor); this.processor.connect(this.silent); this.silent.connect(this.ctx.destination);
      await this.ctx.resume();
    } catch (e) { this.cleanup(); throw e; }
  }
  cleanup() {
    this.stream?.getTracks().forEach((t) => t.stop());
    for (const n of [this.source, this.processor, this.silent]) { try { n?.disconnect(); } catch {} }
    if (this.processor) this.processor.onaudioprocess = null;
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(() => {});
  }
  cancel() { this.cancelled = true; this.cleanup(); this.chunks = []; this.count = 0; }
  stop() {
    this.cleanup();
    if (!this.count || this.count < this.rate / 4) throw new Error('Speak for at least a moment before stopping.');
    const all = new Float32Array(this.count); let i = 0;
    for (const c of this.chunks) { all.set(c, i); i += c.length; }
    this.chunks = [];
    return encodeBase64(toWav(all, this.rate));
  }
}

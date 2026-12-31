// Kokoro voice provider (local, via kokoro-js + onnxruntime on this Mac).
// Another voice engine only needs voices() and synthesize(text, voice, speed).
import path from 'node:path';

let ttsPromise = null;
let status = 'idle';
let lastError = '';

const MODEL = process.env.KOKORO_MODEL || 'onnx-community/Kokoro-82M-v1.0-ONNX';
const DTYPE = process.env.KOKORO_DTYPE || 'fp32';
const THREADS = Number(process.env.KOKORO_THREADS || 4);

export function voiceStatus() { return { status, error: lastError, model: MODEL, dtype: DTYPE }; }

export async function load(cacheDir) {
  if (!ttsPromise) {
    status = 'loading';
    ttsPromise = (async () => {
      const tf = await import('@huggingface/transformers');
      if (cacheDir) tf.env.cacheDir = cacheDir;
      const { KokoroTTS } = await import('kokoro-js');
      // Built by hand (instead of KokoroTTS.from_pretrained) so the voice uses a
      // few CPU threads without busy-waiting: the language model's token loop
      // also needs the CPU, and it slowed to half speed when the voice took all cores.
      const session_options = {
        intraOpNumThreads: THREADS,
        interOpNumThreads: 1,
        extra: { session: { intra_op: { allow_spinning: '0' }, inter_op: { allow_spinning: '0' } } },
      };
      const [model, tokenizer] = await Promise.all([
        tf.StyleTextToSpeech2Model.from_pretrained(MODEL, { dtype: DTYPE, device: 'cpu', session_options }),
        tf.AutoTokenizer.from_pretrained(MODEL),
      ]);
      const t = new KokoroTTS(model, tokenizer);
      status = 'ready';
      return t;
    })().catch((e) => { status = 'error'; lastError = String(e.message || e); ttsPromise = null; throw e; });
  }
  return ttsPromise;
}

const LANG = { a: 'American English', b: 'British English' };

export async function voices(cacheDir) {
  const t = await load(cacheDir);
  return Object.entries(t.voices)
    .filter(([id]) => /^[ab][fm]_/.test(id)) // kokoro-js speaks English voices only
    .map(([id, v]) => ({
      id,
      label: `${v.name} · ${v.gender === 'Female' ? 'female' : 'male'} · ${LANG[id[0]]}`,
      grade: v.overallGrade || '',
    }))
    .sort((a, b) => (a.grade || 'Z').localeCompare(b.grade || 'Z') || a.id.localeCompare(b.id));
}

// Returns a 16-bit PCM WAV buffer.
export async function synthesize(text, voice = 'af_heart', speed = 1, cacheDir) {
  const t = await load(cacheDir);
  const audio = await t.generate(text, { voice, speed });
  return wav16(audio.audio, audio.sampling_rate);
}

function wav16(f32, rate) {
  const n = f32.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, f32[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

// Text cleanup for speech. mode: 'all' | 'skip_actions' | 'quotes_only'
export function speakable(text, mode = 'all') {
  let t = text;
  if (mode === 'quotes_only') {
    const q = t.match(/["“][^"”]+["”]/g);
    t = q ? q.join(' ') : '';
  } else if (mode === 'skip_actions') {
    t = t.replace(/\*[^*]+\*/g, ' ');
  }
  t = t.replace(/[*_#`~>|]/g, '').replace(/\[(.*?)\]\(.*?\)/g, '$1').replace(/https?:\/\/\S+/g, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}

// Splits streamed text into speakable pieces as soon as each is complete.
export class Chunker {
  constructor() { this.buf = ''; this.first = true; }
  push(text) {
    this.buf += text;
    const out = [];
    for (;;) {
      const piece = this.next();
      if (!piece) break;
      out.push(piece);
    }
    return out;
  }
  next() {
    const b = this.buf;
    // Sentence end: . ! ? … followed by space/quote, or a newline.
    const re = /([.!?…]+["'”’)\]*]*\s+|\n+)/g;
    let m;
    let cut = -1;
    while ((m = re.exec(b))) {
      const end = m.index + m[0].length;
      if (end >= (this.first ? 12 : 25)) { cut = end; break; }
    }
    // First piece: allow an earlier clause break so voice starts sooner.
    if (cut < 0 && this.first && b.length > 60) {
      const c = b.slice(30).search(/[,;:—–]\s/);
      if (c >= 0) cut = 30 + c + 2;
    }
    if (cut < 0 && b.length > 260) {
      const sp = b.lastIndexOf(' ', 220);
      cut = sp > 60 ? sp + 1 : 220;
    }
    if (cut < 0) return null;
    this.buf = b.slice(cut);
    this.first = false;
    return b.slice(0, cut);
  }
  flush() { const r = this.buf; this.buf = ''; return r.trim() ? [r] : []; }
}

export const defaultCacheDir = (root) => path.join(root, 'models');

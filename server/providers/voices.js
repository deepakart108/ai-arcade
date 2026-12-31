// Voice library: one list over every local voice engine. Voice ids are
// "<engine>:<voice>"; an id with no prefix is a Kokoro voice (older data).
// To add an engine: give it voices() and synthesize(text, voice, speed, signal)
// returning a WAV buffer, and add it to ENGINES.
import * as kokoro from './kokoro.js';
import * as macos from './macos.js';

export { speakable, Chunker } from './kokoro.js';
const kokoroEnabled = process.env.APC_ENABLE_KOKORO === '1';
export const load = (cacheDir) => kokoroEnabled ? kokoro.load(cacheDir) : Promise.resolve(null);

const ENGINES = {
  kokoro: {
    label: 'Kokoro',
    async voices(cacheDir) {
      const t = await kokoro.load(cacheDir);
      return Object.entries(t.voices)
        .filter(([id]) => /^[ab][fm]_/.test(id)) // kokoro-js speaks English voices only
        .map(([id, v]) => ({
          id: 'kokoro:' + id, engine: 'Kokoro', name: v.name,
          gender: v.gender === 'Female' ? 'female' : 'male',
          language: id[0] === 'a' ? 'American English' : 'British English', english: true,
          grade: v.overallGrade || '',
        }))
        .sort((a, b) => (a.grade || 'Z').localeCompare(b.grade || 'Z') || a.name.localeCompare(b.name));
    },
    synthesize: (text, v, speed, cacheDir) => kokoroEnabled ? kokoro.synthesize(text, v, speed, cacheDir) : Promise.reject(new Error('Enable Kokoro locally with APC_ENABLE_KOKORO=1')),
    status: () => kokoroEnabled ? kokoro.voiceStatus() : ({ status: 'disabled', label: 'Kokoro' }),
  },
  mac: {
    label: 'macOS',
    voices: () => macos.voices(),
    synthesize: (text, v, speed, _c, signal) => macos.synthesize(text, v, speed, signal),
    status: () => ({ status: macos.available ? 'ready' : 'unavailable' }),
  },
};

export function parseId(id) {
  const s = String(id || '');
  const i = s.indexOf(':');
  if (i > 0 && ENGINES[s.slice(0, i)]) return { engine: s.slice(0, i), voice: s.slice(i + 1) };
  return { engine: 'kokoro', voice: s || 'af_heart' };
}
export const normalizeId = (id) => (id === 'none' || !id ? id : (({ engine, voice }) => `${engine}:${voice}`)(parseId(id)));

export async function voices(cacheDir) {
  const out = [];
  for (const [key, e] of Object.entries(ENGINES)) {
    if (key === 'kokoro' && !kokoroEnabled) continue;
    try { out.push(...(await e.voices(cacheDir))); } catch { /* engine not ready; listed by status */ }
  }
  return out;
}

export function voiceStatus() {
  return Object.fromEntries(Object.entries(ENGINES).map(([k, e]) => [k, { label: e.label, ...e.status() }]));
}

export function synthesize(text, id, speed = 1, cacheDir, signal) {
  const { engine, voice } = parseId(id);
  return ENGINES[engine].synthesize(text, voice, speed, cacheDir, signal);
}

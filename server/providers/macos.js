// macOS system voices through the built-in `say` command. Runs on this Mac only;
// nothing is downloaded or sent anywhere. Voices are whatever is installed in
// System Settings > Accessibility > Spoken Content.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// Sound-effect voices that make poor characters.
const NOVELTY = new Set(['Albert', 'Bad News', 'Bahh', 'Bells', 'Boing', 'Bubbles', 'Cellos', 'Good News', 'Jester', 'Organ', 'Superstar', 'Trinoids', 'Whisper', 'Wobble', 'Zarvox', 'Junior', 'Ralph', 'Fred', 'Kathy']);
const lang = new Intl.DisplayNames(['en'], { type: 'language' });
let cache = null;

export const available = process.platform === 'darwin';

export function voices() {
  if (!available) return Promise.resolve([]);
  if (cache) return Promise.resolve(cache);
  return new Promise((resolve) => {
    execFile('say', ['-v', '?'], { timeout: 5000 }, (err, out) => {
      if (err) return resolve([]);
      const seen = new Set();
      const list = [];
      for (const line of out.split('\n')) {
        const m = line.match(/^(.+?)\s+([a-z]{2,3}_[A-Z0-9]{2,4})\s+#/);
        if (!m) continue;
        const name = m[1].trim();
        const base = name.replace(/\s*\(.*\)$/, '');
        if (NOVELTY.has(base) || seen.has(name)) continue;
        seen.add(name);
        const locale = m[2].replace('_', '-');
        let language = locale;
        try { language = lang.of(locale); } catch {}
        list.push({ id: 'mac:' + name, engine: 'macOS', name: base, language, locale, english: locale.startsWith('en') });
      }
      cache = list;
      resolve(list);
    });
  });
}

// Returns a 16-bit PCM WAV buffer. speed 1 is about 185 words per minute.
export function synthesize(text, name, speed = 1, signal) {
  const out = path.join(os.tmpdir(), `apc-say-${crypto.randomBytes(6).toString('hex')}.wav`);
  return new Promise((resolve, reject) => {
    const rate = String(Math.round(185 * Math.min(2, Math.max(0.5, speed))));
    const p = spawn('say', ['-v', name, '-r', rate, '-o', out, '--data-format=LEI16@24000'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let errText = '';
    p.stderr.on('data', (d) => (errText += d));
    const onAbort = () => p.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    p.on('error', reject);
    p.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      try {
        if (code !== 0) throw new Error(errText.trim() || `say exited ${code}`);
        resolve(fs.readFileSync(out));
      } catch (e) { reject(e); } finally { fs.rm(out, () => {}); }
    });
    p.stdin.end(text); // text goes in on stdin, never on the command line
  });
}

// Speech to text with whisper.cpp on this Mac (whisper-cli from Homebrew).
// The browser sends a 16 kHz mono WAV; nothing leaves the Mac.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const BIN_CANDIDATES = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'];

export function find(root, configured) {
  const bin = process.env.APC_WHISPER_BIN || BIN_CANDIDATES.find((p) => fs.existsSync(p)) || null;
  const models = [
    process.env.APC_WHISPER_MODEL, configured,
    path.join(root, 'models', 'ggml-base.en.bin'),
  ].filter(Boolean);
  const model = models.find((p) => fs.existsSync(p)) || null;
  return { bin, model, available: !!(bin && model) };
}

export function transcribe(wav, { bin, model }, signal) {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    return Promise.reject(new Error('Expected a WAV recording'));
  }
  const file = path.join(os.tmpdir(), `apc-stt-${crypto.randomBytes(6).toString('hex')}.wav`);
  fs.writeFileSync(file, wav, { mode: 0o600 });
  return new Promise((resolve, reject) => {
    const p = execFile(bin, ['-m', model, '-f', file, '-nt', '-np', '-l', 'en', '-t', '4'], { timeout: 60000, maxBuffer: 1 << 20 }, (err, out) => {
      fs.rm(file, () => {});
      if (err) return reject(new Error(signal?.aborted ? 'Cancelled' : 'Speech recognition failed'));
      // whisper marks silence and noise like [BLANK_AUDIO] or (wind blowing)
      const text = out.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
      resolve(text);
    });
    signal?.addEventListener('abort', () => p.kill(), { once: true });
  });
}

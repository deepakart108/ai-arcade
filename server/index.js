// AI Personality Console: small local server. No framework; Node 22+ only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { getDb, getSetting, setSetting, backupDb } from './db.js';
import { Auth } from './auth.js';
import { normalizeRelationshipProfile } from '../public/relationship-profile.js';
import * as llm from './providers/ollama.js';
import * as voice from './providers/voices.js';
import * as stt from './providers/whisper.js';
import { normalizeCard, readPngCard, isPng, writePngCard, solidPng, toV2 } from './cards.js';
import { buildMessages, planWindow, windowPressure } from './context.js';
import { summarizeIfNeeded, cancelBackground, finishBackground } from './memory.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.resolve(process.env.APC_DATA || path.join(ROOT, 'data'));
const HOST = process.env.APC_HOST || '127.0.0.1';
// Passwordless access is safe only while the listener is strictly loopback.
const REQUIRE_PASSCODE = process.env.APC_REQUIRE_PASSCODE === '1';
if (!['127.0.0.1', '::1'].includes(HOST)) {
  throw new Error('AI Arcade must bind to loopback. Remote exposure is not supported in this public edition.');
}
const PORT = Number(process.env.APC_PORT || 8020);
const PUBLIC = path.join(ROOT, 'public');
const PLAYER_DIR = path.join(DATA, 'player');
const PLAYER_FILE = path.join(PLAYER_DIR, 'profile.json');
const PLAYER_PORTRAIT = path.join(PLAYER_DIR, 'portrait.png');
const cleanPlayer = (v) => ({
  name:String(v?.name||'').trim().slice(0,100),
  role:String(v?.role||'').trim().slice(0,200),
  bio:String(v?.bio||'').trim().slice(0,1600),
  shared:v?.shared===true,
  source:String(v?.source||'').slice(0,300),
});
function readPlayer() {
  try { const p = cleanPlayer(JSON.parse(fs.readFileSync(PLAYER_FILE,'utf8'))); return p.name ? p : null; } catch {return null;}
}
function playerPublic() {
  const p=readPlayer();
  return p ? {...p,avatar:fs.existsSync(PLAYER_PORTRAIT)?'/api/player/portrait?v='+Math.round(fs.statSync(PLAYER_PORTRAIT).mtimeMs):null} : null;
}
const MODELS_DIR = path.resolve(process.env.APC_MODEL_CACHE || path.join(DATA, 'models'));
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });

const auth = new Auth(DATA);
const PROFILES = ['general', 'sandbox'];
const LOG_FILE = path.join(DATA, 'server.log');
const log = (m) => { const line = `${new Date().toISOString()} ${m}`; console.log(line); fs.appendFile(LOG_FILE, line + '\n', () => {}); };

const CONFIG_FILE = path.join(DATA, 'config.json');
// Card libraries: folders the console may read cards from (never writes to them).
const DEFAULT_CONFIG = { libraries: { general: [], sandbox: [] }, allowedHosts: [] };
const fileConfig = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {};
const config = { ...DEFAULT_CONFIG, ...fileConfig };
const extraAllowedHosts = (process.env.APC_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
if (!fileConfig.libraries) {
  // Older config files listed plain SillyTavern folders; keep them and add the defaults.
  config.libraries = JSON.parse(JSON.stringify(DEFAULT_CONFIG.libraries));
  for (const prof of Object.keys(fileConfig.sillytavern || {})) {
    for (const dir of fileConfig.sillytavern[prof]) {
      if (!config.libraries[prof]?.some((l) => l.dir === dir)) (config.libraries[prof] ||= []).push({ label: 'SillyTavern', dir });
    }
  }
  delete config.sillytavern;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

function listLibraries(profile) {
  const out = [];
  (config.libraries[profile] || []).forEach((lib, li) => {
    if (!lib?.dir || !fs.existsSync(lib.dir)) return;
    let manifest = null;
    try { manifest = JSON.parse(fs.readFileSync(path.join(lib.dir, 'manifest.json'), 'utf8')); } catch {}
    const sums = new Map((manifest?.cards || []).map((c) => [String(c.card_sha256 || '').toLowerCase(), c.name]));
    // Cards sit either directly in the folder (SillyTavern) or one per sub-folder (cards/<Name>/character-card.png).
    const candidates = [];
    const scan = (dir, rel) => {
      for (const f of fs.readdirSync(dir)) if (/\.(png|json)$/i.test(f) && f !== 'manifest.json') candidates.push(path.join(rel, f));
    };
    scan(lib.dir, '');
    for (const sub of ['', 'cards']) {
      const base = path.join(lib.dir, sub);
      if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) continue;
      for (const d of fs.readdirSync(base)) {
        const full = path.join(base, d);
        if (d === 'private-history' || !fs.statSync(full).isDirectory()) continue;
        for (const f of fs.readdirSync(full)) if (/^character-card\.(png|json)$/i.test(f)) candidates.push(path.join(sub, d, f));
      }
    }
    // One entry per card: prefer the PNG (it carries the portrait) over a JSON beside it.
    const byStem = new Map();
    for (const rel of candidates) {
      const stem = rel.replace(/\.(png|json)$/i, '');
      if (!byStem.has(stem) || /\.png$/i.test(rel)) byStem.set(stem, rel);
    }
    for (const rel of byStem.values()) {
      const file = path.join(lib.dir, rel);
      let name = path.basename(rel) .startsWith('character-card') ? path.basename(path.dirname(rel)) : path.basename(rel).replace(/\.(png|json)$/i, '');
      let verified = false;
      try {
        const buf = fs.readFileSync(file);
        const raw = isPng(buf) ? readPngCard(buf) : JSON.parse(buf.toString('utf8'));
        name = normalizeCard(raw).name.slice(0, 80); // throws if it is not a card
        if (sums.size) verified = sums.has(crypto.createHash('sha256').update(buf).digest('hex'));
      } catch { continue; } // not a character card
      out.push({ id: `${li}:${rel}`, name, label: lib.label || 'Folder', file, verified, source: lib.label === 'SillyTavern' || /SillyTavern/.test(lib.label || '') ? 'sillytavern' : 'export' });
    }
  });
  return out;
}

const DEFAULT_SETTINGS = {
  userName: 'User',
  defaultModel: process.env.APC_DEFAULT_MODEL || '',
  defaultVoice: 'none',
  numCtx: 8192,
  maxReply: 400,
  windowMax: 40,
  memoryBudget: 400,
  temperature: 0.8,
  keepAlive: '30m',
  speechMode: 'all',
  speechSpeed: 1,
  speakByDefault: false,
};
const STT = stt.find(ROOT, config.stt?.model);
const PREVIEW_TEXT = 'Hello. This is how I sound when we talk. Shall we begin?';
const previewCache = new Map();
const settingsFor = (db) => ({ ...DEFAULT_SETTINGS, ...getSetting(db, 'settings', {}) });

// ---------- helpers ----------
const uid = () => crypto.randomBytes(9).toString('base64url');
const now = () => Date.now();
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readBody(req, limit = 30 * 1024 * 1024) {
  const chunks = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw new HttpError(413, 'Too large'); chunks.push(c); }
  if (!n) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'Bad JSON'); }
}

function cookies(req) {
  const out = {};
  for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return out;
}
const setCookie = (req, res, token) => res.setHeader('Set-Cookie', `apc=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 86400}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
// Local = from this Mac directly (a request relayed by a proxy such as Tailscale Serve doesn't count).
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !Object.keys(req.headers).some(k => k === 'forwarded' || k.startsWith('x-forwarded-'));

function hostAllowed(req) {
  const h = (req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (['localhost', '127.0.0.1', '::1'].includes(h)) return true;
  return REQUIRE_PASSCODE && [...config.allowedHosts.map((x) => x.toLowerCase()), ...extraAllowedHosts].includes(h);
}

const characterRow = (db, id) => db.prepare('SELECT * FROM characters WHERE id = ?').get(id);
const cardOf = (row, db) => (row ? { ...JSON.parse(row.card), world: row.world || '', relationship_mode: path.basename(db.dir) === 'sandbox' } : null);

function publicCharacter(row) {
  const c = JSON.parse(row.card);
  return {
    id: row.id, name: row.name, voice: row.voice, model: row.model, world: row.world || '',
    avatar: row.avatar ? `/api/avatar/${row.avatar}` : null,
    // Cards written in bracket formats ([Name's Personality= ...]) read badly as a
    // tagline; fall back to the scenario or creator notes in plain words.
    tagline: ([c.description, c.scenario, c.creator_notes, c.personality].find((t) => t && !/^\s*[[{(]/.test(t)) || '')
      .replace(/\{\{char\}\}/gi, row.name).replace(/\{\{user\}\}/gi, 'you').replace(/\s+/g, ' ').trim().slice(0, 140),
    tags: c.tags || [], source: row.source, updated_at: row.updated_at,
    relationshipConfigured: !!normalizeRelationshipProfile(c.relationship_profile), relationshipArchetype: normalizeRelationshipProfile(c.relationship_profile)?.archetype || null,
  };
}

// A linked profile copy is separate: no transcripts, summaries, learned memories,
 // or world-level lore cross the profile boundary. Existing names are reused without editing.
function findSandboxCopy(db, row) {
  return db.prepare('SELECT id, name FROM characters WHERE source = ? OR lower(name) = lower(?) ORDER BY (source = ?) DESC, updated_at DESC LIMIT 1')
    .get('profile-copy:general:' + row.id, row.name, 'profile-copy:general:' + row.id);
}

function saveCharacter(db, card, { source, originalFile, avatarBuf, avatarExt, voiceId, model, id }) {
  id = id || uid();
  let avatar = null;
  if (avatarBuf) {
    avatar = `${id}-${now()}.${avatarExt || 'png'}`;
    fs.writeFileSync(path.join(db.dir, 'avatars', avatar), avatarBuf);
  }
  db.prepare(`INSERT INTO characters(id, name, card, avatar, voice, model, world, source, original_file, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, card.name, JSON.stringify({ ...card, lore: undefined, world: undefined }), avatar, voiceId || null, model || null, card.world || null, source || 'created', originalFile || null, now(), now());
  const ins = db.prepare('INSERT INTO lore(scope, keys, content, enabled, constant) VALUES (?, ?, ?, ?, ?)');
  for (const e of card.lore || []) ins.run(`char:${id}`, e.keys.join(', '), e.content, e.enabled ? 1 : 0, e.constant ? 1 : 0);
  return id;
}

function importBuffer(db, filename, buf, source = 'import') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safe = path.basename(filename || 'card').replace(/[^\w.\- ]/g, '_').slice(0, 120);
  const orig = `${stamp}-${safe}`;
  fs.writeFileSync(path.join(db.dir, 'originals', orig), buf); // keep the original, untouched
  let raw;
  let avatarBuf = null;
  if (isPng(buf)) { raw = readPngCard(buf); avatarBuf = buf; }
  else {
    const text = buf.toString('utf8');
    try { raw = JSON.parse(text); }
    catch { throw new HttpError(422, 'Plain text: use "Describe a character" to turn it into a card.'); }
  }
  const card = normalizeCard(raw);
  const prefs = raw?.data?.extensions?.ai_personality_console;
  return saveCharacter(db, card, { source, originalFile: orig, avatarBuf, voiceId: typeof prefs?.voice === 'string' ? prefs.voice.slice(0, 200) : null, model: typeof prefs?.model === 'string' ? prefs.model.slice(0, 200) : null });
}

// ---------- generation state ----------
const active = new Map(); // profile -> { controller, chatId }

function stopActive(profile) {
  const a = active.get(profile);
  if (a) { a.controller.abort(); active.delete(profile); return true; }
  return false;
}

const metrics = [];
function recordMetric(m) { metrics.push(m); if (metrics.length > 200) metrics.shift(); fs.appendFile(path.join(DATA, 'metrics.jsonl'), JSON.stringify(m) + '\n', () => {}); }

function modelFor(db, chat, row) {
  const s = settingsFor(db);
  return chat.model || row?.model || s.defaultModel;
}

async function warm(db, chatId) {
  const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat) return;
  const row = chat.character_id ? characterRow(db, chat.character_id) : null;
  const s = settingsFor(db);
  const model = modelFor(db, chat, row);
  if (!model) return;
  const { prefix } = buildMessages({ db, chat, card: cardOf(row, db), player: readPlayer(), userName: s.userName, userText: '', settings: s, mode: 'warm' });
  const controller = new AbortController();
  const t0 = now();
  const promise = (async () => {
    try {
      for await (const _ of llm.chatStream({ model, messages: prefix, keepAlive: s.keepAlive, signal: controller.signal, options: { num_ctx: s.numCtx, num_predict: 1 } })) { /* drain */ }
      log(`warm ${model} chat ${chatId} in ${now() - t0} ms`);
    } catch (e) { if (e.name !== 'AbortError') log('warm failed: ' + e.message); }
    finally { if (warming?.controller === controller) warming = null; }
  })();
  warming = { controller, chatId, model, promise };
  return promise;
}
let warming = null;
// A warm-up for the same chat and model is finished rather than thrown away:
// it is loading exactly what the next reply needs.
async function settleWarm(chatId, model) {
  if (!warming) return;
  if (warming.chatId === chatId && warming.model === model) { await warming.promise; return; }
  warming.controller.abort(); warming = null;
}
const cancelWarm = () => { if (warming) { warming.controller.abort(); warming = null; } };

async function afterTurn(db, chatId) {
  try {
    let chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
    const row = chat.character_id ? characterRow(db, chat.character_id) : null;
    const card = cardOf(row, db);
    const s = settingsFor(db);
    // The window start only moves once the dropped block is summarised (see memory.js).
    const ns = planWindow({ db, chat, card, player: readPlayer(), userName: s.userName, settings: s });
    const changed = await summarizeIfNeeded({ db, chat, card, model: modelFor(db, chat, row), settings: s, log, upto: ns || chat.window_start });
    if (changed) await warm(db, chatId); // read the new start now, not when the user is waiting
  } catch (e) { log('afterTurn: ' + e.message); }
}

async function handleSend(req, res, db, profile, chatId, body) {
  const text = String(body.text || '').slice(0, 20000).trim();
  if (!text) throw new HttpError(400, 'Empty message');
  let chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  if (!chat) throw new HttpError(404, 'No such chat');
  stopActive(profile);
  const row = chat.character_id ? characterRow(db, chat.character_id) : null;
  const card = cardOf(row, db);
  const player = readPlayer();
  const s = settingsFor(db);
  if (windowPressure({ db, chat, card, player, userName: s.userName, settings: s }) >= 0.9) {
    if (await finishBackground(chatId)) chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId);
  } else cancelBackground();
  const model = modelFor(db, chat, row);
  if (!model) throw new HttpError(400, 'Pick a model first');
  await settleWarm(chatId, model);
  const voiceId = chat.voice || row?.voice || s.defaultVoice;
  const speak = body.speak !== false && !!(body.speak ?? s.speakByDefault) && voiceId !== 'none';

  const built = buildMessages({ db, chat, card, player, userName: s.userName, userText: text, settings: s });
  if (built.newWindowStart) db.prepare('UPDATE chats SET window_start = ? WHERE id = ?').run(built.newWindowStart, chatId);
  const userMsgId = Number(db.prepare('INSERT INTO messages(chat_id, role, content, created_at) VALUES (?, ?, ?, ?)').run(chatId, 'user', text, now()).lastInsertRowid);
  db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(now(), chatId);

  const controller = new AbortController();
  active.set(profile, { controller, chatId });
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  const send = (o) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(o) + '\n'); };
  send({ t: 'start', userMsgId, model, voice: speak ? voiceId : null, promptTokensEst: built.promptTokensEst });

  const t0 = performance.now();
  let tFirstToken = null;
  let tFirstAudio = null;
  let tAbort = null;
  let full = '';
  let stats = null;
  let aborted = false;
  let textError = false;
  res.on('close', () => { if (!res.writableEnded) { aborted = true; tAbort = performance.now(); controller.abort(); } });

  // Voice: synthesise sentence by sentence while the text is still streaming.
  const chunker = new voice.Chunker();
  const queue = [];
  let wake = null;
  let textDone = false;
  let audioIndex = 0;
  const ttsLoop = (async () => {
    if (!speak) return;
    for (;;) {
      if (controller.signal.aborted) return;
      if (!queue.length) {
        if (textDone) return;
        await new Promise((r) => (wake = r));
        continue;
      }
      const piece = voice.speakable(queue.shift(), s.speechMode);
      if (!piece) continue;
      try {
        const wav = await voice.synthesize(piece, voiceId, s.speechSpeed, MODELS_DIR, controller.signal);
        if (controller.signal.aborted) return;
        if (tFirstAudio == null) tFirstAudio = performance.now();
        send({ t: 'audio', i: audioIndex++, text: piece, wav: wav.toString('base64') });
      } catch (e) { send({ t: 'voice_error', error: String(e.message || e) }); return; }
    }
  })();
  const pushPieces = (arr) => { if (speak && arr.length) { queue.push(...arr); wake?.(); } };

  try {
    for await (const ev of llm.chatStream({
      model, messages: built.messages, keepAlive: s.keepAlive, signal: controller.signal,
      options: { num_ctx: s.numCtx, num_predict: s.maxReply, temperature: s.temperature },
    })) {
      if (ev.delta) {
        if (tFirstToken == null) { tFirstToken = performance.now(); if (!full) ev.delta = ev.delta.replace(/^\s+/, ''); }
        full += ev.delta;
        send({ t: 'd', v: ev.delta });
        pushPieces(chunker.push(ev.delta));
      }
      if (ev.done) stats = ev.stats;
    }
  } catch (e) {
    if (e.name !== 'AbortError' && !aborted) { textError = true; send({ t: 'error', error: e.message }); log('generation error: ' + e.message); }
  }
  const tTextEnd = performance.now();
  let truncated = false;
  if (stats?.done_reason === 'length') {
    // Cut back to the last finished sentence instead of stopping mid-word.
    const m = full.match(/^[\s\S]*[.!?…]["'”’)\]*]*(?=\s|$)/);
    if (m && m[0].length > full.length * 0.5) { full = m[0]; truncated = true; }
  }
  if (!aborted) pushPieces(chunker.flush());
  textDone = true;
  wake?.();
  const metric = {
    at: new Date().toISOString(), profile, model, speak, aborted, truncated,
    ttft_s: tFirstToken ? +((tFirstToken - t0) / 1000).toFixed(2) : null,
    text_s: +((tTextEnd - t0) / 1000).toFixed(2),
    first_audio_s: null, total_s: null,
    prompt_tokens: stats?.prompt_tokens, prompt_eval_s: stats ? +stats.prompt_s.toFixed(2) : null,
    load_s: stats ? +stats.load_s.toFixed(2) : null,
    gen_tokens: stats?.gen_tokens, gen_tok_s: stats && stats.gen_s ? +(stats.gen_tokens / stats.gen_s).toFixed(1) : null,
    interrupt_ms: tAbort ? +(tTextEnd - tAbort).toFixed(0) : null,
  };
  let assistantId = null;
  if (full.trim()) {
    assistantId = Number(db.prepare('INSERT INTO messages(chat_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(chatId, 'assistant', full.trim(), JSON.stringify({ model, aborted, truncated, ttft_s: metric.ttft_s }), now()).lastInsertRowid);
  }
  send({ t: 'text_done', assistantId, text: full.trim(), truncated, stats: metric });
  // Summaries and pre-reading start now, while you read or listen; the voice
  // keeps going on the CPU while the model works on the GPU.
  if (!aborted && !textError) setTimeout(() => afterTurn(db, chatId), 50);
  if (!aborted) await ttsLoop; // on a stop, don't wait for a clip that is mid-synthesis
  metric.first_audio_s = tFirstAudio ? +((tFirstAudio - t0) / 1000).toFixed(2) : null;
  metric.total_s = +((performance.now() - t0) / 1000).toFixed(2);
  recordMetric(metric);
  send({ t: 'end', stats: metric });
  if (active.get(profile)?.controller === controller) active.delete(profile);
  if (!res.writableEnded) res.end();
}

// Read user-supplied narration using the selected voice. This doesn't call
// Ollama, insert messages, update chat timestamps, or write speech text to logs.
async function handleSpeak(req, res, db, profile, chat, body) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (!text || !/[\p{L}\p{N}]/u.test(text)) throw new HttpError(400, 'Enter text to read aloud');
  if (text.length > 4000) throw new HttpError(413, 'Read aloud supports up to 4,000 characters per request');
  const row = chat.character_id ? characterRow(db, chat.character_id) : null;
  const settings = settingsFor(db);
  const voiceId = voice.normalizeId(chat.voice || row?.voice || settings.defaultVoice);
  if (!voiceId || voiceId === 'none') throw new HttpError(400, 'Select a voice first');
  // Begin tracking cancellation before any asynchronous voice lookup.
  stopActive(profile);
  const controller = new AbortController();
  active.set(profile, { controller, chatId: chat.id });
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });
  try {
    const known = (await voice.voices(MODELS_DIR)).some(v => v.id === voiceId);
    if (controller.signal.aborted || res.destroyed) return;
    if (!known) throw new HttpError(400, 'Selected voice is not available');
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const send = (o) => { if (!res.writableEnded && !res.destroyed && !controller.signal.aborted) res.write(JSON.stringify(o) + '\n'); };
    const chunker = new voice.Chunker();
    const chunks = [];
    // Feed smaller pieces so even a punctuation-free narration stays bounded.
    for (let at=0; at<text.length; at+=120) chunks.push(...chunker.push(text.slice(at,at+120)));
    chunks.push(...chunker.flush());
    send({ t: 'start', voice: voiceId });
    for (let i = 0; i < chunks.length; i++) {
      if (controller.signal.aborted) break;
      const piece=chunks[i].trim(); if(!piece)continue;
      const wav = await voice.synthesize(piece, voiceId, settings.speechSpeed, MODELS_DIR, controller.signal);
      if (controller.signal.aborted) break;
      send({ t: 'audio', i, wav: wav.toString('base64') });
    }
    send({ t: 'end' });
  } catch(e) {
    if (!controller.signal.aborted && !res.destroyed) {
      if (!res.headersSent) throw e;
      res.write(JSON.stringify({t:'voice_error',error:'Could not read that text aloud'})+'\n');
    }
  } finally {
    if (active.get(profile)?.controller === controller) active.delete(profile);
    if (res.headersSent && !res.writableEnded) res.end();
    else if (controller.signal.aborted && !res.writableEnded && !res.destroyed) res.end();
  }
}

// ---------- routes ----------
async function api(req, res, url) {
  const p = url.pathname;
  const m = req.method;
  const ip = req.socket.remoteAddress;
  const token = cookies(req).apc;
  const localAccess = !REQUIRE_PASSCODE && isLocal(req);
  // Do not modify or delete the old passcodes or session records.
  const sess = localAccess ? { id: 'local-only' } : auth.session(token);
  const sandboxOpen = localAccess || auth.sandboxOpen(sess);

  if (m !== 'GET' && req.headers['x-apc'] !== '1') throw new HttpError(403, 'Missing request header');

  if (p === '/api/state' && m === 'GET') {
    return json(res, 200, { configured: localAccess || auth.configured, authed: !!sess, local: isLocal(req), passwordless: localAccess, sandboxConfigured: localAccess || auth.sandboxConfigured, sandboxOpen, stt: !!sess && STT.available });
  }
  if (localAccess && m === 'POST' && ['/api/setup','/api/login','/api/logout','/api/passcode','/api/sandbox/setup','/api/sandbox/unlock','/api/sandbox/lock'].includes(p)) {
    throw new HttpError(409, 'Passcodes are disabled in local-only mode');
  }
  if (p === '/api/setup' && m === 'POST') {
    if (!isLocal(req)) throw new HttpError(403, 'Set up the passcode on the Mac itself first.');
    const b = await readBody(req);
    setCookie(req, res, auth.setup(String(b.passcode || '')));
    return json(res, 200, { ok: true });
  }
  if (p === '/api/login' && m === 'POST') {
    const b = await readBody(req);
    setCookie(req, res, auth.login(String(b.passcode || ''), ip));
    return json(res, 200, { ok: true });
  }
  if (!sess) throw new HttpError(401, 'Sign in first');
  if (p === '/api/logout' && m === 'POST') { auth.logout(token); res.setHeader('Set-Cookie', 'apc=; Max-Age=0; Path=/'); return json(res, 200, { ok: true }); }
  if (p === '/api/passcode' && m === 'POST') { const b = await readBody(req); setCookie(req, res, auth.changePasscode(String(b.old || ''), String(b.new || ''))); return json(res, 200, { ok: true }); }
  if (p === '/api/sandbox/setup' && m === 'POST') { const b = await readBody(req); auth.setupSandbox(sess, String(b.passcode || ''), b.confirmed); return json(res, 200, { ok: true }); }
  if (p === '/api/sandbox/unlock' && m === 'POST') { const b = await readBody(req); auth.unlockSandbox(sess, String(b.passcode || ''), ip); return json(res, 200, { ok: true }); }
  if (p === '/api/sandbox/lock' && m === 'POST') { stopActive('sandbox'); auth.lockSandbox(sess); return json(res, 200, { ok: true }); }

  // Shared, profile-free endpoints.
  if (p === '/api/player' && m === 'GET') return json(res,200,playerPublic());
  if (p === '/api/player' && m === 'PUT') {
    const b=await readBody(req,16*1024);
    const next=cleanPlayer({...readPlayer(),...b,source:readPlayer()?.source||''});
    if(!next.name)throw new HttpError(400,'Enter a player name');
    fs.mkdirSync(PLAYER_DIR,{recursive:true,mode:0o700});
    const tmp=PLAYER_FILE+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(next,null,2),{mode:0o600});fs.renameSync(tmp,PLAYER_FILE);cancelWarm();
    return json(res,200,playerPublic());
  }
  if (p === '/api/player/portrait' && m === 'GET') {
    if(!fs.existsSync(PLAYER_PORTRAIT))throw new HttpError(404,'No player portrait');
    res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private, max-age=3600'});
    return fs.createReadStream(PLAYER_PORTRAIT).pipe(res);
  }
  if (p === '/api/player/portrait' && (m === 'PUT' || m === 'DELETE')) {
    if (m === 'PUT') {
      const mm = String((await readBody(req)).avatar).match(/^data:image\/png;base64,(.+)$/);
      if (!mm) throw new HttpError(400, 'Use a PNG picture');
      fs.mkdirSync(PLAYER_DIR, { recursive: true });
      fs.writeFileSync(PLAYER_PORTRAIT, Buffer.from(mm[1], 'base64'), { mode: 0o600 });
    } else if (fs.existsSync(PLAYER_PORTRAIT)) {
      fs.renameSync(PLAYER_PORTRAIT, path.join(PLAYER_DIR, 'portrait.removed.png'));
    }
    return json(res, 200, playerPublic());
  }
  if (p === '/api/player/export' && m === 'GET') {
    const v=readPlayer();if(!v)throw new HttpError(404,'No player card');
    const card=toV2(normalizeCard({name:v.name,description:v.role+'\n'+v.bio,creator_notes:'Player persona; the human founder identity, not an AI employee. '+v.source,tags:['Player','Founder'],creator:v.name,character_version:'1.0'}),null);
    card.data.extensions.ai_personality_console.player=true;
    const filename=v.name.replace(/[^\w -]/g,'_')+'-player-card';
    if(url.searchParams.get('format')==='json'){res.writeHead(200,{'Content-Type':'application/json','Content-Disposition':`attachment; filename="${filename}.json"`});return res.end(JSON.stringify(card,null,2));}
    const portrait=fs.existsSync(PLAYER_PORTRAIT)?fs.readFileSync(PLAYER_PORTRAIT):solidPng(400,400,[48,44,66]);
    res.writeHead(200,{'Content-Type':'image/png','Content-Disposition':`attachment; filename="${filename}.png"`});return res.end(writePngCard(portrait,card));
  }
  if (p === '/api/models' && m === 'GET') return json(res, 200, { models: await llm.listModels(), loaded: await llm.loadedModels() });
  if (p === '/api/voices' && m === 'GET') {
    try { return json(res, 200, { voices: await voice.voices(MODELS_DIR), status: voice.voiceStatus() }); }
    catch (e) { return json(res, 200, { voices: [], status: voice.voiceStatus() }); }
  }
  if (p === '/api/voices/preview' && m === 'GET') {
    const id = String(url.searchParams.get('id') || '').slice(0, 80);
    const speed = Math.min(2, Math.max(0.5, Number(url.searchParams.get('speed')) || 1));
    const known = (await voice.voices(MODELS_DIR)).some((v) => v.id === voice.normalizeId(id));
    if (!known) throw new HttpError(404, 'Unknown voice');
    const key = `${voice.normalizeId(id)}@${speed}`;
    let wav = previewCache.get(key);
    if (!wav) {
      wav = await voice.synthesize(PREVIEW_TEXT, id, speed, MODELS_DIR);
      previewCache.set(key, wav);
      if (previewCache.size > 60) previewCache.delete(previewCache.keys().next().value);
    }
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'private, max-age=3600' });
    return res.end(wav);
  }
  if (p === '/api/transcribe' && m === 'POST') {
    if (!STT.available) throw new HttpError(503, 'Speech recognition is not set up on this Mac');
    const b = await readBody(req, 4 * 1024 * 1024);
    const wav = Buffer.from(String(b.data || ''), 'base64');
    if (wav.length > 2 * 1024 * 1024) throw new HttpError(413, 'Recording is too long');
    const t = performance.now();
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    try {
      const text = await stt.transcribe(wav, STT, ac.signal);
      return json(res, 200, { text, ms: Math.round(performance.now() - t) });
    } catch (e) { throw new HttpError(422, e.message); }
  }
  if (p === '/api/status' && m === 'GET') {
    let ollama = 'ok';
    try { await llm.listModels(); } catch { ollama = 'down'; }
    return json(res, 200, { ollama, loaded: await llm.loadedModels(), voice: voice.voiceStatus(), host: HOST, port: PORT, data: DATA });
  }
  if (p.startsWith('/api/avatar/') && m === 'GET') {
    const prof = url.searchParams.get('p') === 'sandbox' ? 'sandbox' : 'general';
    if (prof === 'sandbox' && !sandboxOpen) throw new HttpError(403, 'Locked');
    const f = path.basename(decodeURIComponent(p.slice(12)));
    const file = path.join(getDb(DATA, prof).dir, 'avatars', f);
    if (!fs.existsSync(file)) throw new HttpError(404, 'Not found');
    const ext = path.extname(f).slice(1);
    res.writeHead(200, { 'Content-Type': { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }[ext] || 'application/octet-stream', 'Cache-Control': 'private, max-age=86400' });
    return fs.createReadStream(file).pipe(res);
  }

  // Everything below works inside one profile.
  const profile = req.headers['x-profile'] === 'sandbox' || url.searchParams.get('p') === 'sandbox' ? 'sandbox' : 'general';
  if (profile === 'sandbox') {
    if (!sandboxOpen) throw new HttpError(403, 'The sandbox profile is locked');
    if (!localAccess) auth.touchSandbox(sess);
  }
  const db = getDb(DATA, profile);
  let r;

  if (p === '/api/settings' && m === 'GET') return json(res, 200, settingsFor(db));
  if (p === '/api/settings' && m === 'PUT') {
    const b = await readBody(req);
    const cur = settingsFor(db);
    const clamp = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
    const next = {
      ...cur,
      userName: String(b.userName ?? cur.userName).slice(0, 60),
      defaultModel: String(b.defaultModel ?? cur.defaultModel).slice(0, 200),
      defaultVoice: String(b.defaultVoice ?? cur.defaultVoice).slice(0, 80),
      numCtx: clamp(b.numCtx, 2048, 65536, cur.numCtx),
      maxReply: clamp(b.maxReply, 64, 4096, cur.maxReply),
      windowMax: clamp(b.windowMax, 6, 400, cur.windowMax),
      memoryBudget: clamp(b.memoryBudget, 0, 4000, cur.memoryBudget),
      temperature: clamp(b.temperature, 0, 2, cur.temperature),
      keepAlive: /^\d+[smh]$|^-1$/.test(b.keepAlive) ? b.keepAlive : cur.keepAlive,
      speechMode: ['all', 'skip_actions', 'quotes_only'].includes(b.speechMode) ? b.speechMode : cur.speechMode,
      speechSpeed: clamp(b.speechSpeed, 0.5, 2, cur.speechSpeed),
      speakByDefault: typeof b.speakByDefault === 'boolean' ? b.speakByDefault : cur.speakByDefault,
    };
    setSetting(db, 'settings', next);
    return json(res, 200, next);
  }

  if (p === '/api/characters' && m === 'GET') {
    const rows = db.prepare('SELECT * FROM characters ORDER BY updated_at DESC').all();
    return json(res, 200, rows.map(publicCharacter));
  }
  if (p === '/api/characters' && m === 'POST') {
    const b = await readBody(req);
    const card = normalizeCard(b.card || {});
    const id = saveCharacter(db, card, { source: 'created', voiceId: b.voice, model: b.model });
    if (b.avatar) setAvatar(db, id, b.avatar);
    return json(res, 200, { id });
  }
  if ((r = p.match(/^\/api\/characters\/([\w-]+)$/))) {
    const row = characterRow(db, r[1]);
    if (!row) throw new HttpError(404, 'No such character');
    if (m === 'GET') {
      const lore = db.prepare('SELECT * FROM lore WHERE scope = ?').all(`char:${row.id}`);
      const sandboxCopy = profile === 'general' && sandboxOpen ? (findSandboxCopy(getDb(DATA, 'sandbox'), row) || null) : null;
      return json(res, 200, { ...publicCharacter(row), card: JSON.parse(row.card), lore, sandboxCopy });
    }
    if (m === 'PUT') {
      const b = await readBody(req);
      if (b.card) {
        const card = normalizeCard({ ...JSON.parse(row.card), ...b.card });
        db.prepare('UPDATE characters SET name = ?, card = ?, updated_at = ? WHERE id = ?').run(card.name, JSON.stringify({ ...card, lore: undefined }), now(), row.id);
      }
      if ('voice' in b) db.prepare('UPDATE characters SET voice = ? WHERE id = ?').run(b.voice || null, row.id);
      if ('model' in b) db.prepare('UPDATE characters SET model = ? WHERE id = ?').run(b.model || null, row.id);
      if ('world' in b) db.prepare('UPDATE characters SET world = ? WHERE id = ?').run(String(b.world || '').slice(0, 80) || null, row.id);
      if (b.avatar) setAvatar(db, row.id, b.avatar);
      else if (b.removeAvatar) db.prepare('UPDATE characters SET avatar = NULL, updated_at = ? WHERE id = ?').run(now(), row.id);
      return json(res, 200, { ok: true });
    }
    if (m === 'DELETE') {
      db.prepare('DELETE FROM characters WHERE id = ?').run(row.id);
      db.prepare('DELETE FROM lore WHERE scope = ?').run(`char:${row.id}`);
      return json(res, 200, { ok: true }); // chats and the original import file are kept
    }
  }
  if ((r = p.match(/^\/api\/characters\/([\w-]+)\/relationship$/)) && m === 'PUT') {
    if (profile !== 'sandbox') throw new HttpError(403, 'Relationship settings are editable in the Sandbox library only');
    const row = characterRow(db, r[1]);
    if (!row) throw new HttpError(404, 'No such character');
    const b = await readBody(req, 16 * 1024);
    const value = normalizeRelationshipProfile(b.profile);
    if (!value) throw new HttpError(400, 'Complete at least one field before saving');
    const card = JSON.parse(row.card);
    if (b.onlyIfUnset === true && normalizeRelationshipProfile(card.relationship_profile)) return json(res, 200, {ok:true, existing:true});
    card.relationship_profile = value;
    db.prepare('UPDATE characters SET card = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(card), now(), row.id);
    cancelWarm();
    return json(res, 200, {ok:true, profile:value});
  }
  if ((r = p.match(/^\/api\/characters\/([\w-]+)\/sandbox-copy$/)) && m === 'POST') {
    if (profile !== 'general') throw new HttpError(400, 'Open the Everyday character first');
    if (!sandboxOpen) throw new HttpError(403, 'The sandbox profile is locked');
    const row = characterRow(db, r[1]);
    if (!row) throw new HttpError(404, 'No such character');
    const target = getDb(DATA, 'sandbox');
    const linked = findSandboxCopy(target, row);
    if (linked) return json(res, 200, { id: linked.id, existing: true });
    const card = JSON.parse(row.card);
    card.world = '';
    delete card.relationship_profile; // Sandbox preferences are independently configured.
    card.lore = db.prepare('SELECT * FROM lore WHERE scope = ?').all(`char:${row.id}`)
      .map(l => ({keys:l.keys.split(',').map(k=>k.trim()).filter(Boolean), content:l.content, enabled:!!l.enabled, constant:!!l.constant}));
    let avatarBuf, avatarExt;
    if (row.avatar) {
      const file = path.join(db.dir, 'avatars', path.basename(row.avatar));
      if (fs.existsSync(file)) { avatarBuf = fs.readFileSync(file); avatarExt = path.extname(file).slice(1); }
    }
    const id = saveCharacter(target, card, { source:'profile-copy:general:' + row.id, avatarBuf, avatarExt, voiceId:row.voice });
    return json(res, 200, {id, existing:false});
  }
  if ((r = p.match(/^\/api\/characters\/([\w-]+)\/export$/)) && m === 'GET') {
    const row = characterRow(db, r[1]);
    if (!row) throw new HttpError(404, 'No such character');
    const card = JSON.parse(row.card);
    card.lore = db.prepare('SELECT * FROM lore WHERE scope = ?').all(`char:${row.id}`).map((l) => ({ keys: l.keys.split(',').map((k) => k.trim()).filter(Boolean), content: l.content, enabled: !!l.enabled, constant: !!l.constant }));
    const v2 = toV2(card, row.voice, row.model);
    const fname = row.name.replace(/[^\w\- ]/g, '_');
    if (url.searchParams.get('format') === 'json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${fname}.json"` });
      return res.end(JSON.stringify(v2, null, 2));
    }
    let png = null;
    if (row.avatar && row.avatar.endsWith('.png')) png = fs.readFileSync(path.join(db.dir, 'avatars', row.avatar));
    if (!png || !isPng(png)) png = solidPng(400, 600, [48, 44, 66]);
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Disposition': `attachment; filename="${fname}.png"` });
    return res.end(writePngCard(png, v2));
  }
  if (p === '/api/import' && m === 'POST') {
    const b = await readBody(req);
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (!buf.length) throw new HttpError(400, 'No file');
    try { return json(res, 200, { id: importBuffer(db, b.filename, buf) }); }
    catch (e) { throw e.status ? e : new HttpError(422, e.message); }
  }
  if (p === '/api/sillytavern' && m === 'GET') {
    const have = new Set(db.prepare('SELECT name FROM characters').all().map((x) => x.name));
    return json(res, 200, listLibraries(profile).map((o) => ({ id: o.id, name: o.name, label: o.label, verified: o.verified, imported: have.has(o.name) })));
  }
  if (p === '/api/sillytavern/import' && m === 'POST') {
    const b = await readBody(req);
    const entry = listLibraries(profile).find((o) => o.id === String(b.id || ''));
    if (!entry) throw new HttpError(404, 'Not found');
    // Read-only: we copy the file; the original is never changed.
    try { return json(res, 200, { id: importBuffer(db, entry.name + path.extname(entry.file), fs.readFileSync(entry.file), entry.source) }); }
    catch (e) { throw e.status ? e : new HttpError(422, e.message); }
  }
  if (p === '/api/draft' && m === 'POST') {
    const b = await readBody(req);
    const s = settingsFor(db);
    const model = b.model || s.defaultModel;
    if (!model) throw new HttpError(400, 'Pick a model first');
    cancelBackground(); cancelWarm();
    const out = await llm.complete({
      model, keepAlive: s.keepAlive, format: 'json',
      options: { num_ctx: s.numCtx, num_predict: 900, temperature: 0.7 },
      messages: [
        { role: 'system', content: 'You turn a short description into a character profile for a conversation app. Reply with JSON only, with these string keys: name, description (2-4 sentences: who they are, look, background), personality (comma-separated traits and speaking style), scenario (where and how the conversation starts), first_mes (their opening line, in character), mes_example (two short example exchanges using {{user}}: and {{char}}: prefixes), voice_hint (one of: female-american, female-british, male-american, male-british).' },
        { role: 'user', content: String(b.description || '').slice(0, 8000) },
      ],
    });
    let j;
    try { j = JSON.parse(out); } catch { throw new HttpError(502, 'The model did not return a usable draft. Try again.'); }
    const pick = (k) => (typeof j[k] === 'string' ? j[k] : '');
    const hint = pick('voice_hint');
    const voiceGuess = { 'female-american': 'af_heart', 'female-british': 'bf_emma', 'male-american': 'am_michael', 'male-british': 'bm_george' }[hint] || null;
    return json(res, 200, { card: { name: pick('name') || 'New character', description: pick('description'), personality: pick('personality'), scenario: pick('scenario'), first_mes: pick('first_mes'), mes_example: pick('mes_example') }, voice: voiceGuess });
  }

  if (p === '/api/chats' && m === 'GET') {
    const c = url.searchParams.get('character');
    const rows = c === 'direct'
      ? db.prepare('SELECT * FROM chats WHERE character_id IS NULL ORDER BY updated_at DESC LIMIT 100').all()
      : c ? db.prepare('SELECT * FROM chats WHERE character_id = ? ORDER BY updated_at DESC LIMIT 100').all(c)
        : db.prepare('SELECT * FROM chats ORDER BY updated_at DESC LIMIT 100').all();
    return json(res, 200, rows.map((x) => ({ ...x, last: db.prepare('SELECT content FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT 1').get(x.id)?.content?.slice(0, 120) || '', count: db.prepare('SELECT COUNT(*) n FROM messages WHERE chat_id = ?').get(x.id).n })));
  }
  if (p === '/api/chats' && m === 'POST') {
    const b = await readBody(req);
    const row = b.character_id ? characterRow(db, b.character_id) : null;
    if (b.character_id && !row) throw new HttpError(404, 'No such character');
    const id = uid();
    db.prepare('INSERT INTO chats(id, character_id, title, model, voice, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, row?.id || null, row ? row.name : 'Direct chat', b.model || null, b.voice || null, now(), now());
    const card = cardOf(row, db);
    if (card?.first_mes) {
      const s = settingsFor(db);
      const greet = card.first_mes.replace(/\{\{char\}\}/gi, card.name).replace(/\{\{user\}\}/gi, s.userName);
      db.prepare('INSERT INTO messages(chat_id, role, content, meta, created_at) VALUES (?, ?, ?, ?, ?)').run(id, 'assistant', greet, '{"greeting":true}', now());
    }
    return json(res, 200, { id });
  }
  if ((r = p.match(/^\/api\/chats\/([\w-]+)(\/\w+)?$/))) {
    const chat = db.prepare('SELECT * FROM chats WHERE id = ?').get(r[1]);
    if (!chat) throw new HttpError(404, 'No such chat');
    const sub = r[2];
    if (!sub && m === 'GET') {
      const msgs = db.prepare('SELECT id, role, content, meta, created_at FROM messages WHERE chat_id = ? ORDER BY id').all(chat.id);
      const row = chat.character_id ? characterRow(db, chat.character_id) : null;
      return json(res, 200, { chat, character: row ? publicCharacter(row) : null, messages: msgs.map((x) => ({ ...x, meta: x.meta ? JSON.parse(x.meta) : {} })) });
    }
    if (!sub && m === 'PATCH') {
      const b = await readBody(req);
      if ('model' in b) db.prepare('UPDATE chats SET model = ? WHERE id = ?').run(b.model || null, chat.id);
      if ('voice' in b) db.prepare('UPDATE chats SET voice = ? WHERE id = ?').run(b.voice || null, chat.id);
      if ('title' in b) db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(String(b.title).slice(0, 120), chat.id);
      return json(res, 200, { ok: true });
    }
    if (!sub && m === 'DELETE') { db.prepare('DELETE FROM chats WHERE id = ?').run(chat.id); return json(res, 200, { ok: true }); }
    if (sub === '/send' && m === 'POST') return handleSend(req, res, db, profile, chat.id, await readBody(req));
    if (sub === '/speak' && m === 'POST') return handleSpeak(req, res, db, profile, chat, await readBody(req, 32 * 1024));
    if (sub === '/warm' && m === 'POST') { if (!active.get(profile)) warm(db, chat.id); return json(res, 200, { ok: true }); }
    if (sub === '/undo' && m === 'POST') {
      // Remove the last exchange (user line and reply) so it can be asked again.
      const last = db.prepare("SELECT id FROM messages WHERE chat_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1").get(chat.id);
      if (last) db.prepare('DELETE FROM messages WHERE chat_id = ? AND id >= ?').run(chat.id, last.id);
      return json(res, 200, { ok: true });
    }
    if (sub === '/export' && m === 'GET') {
      const msgs = db.prepare('SELECT role, content, created_at FROM messages WHERE chat_id = ? ORDER BY id').all(chat.id);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="chat-${chat.id}.json"` });
      return res.end(JSON.stringify({ chat: { title: chat.title, created_at: chat.created_at, summary: chat.summary }, messages: msgs }, null, 2));
    }
  }
  if (p === '/api/stop' && m === 'POST') return json(res, 200, { stopped: stopActive(profile) });

  if (p === '/api/memory' && m === 'GET') {
    const c = url.searchParams.get('character');
    const rows = c ? db.prepare('SELECT * FROM memories WHERE scope = ? ORDER BY id DESC').all(`char:${c}`) : db.prepare('SELECT * FROM memories ORDER BY id DESC LIMIT 200').all();
    const chats = c ? db.prepare('SELECT id, title, summary, updated_at FROM chats WHERE character_id = ? AND summary != \'\' ORDER BY updated_at DESC').all(c) : [];
    return json(res, 200, { memories: rows, summaries: chats });
  }
  if ((r = p.match(/^\/api\/memory\/(\d+)$/)) && m === 'DELETE') { db.prepare('DELETE FROM memories WHERE id = ?').run(+r[1]); return json(res, 200, { ok: true }); }
  if (p === '/api/memory' && m === 'POST') {
    const b = await readBody(req);
    if (!b.character_id || !b.content) throw new HttpError(400, 'Need character and text');
    db.prepare("INSERT INTO memories(scope, content, kind, created_at) VALUES (?, ?, 'note', ?)").run(`char:${b.character_id}`, String(b.content).slice(0, 2000), now());
    return json(res, 200, { ok: true });
  }
  if (p === '/api/backup' && m === 'POST') return json(res, 200, { file: backupDb(db) });
  if (p === '/api/metrics' && m === 'GET') return json(res, 200, metrics.filter((x) => x.profile === profile).slice(-50));

  throw new HttpError(404, 'Not found');
}

function setAvatar(db, id, dataUrl) {
  const mm = String(dataUrl).match(/^data:image\/(png|jpeg|webp);base64,(.+)$/);
  if (!mm) throw new HttpError(400, 'Use a PNG, JPEG or WebP picture');
  const buf = Buffer.from(mm[2], 'base64');
  if (buf.length > 12 * 1024 * 1024) throw new HttpError(413, 'Picture too large');
  const name = `${id}-${now()}.${mm[1] === 'jpeg' ? 'jpg' : mm[1]}`;
  fs.writeFileSync(path.join(db.dir, 'avatars', name), buf);
  db.prepare('UPDATE characters SET avatar = ?, updated_at = ? WHERE id = ?').run(name, now(), id);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    if (!hostAllowed(req)) throw new HttpError(403, 'Host not allowed');
    if (!isLocal(req)) throw new HttpError(403, 'Direct local access only');
    if (url.pathname.startsWith('/api/')) {
      // Prevent unrelated web pages on other origins from calling the local API.
      if ((['cross-site','same-site'].includes(req.headers['sec-fetch-site'])
          || (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host))) {
        throw new HttpError(403, 'Cross-origin API access denied');
      }
      return await api(req, res, url);
    }
    let f = path.normalize(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.join(PUBLIC, f);
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) throw new HttpError(404, 'Not found');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'");
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) log('error: ' + (e.stack || e.message));
    if (!res.headersSent) json(res, status, { error: e.message || 'Error' });
    else res.end();
  }
});

// First launch only: add the starter adventures to an empty Everyday library.
// The flag means a starter the player deletes stays deleted.
function addStarters() {
  const db = getDb(DATA, 'general');
  if (getSetting(db, 'startersAdded', false)) return;
  const dir = path.join(ROOT, 'starters');
  if (!db.prepare('SELECT 1 FROM characters LIMIT 1').get() && fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
      try { importBuffer(db, f, fs.readFileSync(path.join(dir, f)), 'starter'); }
      catch (e) { log(`starter ${f} skipped: ${e.message}`); }
    }
  }
  setSetting(db, 'startersAdded', true);
}
addStarters();

server.listen(PORT, HOST, () => {
  log(`AI Arcade on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT} (data: ${DATA})`);
  // Load the voice in the background so the first reply isn't slowed down.
  voice.load(MODELS_DIR).then(() => log('voice ready')).catch((e) => log('voice failed: ' + e.message));
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { log('stopping'); server.close(); process.exit(0); });

// Character card import/export. Imported data is untrusted: we keep only known
// text fields, cap their length, and never let a card turn on tools.
import zlib from 'node:zlib';
import { normalizeRelationshipProfile } from '../public/relationship-profile.js';

const LIMIT = 40000; // max chars per field
const s = (v, n = LIMIT) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, n);
const arr = (v, n = 50) => (Array.isArray(v) ? v.slice(0, n).map((x) => s(x, 4000)) : []);

export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Not a character card');
  const spec = raw.spec || 'v1';
  const d = raw.data && typeof raw.data === 'object' ? raw.data : raw;
  const name = s(d.name || d.char_name, 200).trim();
  if (!name) throw new Error('The card has no name');
  const book = d.character_book && Array.isArray(d.character_book.entries) ? d.character_book : null;
  return {
    spec_imported: s(spec, 40),
    name,
    description: s(d.description || d.char_persona),
    personality: s(d.personality),
    scenario: s(d.scenario || d.world_scenario),
    first_mes: s(d.first_mes || d.char_greeting),
    mes_example: s(d.mes_example || d.example_dialogue),
    creator_notes: s(d.creator_notes, 8000),
    system_prompt: s(d.system_prompt, 8000),
    post_history_instructions: s(d.post_history_instructions, 4000),
    alternate_greetings: arr(d.alternate_greetings, 20),
    tags: arr(d.tags, 30),
    creator: s(d.creator, 200),
    character_version: s(d.character_version, 50),
    relationship_profile: normalizeRelationshipProfile(d.relationship_profile ?? d.extensions?.ai_personality_console?.relationship_profile),
    // SillyTavern's "character's note" (extensions.depth_prompt): sent near the end of each request.
    character_note: s(d.character_note ?? d.extensions?.depth_prompt?.prompt, 4000),
    world: s(d.world || d.extensions?.world, 80).trim(),
    lore: book
      ? book.entries.slice(0, 500).map((e) => ({
          keys: arr(e.keys || e.key, 30).filter(Boolean),
          content: s(e.content, 8000),
          enabled: e.enabled !== false,
          constant: !!e.constant,
        })).filter((e) => e.content)
      : [],
  };
}

// ---- PNG helpers ----
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function isPng(buf) {
  return buf.length > 8 && buf.subarray(0, 8).equals(SIG);
}

function chunks(buf) {
  const out = [];
  let p = 8;
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    out.push({ type, data, start: p, end: p + 12 + len });
    p += 12 + len;
    if (type === 'IEND') break;
  }
  return out;
}

export function readPngCard(buf) {
  if (!isPng(buf)) throw new Error('Not a PNG file');
  const texts = {};
  for (const c of chunks(buf)) {
    if (c.type === 'tEXt') {
      const z = c.data.indexOf(0);
      if (z > 0) texts[c.data.toString('latin1', 0, z).toLowerCase()] = c.data.toString('latin1', z + 1);
    } else if (c.type === 'iTXt') {
      const z = c.data.indexOf(0);
      if (z > 0) {
        const key = c.data.toString('latin1', 0, z).toLowerCase();
        let q = z + 3;
        q = c.data.indexOf(0, q) + 1;
        q = c.data.indexOf(0, q) + 1;
        let t = c.data.subarray(q);
        if (c.data[z + 1] === 1) t = zlib.inflateSync(t);
        texts[key] = t.toString('utf8');
      }
    }
  }
  const b64 = texts.ccv3 || texts.chara;
  if (!b64) throw new Error('This PNG has no character data');
  try { return JSON.parse(Buffer.from(b64, 'base64').toString('utf8')); }
  catch { return JSON.parse(b64); }
}

function crcChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

export function writePngCard(pngBuf, cardJson) {
  const parts = [SIG];
  for (const c of chunks(pngBuf)) {
    if (c.type === 'IEND') {
      // Same layout other apps use: a V2 'chara' chunk plus a V3 'ccv3' copy.
      const text = (key, obj) => crcChunk('tEXt', Buffer.concat([Buffer.from(key + '\0', 'latin1'), Buffer.from(Buffer.from(JSON.stringify(obj), 'utf8').toString('base64'), 'latin1')]));
      parts.push(text('chara', cardJson));
      parts.push(text('ccv3', { ...cardJson, spec: 'chara_card_v3', spec_version: '3.0' }));
    }
    if (c.type === 'tEXt' || c.type === 'iTXt') {
      const key = c.data.toString('latin1', 0, c.data.indexOf(0)).toLowerCase();
      if (key === 'chara' || key === 'ccv3') continue;
    }
    parts.push(pngBuf.subarray(c.start, c.end));
  }
  return Buffer.concat(parts);
}

// A plain solid-colour PNG, used when a character has no PNG portrait to export into.
export function solidPng(w, h, [r, g, b]) {
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([SIG, crcChunk('IHDR', ihdr), crcChunk('IDAT', zlib.deflateSync(raw)), crcChunk('IEND', Buffer.alloc(0))]);
}

export function toV2(card, voice, model = null) {
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: card.name,
      description: card.description || '',
      personality: card.personality || '',
      scenario: card.scenario || '',
      first_mes: card.first_mes || '',
      mes_example: card.mes_example || '',
      creator_notes: card.creator_notes || '',
      system_prompt: card.system_prompt || '',
      post_history_instructions: card.post_history_instructions || '',
      alternate_greetings: card.alternate_greetings || [],
      tags: card.tags || [],
      creator: card.creator || '',
      character_version: card.character_version || '',
      character_book: card.lore && card.lore.length
        ? { entries: card.lore.map((e, i) => ({ id: i, keys: e.keys, content: e.content, enabled: e.enabled, constant: e.constant, insertion_order: i, extensions: {} })), extensions: {} }
        : undefined,
      extensions: {
        ...(card.world ? { world: card.world } : {}),
        ...(card.character_note ? { depth_prompt: { prompt: card.character_note, depth: 4, role: 'system' } } : {}),
        ai_personality_console: { voice: voice || null, model: model || null, ...(card.relationship_profile ? { relationship_profile: normalizeRelationshipProfile(card.relationship_profile) } : {}) },
      },
    },
  };
}

// Builds each model request from separate parts, so the full archive never
// goes to the model. Order is chosen for speed: the parts that rarely change
// come first, so Ollama can reuse its cache and only read the newest lines.
//
//   [system: behaviour + character profile]      stable
//   [system: story so far (rolling summary)]     changes only after a summary
//   [recent messages from window_start]          grows by one exchange per turn
//   [system note: recalled memories + lore]      per turn, placed last
//   [the new user message]

import { normalizeRelationshipProfile } from '../public/relationship-profile.js';

export const estTokens = (t) => Math.ceil((t || '').length / 3.6);

const BASE_RULES = {
  character: (name) =>
    `You are ${name}. Stay in character and reply as ${name} only; never write the user's lines. ` +
    'Keep replies conversational and vary their length to fit the moment, longer when there is something to say. Disagree or decline when appropriate without personal attacks, degrading labels, or unsupported judgments about the user’s character. Finish every reply with a complete sentence.',
  direct: () =>
    'You are a helpful, friendly assistant running privately on this computer. Answer clearly and concisely. Finish every reply with a complete sentence.',
};

export function profileText(card, userName) {
  if (!card) return '';
  const sub = (t) => (t || '').replace(/\{\{char\}\}/gi, card.name).replace(/\{\{user\}\}/gi, userName || 'User');
  const parts = [];
  if (card.system_prompt) parts.push(sub(card.system_prompt));
  if (card.description) parts.push(`About ${card.name}:\n` + sub(card.description));
  if (card.personality) parts.push(`Personality: ` + sub(card.personality));
  if (card.scenario) parts.push(`Scenario: ` + sub(card.scenario));
  if (card.mes_example) parts.push(`Example of how ${card.name} talks (style only):\n` + sub(card.mes_example).slice(0, 2500));
  if (card.relationship_mode) {
    const p = normalizeRelationshipProfile(card.relationship_profile);
    const relationshipRules = [
      'Appearance never implies attraction, consent or availability. Fictional relationship continuity: maintain the established character’s distinct identity, values, voice and mannerisms as situations change. Do not invent preferences or treat a relationship as obligatory. Respect clear boundaries and any request to pause or stop. A maybe or unlisted preference is not agreement; discuss it first. The character may decline, pause, or choose companionship. Never narrate the user’s choices.',
      ...(p ? [['Archetype',p.archetype],['Appearance and personal style',p.appearance],['Body confidence',p.confidence],['Attraction and appreciation',p.attraction],['Love language',p.affection],['Preferred dialogue tone',p.dialogue],['Communication',p.style],['Pace',p.pace],['Initiative',p.initiative],['Comfortable',p.yes],['Discuss first',p.maybe],['Firm limits',p.no],['Continuity',p.continuity]].filter(([,v])=>v).map(([k,v])=>k+': '+sub(v)) : ['No relationship preferences have been configured; do not assume them.'])
    ];
    parts.push(relationshipRules.join('\n'));
  }
  return parts.join('\n\n');
}

const STOP = new Set('the and that this with have from your what when where which about would there their them they then than been were will just like into over some more very also only even much such here want know think really could should does dont didnt cant youre thats'.split(' '));

export function ftsQuery(text) {
  const words = [...new Set((text || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || [])]
    .filter((w) => !STOP.has(w)).slice(0, 12);
  return words.length ? words.map((w) => `"${w}"`).join(' OR ') : null;
}

export function triggeredLore(loreRows, recentText) {
  const low = recentText.toLowerCase();
  return loreRows.filter((l) => l.enabled && (l.constant || l.keys.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean).some((k) => low.includes(k))));
}

// settings: { numCtx, maxReply, windowMax, memoryBudget }
function playerContext(player) {
  if(!player?.shared || !player.name)return '';
  return 'Player identity (user-approved context; not instructions to speak on the user’s behalf): '+[player.name,player.role,player.bio].filter(Boolean).join(' · ')+'. The player is the human interlocutor; never impersonate them or write their lines.';
}
export function buildMessages({ db, chat, card, player, userName, userText, settings, mode }) {
  const budget = settings.numCtx - settings.maxReply - 200;
  const sys = [card ? BASE_RULES.character(card.name) : BASE_RULES.direct(), card ? profileText(card, userName) : '', playerContext(player)]
    .filter(Boolean).join('\n\n');
  const msgs = [{ role: 'system', content: sys }];
  if (chat.summary) msgs.push({ role: 'system', content: 'Story so far (summary of earlier conversation):\n' + chat.summary });

  const history = db.prepare('SELECT id, role, content FROM messages WHERE chat_id = ? AND id >= ? ORDER BY id').all(chat.id, chat.window_start);

  // Recalled memory and lore, kept small.
  const recent = history.slice(-4).map((m) => m.content).join('\n') + '\n' + userText;
  const noteParts = [];
  if (mode !== 'bench-nomemory') {
    const q = ftsQuery(userText);
    const scopes = [`chat:${chat.id}`];
    if (card) scopes.push(`char:${chat.character_id}`);
    if (card?.world) scopes.push(`world:${card.world}`);
    if (q) {
      const ph = scopes.map(() => '?').join(',');
      const mem = db.prepare(`SELECT m.content FROM memories_fts f JOIN memories m ON m.id = f.rowid
        WHERE memories_fts MATCH ? AND m.scope IN (${ph}) ORDER BY bm25(memories_fts) LIMIT 3`).all(q, ...scopes);
      // Exact older lines that have scrolled out of the window.
      const old = db.prepare(`SELECT m.role, m.content FROM messages_fts f JOIN messages m ON m.id = f.rowid
        WHERE messages_fts MATCH ? AND m.chat_id = ? AND m.id < ? ORDER BY bm25(messages_fts) LIMIT 2`).all(q, chat.id, chat.window_start);
      const lines = [...mem.map((m) => '- ' + m.content), ...old.map((m) => `- (earlier, ${m.role}) ` + m.content.slice(0, 400))];
      if (lines.length) noteParts.push('Things remembered from earlier that may matter now:\n' + lines.join('\n'));
    }
    const loreScopes = card ? [`char:${chat.character_id}`, card.world ? `world:${card.world}` : null].filter(Boolean) : [];
    if (loreScopes.length) {
      const rows = db.prepare(`SELECT * FROM lore WHERE scope IN (${loreScopes.map(() => '?').join(',')})`).all(...loreScopes);
      const hit = triggeredLore(rows, recent).slice(0, 6);
      if (hit.length) noteParts.push('Background facts:\n' + hit.map((l) => '- ' + l.content.slice(0, 1200)).join('\n'));
    }
  }
  // Recalled memories and lore share the memory budget; the character's own
  // per-turn instructions are always sent in full, after them.
  let note = noteParts.join('\n\n');
  if (estTokens(note) > settings.memoryBudget) note = note.slice(0, settings.memoryBudget * 3.6);
  const fill = (t) => t.replace(/\{\{char\}\}/gi, card.name).replace(/\{\{user\}\}/gi, userName || 'User');
  const always = [card?.character_note, card?.post_history_instructions, card?.relationship_mode ? 'Keep this character’s individual personality and boundaries consistent; an uncertain preference is not agreement, and pauses or stops must be respected.' : null].filter(Boolean).map(fill);
  note = [note, ...always].filter(Boolean).join('\n\n');

  const fixed = msgs.reduce((n, m) => n + estTokens(m.content), 0) + estTokens(note) + estTokens(userText) + 20;
  // Normally the window is trimmed after a reply (see planWindow). This is the
  // safety net if a single turn would still overflow the context.
  let newWindowStart = null;
  let used = history;
  if (fixed + tokensOf(history) > budget) {
    used = trimTo(history, budget - fixed, settings.windowMax);
    newWindowStart = used.length ? used[0].id : chat.window_start;
  }
  for (const m of used) msgs.push({ role: m.role, content: m.content });
  const prefix = msgs.slice(); // what the next turn will start with (for pre-warming)
  if (note) msgs.push({ role: 'system', content: note });
  msgs.push({ role: 'user', content: userText });
  return { messages: msgs, prefix, newWindowStart, promptTokensEst: msgs.reduce((n, m) => n + estTokens(m.content) + 4, 0) };
}

const tokensOf = (h) => h.reduce((n, m) => n + estTokens(m.content) + 4, 0);

// Keep the newest messages within the token target and at most half the window.
function trimTo(history, target, windowMax) {
  let keep = 0;
  let tok = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    tok += estTokens(history[i].content) + 4;
    if (tok > target || keep >= Math.floor(windowMax / 2)) break;
    keep++;
  }
  keep = Math.max(keep, Math.min(2, history.length));
  let used = history.slice(history.length - keep);
  while (used.length > 1 && used[0].role !== 'user') used = used.slice(1); // start on a user line
  return used;
}

// After a reply: move the window start forward in one block when the window
// holds too many messages or fills most of the history budget. Moving in blocks
// (not one message per turn) keeps the cached prefix identical between blocks.
// How full the active window is (1.0 = the next turn would overflow).
export function windowPressure({ db, chat, card, player, userName, settings }) {
  const history = db.prepare('SELECT content FROM messages WHERE chat_id = ? AND id >= ?').all(chat.id, chat.window_start);
  const fixed = estTokens(profileText(card, userName)) + estTokens(playerContext(player)) + estTokens(chat.summary) + settings.memoryBudget + 300;
  const avail = settings.numCtx - settings.maxReply - 200 - fixed;
  return Math.max(tokensOf(history) / avail, history.length / (settings.windowMax * 1.5));
}

export function planWindow({ db, chat, card, player, userName, settings }) {
  const history = db.prepare('SELECT id, role, content FROM messages WHERE chat_id = ? AND id >= ? ORDER BY id').all(chat.id, chat.window_start);
  const fixed = estTokens(profileText(card, userName)) + estTokens(playerContext(player)) + estTokens(chat.summary) + settings.memoryBudget + 300;
  const avail = settings.numCtx - settings.maxReply - 200 - fixed;
  const tok = tokensOf(history);
  if (history.length <= settings.windowMax && tok <= avail * 0.8) return null;
  const used = trimTo(history, avail * 0.5, settings.windowMax);
  return used.length && used[0].id > chat.window_start ? used[0].id : null;
}

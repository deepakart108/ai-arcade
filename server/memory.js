// Rolling summaries. After a reply, when the active window has grown too big,
// the oldest block is summarised into the chat's "story so far" (and saved as a
// searchable memory) and only THEN does the window start move forward.
// If you send a message while that runs:
//   - window not yet nearly full: the summary is dropped and retried after the next reply;
//   - window nearly full: the reply waits for the summary to finish (finishBackground).
// So the model never loses a block without its summary in place, except when a
// single turn would overflow (context.js safety net); the summary then catches up.
import { complete } from './providers/ollama.js';

let running = null; // { controller, chatId, promise }

export function cancelBackground() {
  if (running) { running.controller.abort(); running = null; }
}

export async function finishBackground(chatId) {
  if (running && running.chatId === chatId) { await running.promise; return true; }
  cancelBackground();
  return false;
}

const STORY_LIMIT_WORDS = 300;

export async function summarizeIfNeeded({ db, chat, card, model, settings, log, upto }) {
  const target = Math.max(upto || 0, chat.window_start);
  const pending = db.prepare('SELECT id, role, content FROM messages WHERE chat_id = ? AND id > ? AND id < ? ORDER BY id')
    .all(chat.id, chat.summary_upto, target);
  if (!pending.length) {
    if (target > chat.window_start) db.prepare('UPDATE chats SET window_start = ? WHERE id = ?').run(target, chat.id);
    return target > chat.window_start;
  }
  cancelBackground();
  const controller = new AbortController();
  const who = card ? card.name : 'Assistant';
  const transcript = pending.map((m) => `${m.role === 'user' ? 'User' : who}: ${m.content}`).join('\n').slice(-20000);
  const opts = { num_ctx: settings.numCtx, temperature: 0.2 };
  const t0 = Date.now();
  const work = async () => {
    try {
      const chunk = await complete({
        model, signal: controller.signal, keepAlive: settings.keepAlive, options: { ...opts, num_predict: 260 },
        messages: [
          { role: 'system', content: 'You write short, factual memory notes for a long conversation. Third person, past tense. Keep names, promises, preferences, facts about the user, places and unresolved threads. No commentary.' },
          { role: 'user', content: `Summarise this part of the conversation in at most 100 words:\n\n${transcript}` },
        ],
      });
      let story = chat.summary ? `${chat.summary}\n${chunk}` : chunk;
      // Only when the story gets long is it condensed (one more model call).
      if (story.split(/\s+/).length > STORY_LIMIT_WORDS) {
        story = await complete({
          model, signal: controller.signal, keepAlive: settings.keepAlive, options: { ...opts, num_predict: 420 },
          messages: [
            { role: 'system', content: 'You maintain a running "story so far" for a conversation. Condense it to under 220 words, most important facts first, third person, past tense. Keep every name, promise and preference.' },
            { role: 'user', content: story },
          ],
        });
      }
      const last = pending[pending.length - 1].id;
      db.prepare("INSERT INTO memories(scope, content, kind, source_chat, created_at) VALUES (?, ?, 'summary', ?, ?)")
        .run(card ? `char:${chat.character_id}` : `chat:${chat.id}`, chunk, chat.id, Date.now());
      db.prepare('UPDATE chats SET summary = ?, summary_upto = ?, window_start = MAX(window_start, ?) WHERE id = ?').run(story, last, target, chat.id);
      log?.(`summary: chat ${chat.id} up to message ${last}, window starts at ${target}, ${Date.now() - t0} ms`);
      return true;
    } catch (e) {
      if (e.name !== 'AbortError') log?.('summary failed: ' + e.message);
      else log?.(`summary: chat ${chat.id} put off (new message)`);
      return false;
    } finally {
      if (running?.controller === controller) running = null;
    }
  };
  const promise = work();
  running = { controller, chatId: chat.id, promise };
  return promise;
}

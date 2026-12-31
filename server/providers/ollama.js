// Ollama language-model provider. Another provider only needs the same
// functions: listModels(), chatStream(), complete().
const BASE = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

const HIDDEN = [/-vl[:-]/i, /embed/i]; // vision and embedding models aren't chat partners

export async function listModels() {
  const r = await fetch(BASE + '/api/tags');
  if (!r.ok) throw new Error('Ollama did not answer');
  const j = await r.json();
  return (j.models || [])
    .filter((m) => !HIDDEN.some((re) => re.test(m.name)))
    .map((m) => ({
      id: m.name,
      label: prettyName(m.name),
      size_gb: Math.round((m.size / 1e9) * 10) / 10,
      family: m.details?.family || '',
      params: m.details?.parameter_size || '',
    }));
}

export async function loadedModels() {
  try {
    const r = await fetch(BASE + '/api/ps');
    const j = await r.json();
    return (j.models || []).map((m) => m.name);
  } catch { return []; }
}

export async function unload(model) {
  try { await fetch(BASE + '/api/generate', { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }) }); } catch {}
}

export function prettyName(id) {
  let n = id.replace(/^hf\.co\//, '').replace(/:latest$/, '');
  n = n.split('/').pop();
  return n.replace(/-GGUF/i, '').replace(/[-_]/g, ' ');
}

const THINK_RE = /<think>[\s\S]*?(<\/think>|$)/g;

async function post(body, signal) {
  let r = await fetch(BASE + '/api/chat', { method: 'POST', body: JSON.stringify(body), signal });
  if (r.status === 400) {
    const txt = await r.text();
    if (!/think/i.test(txt)) throw new Error('Ollama: ' + txt.slice(0, 300));
    delete body.think; // some models reject the flag
    r = await fetch(BASE + '/api/chat', { method: 'POST', body: JSON.stringify(body), signal });
  }
  if (!r.ok) throw new Error('Ollama: ' + (await r.text()).slice(0, 300));
  return r;
}

// Yields {delta} pieces of text, then one {done, stats}. Abort with the signal.
export async function* chatStream({ model, messages, options = {}, keepAlive = '30m', signal }) {
  const r = await post({ model, messages, stream: true, keep_alive: keepAlive, options, think: false }, signal);
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let pending = ''; // holds text while we check for an inline <think> block
  let inThink = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const d = JSON.parse(line);
      if (d.error) throw new Error('Ollama: ' + d.error);
      const c = d.message?.content || '';
      if (c) {
        pending += c;
        if (inThink) {
          const end = pending.indexOf('</think>');
          if (end < 0) { pending = ''; } else { pending = pending.slice(end + 8); inThink = false; }
        }
        if (!inThink) {
          const st = pending.indexOf('<think>');
          if (st >= 0) {
            const before = pending.slice(0, st);
            if (before) yield { delta: before };
            pending = pending.slice(st + 7);
            const end = pending.indexOf('</think>');
            if (end < 0) { inThink = true; pending = ''; } else { pending = pending.slice(end + 8); }
          }
          // Hold back a possible partial "<think" at the end.
          const keep = pending.lastIndexOf('<');
          if (keep >= 0 && pending.length - keep < 7 && '<think>'.startsWith(pending.slice(keep))) {
            if (keep > 0) yield { delta: pending.slice(0, keep) };
            pending = pending.slice(keep);
          } else if (pending) { yield { delta: pending }; pending = ''; }
        }
      }
      if (d.done) {
        if (pending && !inThink) yield { delta: pending };
        const ns = 1e9;
        yield {
          done: true,
          stats: {
            done_reason: d.done_reason,
            load_s: (d.load_duration || 0) / ns,
            prompt_tokens: d.prompt_eval_count || 0,
            prompt_s: (d.prompt_eval_duration || 0) / ns,
            gen_tokens: d.eval_count || 0,
            gen_s: (d.eval_duration || 0) / ns,
          },
        };
      }
    }
  }
}

// Non-streaming helper for summaries and character drafting.
export async function complete({ model, messages, options = {}, keepAlive = '30m', signal, format }) {
  const body = { model, messages, stream: false, keep_alive: keepAlive, options, think: false };
  if (format) body.format = format;
  const r = await post(body, signal);
  const j = await r.json();
  return (j.message?.content || '').replace(THINK_RE, '').trim();
}

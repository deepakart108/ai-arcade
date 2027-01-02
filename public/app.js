import { Player } from './audio.js';
import { MicRecorder, canRecord } from './mic.js';
import {ARCHETYPES, normalizeRelationshipProfile, relationshipPreset, suggestedRelationship} from './relationship-profile.js';

import { METERS, FLIRT, CHOICES, defaults, buildCard } from './builder.js';
import { RATINGS, ARCH, sample, quickCard, outsidePrompt, fromPaste, pickModel } from './quick.js';

// ---------- tiny helpers ----------
const $app = document.getElementById('app');
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const toastEl = document.getElementById('toast');
let toastT;
function toast(msg) { toastEl.textContent = msg; toastEl.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('show'), 2600); }

const state = { profile: localStorage.getItem('profile') === 'sandbox' ? 'sandbox' : 'general', models: null, voices: null, server: null };
const setProfile = (p) => { state.profile = p; localStorage.setItem('profile', p); document.body.classList.toggle('sandbox', p === 'sandbox'); state.models = null; };
document.body.classList.toggle('sandbox', state.profile === 'sandbox');

async function api(path, { method = 'GET', body, raw } = {}) {
  const r = await fetch(path, {
    method,
    headers: { 'X-APC': '1', 'X-Profile': state.profile, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (raw) return r;
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { boot(); throw new Error(j.error || 'Sign in first'); }
  if (r.status === 403 && /locked/i.test(j.error || '')) { location.hash = '#/gate'; throw new Error(j.error); }
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}
const avatarUrl = (c) => (c?.avatar ? c.avatar + (state.profile === 'sandbox' ? (c.avatar.includes('?') ? '&' : '?') + 'p=sandbox' : '') : null);

function hue(s) { let x = 0; for (const ch of s || '') x = (x * 31 + ch.charCodeAt(0)) >>> 0; return x % 360; }
function portrait(c, cls = 'ph') {
  const url = avatarUrl(c);
  if (url) return h('img', { src: url, alt: '', loading: 'lazy' });
  const n = c?.name || '?';
  const g = hue(n);
  return h('div', { class: cls, style: `background: linear-gradient(160deg, hsl(${g} 55% 45%), hsl(${(g + 60) % 360} 50% 25%))` }, n.slice(0, 1).toUpperCase());
}

// Change or remove a picture. Any PNG, JPEG or WebP is saved as a PNG up to 1024px, so card exports keep it.
async function toPng(file) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, 1024 / Math.max(img.width, img.height));
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}
// The portrait with a pencil on it; tapping the pencil offers Change and Remove.
function pictureEditor(frame, has, set, remove) {
  const act = async (fn, done) => { try { await fn(); toast(done); await route(); } catch (e) { toast(e.message); } };
  const pick = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true, 'aria-label': 'Picture file',
    onchange: (e) => { const f = e.target.files[0]; if (f) act(async () => set(await toPng(f)), 'Picture saved'); } });
  const item = (label, onclick) => h('button', { type: 'button', class: 'btn ghost', style: 'white-space:nowrap;text-align:left', onclick: () => { menu.style.display = 'none'; onclick(); } }, label);
  const menu = h('div', { class: 'card', style: 'display:none;flex-direction:column;gap:6px;position:absolute;left:0;top:100%;z-index:5;padding:8px;margin:4px 0 0' },
    item(has ? 'Change picture' : 'Add picture', () => pick.click()),
    has ? item('Remove picture', () => { if (confirm('Remove this picture?')) act(remove, 'Picture removed'); }) : null);
  const pencil = h('button', { type: 'button', 'aria-label': 'Edit picture', 'aria-expanded': 'false',
    style: 'position:absolute;right:6px;bottom:6px;width:34px;height:34px;border-radius:50%;border:0;background:rgba(0,0,0,.65);color:#fff;font-size:16px;cursor:pointer',
    onclick: (e) => { e.stopPropagation(); const open = menu.style.display === 'none'; menu.style.display = open ? 'flex' : 'none'; e.currentTarget.setAttribute('aria-expanded', String(open));
      if (open) document.addEventListener('click', () => (menu.style.display = 'none'), { once: true }); } }, '✎');
  return h('div', { style: 'position:relative;flex:none' }, frame, pencil, menu, pick);
}

async function models() {
  if (!state.models) {
    try { state.models = (await api('/api/models')).models; }
    catch { const e = new Error('Ollama isn’t running'); e.noOllama = true; throw e; }
  }
  return state.models;
}
async function voices() {
  if (!state.voices || !state.voices.length) state.voices = (await api('/api/voices')).voices;
  return state.voices;
}
function modelSelect(list, value, onchange, withDefault = true) {
  return h('select', { onchange: (e) => onchange(e.target.value), 'aria-label': 'Model' },
    withDefault ? h('option', { value: '' }, 'Default model') : null,
    list.map((m) => h('option', { value: m.id, selected: m.id === value }, `${m.label} · ${m.params || m.size_gb + ' GB'}`)));
}
// Voice ids are "engine:voice"; older data stored bare Kokoro ids.
const normVoice = (v) => (v && v !== 'none' && !v.includes(':') ? 'kokoro:' + v : v || '');
const voiceLabel = (v) => [v.name, v.gender, v.language].filter(Boolean).join(' · ');
const voiceGroups = (list) => [
  ['Kokoro (natural, English)', list.filter((v) => v.engine === 'Kokoro')],
  ['Mac voices · English', list.filter((v) => v.engine === 'macOS' && v.english)],
  ['Mac voices · other languages', list.filter((v) => v.engine === 'macOS' && !v.english)],
].filter(([, l]) => l.length);
function voiceSelect(list, value, onchange, withDefault = true) {
  value = normVoice(value);
  return h('select', { onchange: (e) => onchange(e.target.value), 'aria-label': 'Voice' },
    withDefault ? h('option', { value: '' }, 'Default voice') : null,
    h('option', { value: 'none', selected: value === 'none' }, 'No voice (text only)'),
    voiceGroups(list).map(([g, l]) => h('optgroup', { label: g }, l.map((v) => h('option', { value: v.id, selected: v.id === value }, voiceLabel(v))))));
}
// One shared preview player, so a new preview stops the last one.
const previewer = { audio: null, id: null };
function previewVoice(id, btn) {
  if (previewer.audio) { previewer.audio.pause(); previewer.btn && (previewer.btn.textContent = '▶'); }
  if (!id || id === 'none' || (previewer.id === id && previewer.btn === btn && !previewer.audio?.ended && previewer.playing)) { previewer.playing = false; previewer.id = null; return; }
  const speed = state.speed || 1;
  const a = new Audio(`/api/voices/preview?id=${encodeURIComponent(normVoice(id))}&speed=${speed}`);
  Object.assign(previewer, { audio: a, id, btn, playing: true });
  if (btn) btn.textContent = '…';
  a.onplaying = () => btn && (btn.textContent = '■');
  a.onended = a.onerror = () => { previewer.playing = false; if (btn) btn.textContent = '▶'; if (a.error) toast('Could not play that voice'); };
  a.play().catch(() => { if (btn) btn.textContent = '▶'; });
}
// Speaking speed, shared by every voice. Applies from the next reply or preview.
const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.4];
function speedButton(settings) {
  state.speed = settings.speechSpeed || 1;
  const b = h('button', { class: 'btn chip', type: 'button', 'aria-label': 'Speaking speed' }, `${state.speed}×`);
  b.onclick = async () => {
    const i = SPEEDS.findIndex((x) => x >= state.speed - 0.001);
    state.speed = SPEEDS[(i + 1) % SPEEDS.length];
    b.textContent = `${state.speed}×`;
    try { await api('/api/settings', { method: 'PUT', body: { speechSpeed: state.speed } }); settings.speechSpeed = state.speed; } catch (e) { toast(e.message); }
  };
  return b;
}
// A voice menu with a play button beside it.
function voicePicker(list, value, onchange, { withDefault = true, defaultId } = {}) {
  let cur = normVoice(value);
  const play = h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Hear this voice', onclick: () => previewVoice(cur || defaultId, play) }, '▶');
  const sel = voiceSelect(list, cur, (v) => { cur = v; onchange(v); }, withDefault);
  return h('div', { class: 'row voice-pick' }, sel, play);
}
const bar = (title, left, right) => h('header', { class: 'bar' }, left, typeof title === 'string' ? h('h1', {}, title) : title, right);
const back = (to = '#/') => h('button', { class: 'btn icon ghost', 'aria-label': 'Back', onclick: () => (location.hash = to) }, '‹');
function mount(...nodes) { $app.replaceChildren(...nodes); window.scrollTo(0, 0); }
function readFile(file) { return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); }); }

// ---------- sign in ----------
function lockView({ title, sub, button, onsubmit, extra }) {
  const input = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Passcode', 'aria-label': 'Passcode' });
  const err = h('div', { class: 'muted small', style: 'margin-top:10px;min-height:20px' });
  const go = async () => { err.textContent = ''; try { await onsubmit(input.value); } catch (e) { err.textContent = e.message; } };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  mount(h('div', { class: 'lock' }, h('div', { class: 'box' },
    h('div', { class: 'brand', style: 'font-size:15px' }, 'AI ', h('span', {}, 'Arcade')),
    h('h1', { style: 'margin-top:18px' }, title), h('div', { class: 'muted' }, sub), input, extra || null,
    h('button', { class: 'btn primary', onclick: go }, button), err)));
  setTimeout(() => input.focus(), 50);
}

async function boot() {
  const s = await (await fetch('/api/state', { credentials: 'same-origin' })).json();
  state.server = s;
  if (!s.configured) {
    if (!s.local) return mount(h('div', { class: 'lock' }, h('div', { class: 'box' }, h('h1', {}, 'Set up on the Mac first'), h('p', { class: 'muted' }, 'Open the console once on the MacBook to create your passcode.'))));
    return lockView({
      title: 'Create a passcode', sub: 'You will use it to open your private arcade on this Mac.', button: 'Save passcode',
      onsubmit: async (v) => { await api('/api/setup', { method: 'POST', body: { passcode: v } }); boot(); },
    });
  }
  if (!s.authed) {
    return lockView({ title: 'Welcome back', sub: 'Enter your passcode.', button: 'Open',
      onsubmit: async (v) => { await api('/api/login', { method: 'POST', body: { passcode: v } }); boot(); } });
  }
  if (state.profile === 'sandbox' && !s.sandboxOpen) setProfile('general');
  route();
}

// ---------- library ----------
async function libraryView() {
  const [chars, chats, founder] = await Promise.all([api('/api/characters'), api('/api/chats'), api('/api/player')]);
  const profilePill = h('button', { class: 'pill on', onclick: () => switchProfile() }, state.profile === 'sandbox' ? (state.server.passwordless ? 'Sandbox' : 'Sandbox · lock') : 'Everyday');
  const grid = h('div', { class: 'grid' },
    founder ? h('div', {class:'cart player-card',onclick:()=>location.hash='#/player'},portrait(founder),h('div',{class:'meta'},h('b',{},founder.name),h('small',{},'You · Founder'))) : null,
    h('div', { class: 'cart special', onclick: () => (location.hash = '#/c/direct') }, h('div', { class: 'ph' }, '✦'), h('div', { class: 'meta' }, h('b', {}, 'Direct chat'), h('small', {}, 'Talk to a model with no character'))),
    h('div', { class: 'cart special', onclick: () => (location.hash = '#/new') }, h('div', { class: 'ph' }, '+'), h('div', { class: 'meta' }, h('b', {}, 'New character'), h('small', {}, 'Describe, import or bring one from SillyTavern'))),
    null,
    chars.map((c) => h('div', { class: 'cart', onclick: () => (location.hash = '#/c/' + c.id) }, portrait(c), h('div', { class: 'meta' }, h('b', {}, c.name), h('small', {}, c.tagline)),
      h('button', { class: 'cart-x', 'aria-label': 'Delete ' + c.name, onclick: (e) => { e.stopPropagation(); confirmDelete(c); } }, '×'))));
  const byId = Object.fromEntries(chars.map((c) => [c.id, c]));
  mount(
    bar(h('h1', { class: 'brand' }, 'AI ', h('span', {}, 'Arcade')), null,
      h('div', { class: 'row' }, profilePill, h('button', { class: 'btn icon ghost', 'aria-label': 'Settings', onclick: () => (location.hash = '#/admin') }, '⚙'))),
    h('div', { class: 'wrap' }, grid,
      chats.length ? h('div', {}, h('div', { class: 'section-title' }, 'Recent conversations'),
        chats.slice(0, 6).map((c) => chatItem(c, byId[c.character_id]))) : null));
}
function confirmDelete(c) {
  const close = () => { box.close(); box.remove(); };
  const box = h('dialog', { class: 'confirm', oncancel: () => box.remove() },
    h('b', {}, `Delete ${c.name}?`),
    h('p', { class: 'muted' }, 'This can’t be undone. Your past conversations are kept.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn', autofocus: 'autofocus', onclick: close }, 'No'),
      h('button', { class: 'btn danger', onclick: async () => {
        close();
        try { await api('/api/characters/' + c.id, { method: 'DELETE' }); await libraryView(); toast('Deleted'); }
        catch (e) { toast(e.message); }
      } }, 'Yes, delete')));
  document.body.append(box);
  box.showModal();
}
function chatItem(c, ch) {
  const when = new Date(c.updated_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return h('div', { class: 'list-item', onclick: () => (location.hash = '#/chat/' + c.id) },
    h('div', { style: 'width:42px;height:42px;border-radius:50%;overflow:hidden;flex:none;display:grid;place-items:center' }, portrait(ch || { name: '✦' })),
    h('div', { class: 'grow' }, h('div', {}, h('b', {}, c.title), ' ', h('span', { class: 'muted small' }, when)), h('div', { class: 'muted small' }, c.last || 'No messages yet')));
}
async function switchProfile() {
  if (state.server.passwordless) {
    if (state.profile !== 'sandbox' && !adultOk()) return adultNotice();
    setProfile(state.profile === 'sandbox' ? 'general' : 'sandbox');
    if (location.hash === '#/' || !location.hash) return route();
    location.hash = '#/'; return;
  }
  if (state.profile === 'sandbox') { await api('/api/sandbox/lock', { method: 'POST' }); setProfile('general'); state.server.sandboxOpen = false; toast('Sandbox profile locked'); return route(); }
  location.hash = '#/gate';
}

// ---------- sandbox gate ----------
const adultOk = () => { try { return localStorage.getItem('adultOk') === '1'; } catch { return false; } };
function adultNotice() {
  mount(bar('Sandbox', back()), h('div', { class: 'wrap' }, h('div', { class: 'card stack' },
    h('b', {}, 'Adults only (18+)'),
    h('div', {}, 'The Sandbox can use adult language and mature themes. Replies come from the local model you choose and can be unpredictable.'),
    h('button', { class: 'btn primary', onclick: () => { try { localStorage.setItem('adultOk', '1'); } catch {} setProfile('sandbox'); location.hash = '#/'; route(); } }, 'I am 18 or older'),
    h('button', { class: 'btn ghost', onclick: () => route() }, 'Go back'))));
}
function gateView() {
  const s = state.server;
  if (s.passwordless) { if (!adultOk()) return adultNotice(); setProfile('sandbox'); location.hash = '#/'; return; }
  if (!s.sandboxConfigured) {
    const tick = h('input', { type: 'checkbox', id: 'confirmed', style: 'width:22px;height:22px' });
    lockView({
      title: 'Sandbox workspace', sub: 'A separate library, chats and memory, kept apart from everyday use. Create a second passcode for it.', button: 'Create and open',
      extra: h('label', { class: 'row small', style: 'justify-content:center;margin-top:14px;gap:8px', for: 'confirmed' }, tick, 'I understand this workspace is stored separately'),
      onsubmit: async (v) => { await api('/api/sandbox/setup', { method: 'POST', body: { passcode: v, confirmed: tick.checked } }); s.sandboxConfigured = true; s.sandboxOpen = true; setProfile('sandbox'); location.hash = '#/'; },
    });
  } else {
    lockView({ title: 'Sandbox workspace', sub: 'Enter its passcode. It locks again after 30 idle minutes.', button: 'Open',
      onsubmit: async (v) => { await api('/api/sandbox/unlock', { method: 'POST', body: { passcode: v } }); s.sandboxOpen = true; setProfile('sandbox'); location.hash = '#/'; } });
  }
  $app.querySelector('.box').append(h('button', { class: 'btn ghost', onclick: () => (location.hash = '#/') }, 'Back to everyday'));
}

// ---------- player card ----------
async function playerView() {
  const p=await api('/api/player');
  const name=h('input',{type:'text',value:p?.name||'',maxlength:100,'aria-label':'Player name'});
  const role=h('input',{type:'text',value:p?.role||'',maxlength:200,'aria-label':'Player role'});
  const bio=h('textarea',{rows:4,maxlength:1600,'aria-label':'Player biography'},p?.bio||'');
  const shared=h('input',{type:'checkbox',checked:!!p?.shared,'aria-label':'Share player context','style':'width:25px;height:25px;accent-color:var(--accent)'});
  const save=h('button',{class:'btn primary',onclick:async()=>{
    save.disabled=true;try{await api('/api/player',{method:'PUT',body:{name:name.value,role:role.value,bio:bio.value,shared:shared.checked}});toast('Player card saved');await playerView();}
    catch(e){toast(e.message);save.disabled=false;}
  }},'Save player card');
  mount(bar('Player card',back()),h('div',{class:'wrap'},h('div',{class:'hero'},p?pictureEditor(h('div',{class:'portrait'},portrait(p||{name:'You'})),!!p.avatar,
      (avatar)=>api('/api/player/portrait',{method:'PUT',body:{avatar}}),
      ()=>api('/api/player/portrait',{method:'DELETE'})):h('div',{class:'portrait'},portrait(p||{name:'You'})),h('div',{},h('h2',{},p?.name||'You'),h('div',{class:'muted'},p?.role||'Player'),h('div',{class:'small muted'},'Your identity in the Arcade universe. Not an AI character.'))),
    h('div',{class:'card stack'},h('div',{},h('label',{class:'f'},'Name'),name),h('div',{},h('label',{class:'f'},'Role'),role),h('div',{},h('label',{class:'f'},'Biography'),bio),
      h('label',{class:'row small'},shared,'Share this bio with characters in Everyday and Sandbox'),h('div',{class:'small muted'},'Only include information you want the local models to receive. This is separate from private chat history.'),save),
    p?h('div',{class:'row',style:'margin-top:16px'},h('a',{class:'btn ghost',href:'/api/player/export'},'Export PNG player card'),h('a',{class:'btn ghost',href:'/api/player/export?format=json'},'Export JSON')):null));
}

// ---------- character sheet ----------
async function characterView(id) {
  const direct = id === 'direct';
  const [c, ms, vs, settings, chats] = await Promise.all([
    direct ? null : api('/api/characters/' + id), models(), voices().catch(() => []), api('/api/settings'),
    api('/api/chats?character=' + (direct ? 'direct' : id)),
  ]);
  let model = c?.model || (ms.some(m => m.id === settings.defaultModel) ? '' : (ms[0]?.id || ''));
  let voice = c?.voice || '';
  const start = async () => {
    const r = await api('/api/chats', { method: 'POST', body: { character_id: direct ? null : id, model: model || null, voice: voice || null } });
    location.hash = '#/chat/' + r.id;
  };
  const save = (patch) => !direct && api('/api/characters/' + id, { method: 'PUT', body: patch }).catch((e) => toast(e.message));
  const defModel = ms.find((m) => m.id === settings.defaultModel)?.label || 'none set';
  const sandboxBtn = !direct && state.profile === 'general' && state.server.sandboxOpen
    ? h('button', { class:'btn', style:'width:100%', onclick: async () => {
        if (!adultOk()) return adultNotice();
        sandboxBtn.disabled = true;
        try {
          const r = await api('/api/characters/' + id + '/sandbox-copy', {method:'POST'});
          toast(r.existing ? 'Opening existing Sandbox character' : 'Separate Sandbox character created');
          setProfile('sandbox'); location.hash = '#/c/' + r.id;
        } catch(e) { toast(e.message); sandboxBtn.disabled = false; }
      } }, c.sandboxCopy ? 'Open in Sandbox' : 'Add to Sandbox') : null;
  mount(
    bar(direct ? 'Direct chat' : c.name, back(), direct ? null : h('button', { class: 'btn icon ghost', 'aria-label': 'Edit', onclick: () => (location.hash = '#/edit/' + id) }, '✎')),
    h('div', { class: 'wrap' },
      h('div', { class: 'hero' }, direct ? h('div', { class: 'portrait' }, portrait({ name: '✦' })) : pictureEditor(h('div', { class: 'portrait' }, portrait(c)), !!c.avatar,
        (avatar) => api('/api/characters/' + id, { method: 'PUT', body: { avatar } }),
        () => api('/api/characters/' + id, { method: 'PUT', body: { removeAvatar: true } })),
        h('div', {}, h('h2', { style: 'margin:0 0 6px' }, direct ? 'Direct chat' : c.name),
          h('div', { class: 'muted' }, direct ? 'A plain conversation with the model, no character.' : c.tagline || ''),
          !direct && c.tags?.length ? h('div', { class: 'muted small', style: 'margin-top:6px' }, c.tags.slice(0, 6).join(' · ')) : null)),
      h('div', { class: 'card steps' },
        h('div', { class: 'step' }, h('div', {}, h('label', { class: 'f' }, `Model (default: ${defModel})`), modelSelect(ms, model, (v) => { model = v; save({ model: v }); }))),
        h('div', { class: 'step' }, h('div', {}, h('label', { class: 'f' }, 'Voice ', h('a', { href: '#/voices', class: 'muted' }, '· browse all')),
          voicePicker(vs, voice, (v) => { voice = v; save({ voice: v }); }, { defaultId: settings.defaultVoice }))),
        h('div', { class: 'step' }, h('button', { class: 'btn primary', style: 'width:100%', onclick: start }, 'Start a new conversation'))),
      sandboxBtn ? h('div', {class:'card stack'}, sandboxBtn, h('div', {class:'small muted'}, c.sandboxCopy ? 'Your existing Sandbox character opens unchanged.' : 'Copies the character and portrait, not conversations or memories.')) : null,
      chats.length ? h('div', {}, h('div', { class: 'section-title' }, 'Continue'), chats.slice(0, 10).map((x) => chatItem(x, c))) : null,
      direct ? null : h('div', { class: 'row', style: 'margin-top:20px' },
        h('a', { class: 'btn ghost', href: `/api/characters/${id}/export?format=png${state.profile === 'sandbox' ? '&p=sandbox' : ''}` }, 'Export PNG card'),
        h('a', { class: 'btn ghost', href: `/api/characters/${id}/export?format=json${state.profile === 'sandbox' ? '&p=sandbox' : ''}` }, 'Export JSON'),
        h('button', { class: 'btn ghost', onclick: () => (location.hash = '#/memory/' + id) }, 'Memories'))));
}

// ---------- character relationships and boundaries ----------
function boundaryLine(label, text, cls) {
  return h('div', {class:'boundary-line'}, h('span', {class:'boundary-tag '+cls}, label), h('div', {class:'small boundary-value'}, text || 'Not specified'));
}
const preferenceFields=[
  ['appearance','Appearance & personal style','For example: casual, formal, practical, colorful',300],
  ['confidence','Personal confidence','Features or personal qualities the character appreciates about themselves',300],
  ['attraction','Attraction & appreciation','Qualities they appreciate in others',300],
  ['affection','Communication preferences','Words of affirmation, quality time, acts of service, thoughtful gifts, affectionate touch',300],
  ['dialogue','Preferred dialogue tone','For example: romantic, direct, playful, discreet, poetic; words they welcome or avoid',300]
];
function relationshipSummary(c) {
  const saved = normalizeRelationshipProfile(c.card?.relationship_profile);
  const draft = saved || suggestedRelationship(c.name);
  return h('div', {class:'card stack boundary-card'},
    h('div', {class:'row'}, h('b', {class:'grow'}, 'Character preferences'), h('button', {class:'btn ghost', onclick:()=>location.hash='#/boundaries/'+c.id}, saved ? 'Edit' : 'Review')),
    h('div', {class:'row'}, h('span', {class:'pill on'}, draft.archetype || 'Unspecified'), h('span', {class:'small muted'}, saved ? 'Configured' : 'Suggested · not saved')),
    h('div', {class:'small muted'}, [draft.style,draft.pace,draft.initiative].filter(Boolean).join(' · ')),
    ...preferenceFields.filter(([key])=>draft[key]).map(([key,label])=>h('div',{class:'small'},h('b',{},label+': '),draft[key])),
    boundaryLine('Yes',draft.yes,'yes'),
    boundaryLine('Maybe',draft.maybe,'maybe'),
    boundaryLine('No',draft.no,'no'));
}
function relationshipSelect(value) {
  const list = ARCHETYPES.includes(value) ? ARCHETYPES : [...ARCHETYPES,value];
  return h('select', {'aria-label':'Archetype'}, list.map(v=>h('option',{value:v,selected:v===value},v)));
}
async function relationshipView(id) {
  if(state.profile!=='sandbox'){location.hash='#/';return;}
  const c=await api('/api/characters/'+id);
  const configured=normalizeRelationshipProfile(c.card?.relationship_profile);
  const initial=configured||suggestedRelationship(c.name);
  const sel=relationshipSelect(initial.archetype||'Unspecified');
  const fields=[
    ...preferenceFields,
    ['style','Communication style','How the character speaks and relates',240],
    ['pace','Pace','How quickly trust and closeness develop',160],
    ['initiative','Initiative','How the character initiates or responds',160],
    ['yes','Yes · comfortable','Activities or kinds of interaction the character welcomes',600],
    ['maybe','Maybe · discuss first','Uncertain preferences, new situations and check-ins',600],
    ['no','No · firm limits','What the character declines; no pressure or ignored limits',600],
    ['continuity','Character continuity','Distinctive personality traits to preserve as situations change',400]
  ];
  const inputs=Object.fromEntries(fields.map(([k,label,placeholder,max])=>[k,h('textarea',{rows:k==='style'||k==='pace'||k==='initiative'?2:3,'aria-label':label,placeholder,maxlength:max,class:'boundary-input'},initial[k]||'')]));
  const load=h('button',{class:'btn ghost',onclick:()=>{
    const p=relationshipPreset(sel.value);
    for(const [key,input] of Object.entries(inputs))if(!preferenceFields.some(([field])=>field===key))input.value=p[key]||'';
    toast('Template loaded for review; not saved');
  }},'Load archetype template');
  const save=h('button',{class:'btn primary',onclick:async()=>{
    save.disabled=true;
    try{
      const profile={archetype:sel.value,...Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value]))};
      await api('/api/characters/'+id+'/relationship',{method:'PUT',body:{profile}});
      toast('Boundary profile saved');location.hash='#/c/'+id;
    }catch(e){toast(e.message);save.disabled=false;}
  }},'Save boundary profile');
  mount(bar('Boundaries · '+c.name,back('#/c/'+id)),h('div',{class:'wrap'},
    h('div',{class:'hero'},h('div',{class:'portrait'},portrait(c)),h('div',{},h('h2',{},c.name),h('div',{class:'muted small'},configured?'Edit your saved preferences.':'Review this suggested starting point or create your own.'))),
    h('div',{class:'card stack'},h('label',{class:'f'},'Archetype'),sel,load,
      ...fields.map(([key,label])=>h('div',{},h('label',{class:'f'},label),inputs[key])),
      h('div',{class:'small muted'},'Optional preferences are fictional and remain editable; they are separate from Everyday. Do not assume preferences not explicitly stated.'),save)));
}
async function bulkBoundaryView() {
  if(state.profile!=='sandbox'){location.hash='#/';return;}
  const chars=await api('/api/characters');
  const pending=chars.filter(c=>!c.relationshipConfigured), configured=chars.filter(c=>c.relationshipConfigured);
  const choices=pending.map(c=>{
    const suggested=suggestedRelationship(c.name);
    const check=h('input',{type:'checkbox','aria-label':'Select '+c.name,class:'boundary-check'});
    const select=relationshipSelect(suggested.archetype);
    select.setAttribute('aria-label','Archetype for '+c.name);
    const info=h('div',{class:'small muted'},suggested.style+' · '+suggested.pace);
    select.onchange=()=>{const p=relationshipPreset(select.value);info.textContent=p.style+' · '+p.pace;};
    const card=h('div',{class:'boundary-bulk-item'},h('div',{class:'row'},check,h('b',{class:'grow'},c.name),h('button',{class:'btn ghost',onclick:()=>location.hash='#/boundaries/'+c.id},'Review')),select,info);
    return {c,check,select,suggested,card};
  });
  const summary=h('div',{class:'muted small'},pending.length+' to review · '+configured.length+' configured');
  const selectSuggested=h('button',{class:'btn',onclick:()=>{for(const x of choices)x.check.checked=x.select.value!=='Unspecified';}},'Select named suggestions');
  const save=h('button',{class:'btn primary',onclick:async()=>{
    const selected=choices.filter(x=>x.check.checked);
    if(!selected.length)return toast('Select at least one character');
    if(!confirm('Apply the shown archetype templates to '+selected.length+' selected unconfigured characters? Existing saved profiles will not change.'))return;
    save.disabled=true;let ok=0,existing=0;
    for(const x of selected) {
      const profile=x.select.value===x.suggested.archetype?x.suggested:relationshipPreset(x.select.value);
      try {const r=await api('/api/characters/'+x.c.id+'/relationship',{method:'PUT',body:{profile,onlyIfUnset:true}});if(r.existing)existing++;else ok++;}catch(e){toast(e.message);}
    }
    toast('Saved '+ok+' profiles'+(existing?' · '+existing+' existing preserved':''));bulkBoundaryView();
  }},'Apply selected templates');
  mount(bar('Character boundaries',back()),h('div',{class:'wrap'},
    h('div',{class:'card stack'},h('b',{},'Review character profiles'),summary,h('div',{class:'small muted'},'Suggestions are editable starting points, not assumed personal preferences. Apply only the cards you choose.'),pending.length?h('div',{class:'row'},selectSuggested,save):null,
      ...choices.map(x=>x.card),pending.length?null:h('div',{class:'small muted'},'All profiles have been configured.')),
    configured.length?h('div',{class:'card stack'},h('b',{},'Configured characters'),...configured.map(c=>h('div',{class:'list-item'},h('div',{class:'grow'},h('b',{},c.name),h('div',{class:'muted small'},c.relationshipArchetype||'Custom')),h('button',{class:'btn ghost',onclick:()=>location.hash='#/boundaries/'+c.id},'Edit')))):null));
}

// ---------- create / import ----------
async function newView(section) {
  const ms = await models();
  const settings = await api('/api/settings');
  let draftModel = ms.some(m => m.id === settings.defaultModel) ? settings.defaultModel : (ms[0]?.id || '');
  const desc = h('textarea', { placeholder: 'For example: A retired lighthouse keeper on a Scottish island, warm and a little gruff, who loves tea, weather and old sea stories.', rows: 6 });
  const out = h('div');
  const draftBtn = h('button', { class: 'btn primary', onclick: async () => {
    if (!desc.value.trim()) return toast('Describe the character first');
    draftBtn.disabled = true; draftBtn.textContent = 'Writing the profile…';
    try { const r = await api('/api/draft', { method: 'POST', body: { description: desc.value, model: draftModel } }); out.replaceChildren(editor(r.card, { voice: r.voice })); }
    catch (e) { toast(e.message); }
    finally { draftBtn.disabled = false; draftBtn.textContent = 'Create from description'; }
  } }, 'Create from description');
  const file = h('input', { type: 'file', accept: '.png,.json,.md,.txt,image/png,application/json,text/plain,text/markdown', style: 'display:none', onchange: async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (/\.(md|txt)$/i.test(f.name)) { desc.value = await f.text(); toast('Loaded into the description. Tap Create.'); return; }
    const data = (await readFile(f)).split(',')[1];
    try { const r = await api('/api/import', { method: 'POST', body: { filename: f.name, data } }); toast('Imported'); location.hash = '#/c/' + r.id; }
    catch (err) { toast(err.message); }
  } });
  const stList = h('div', { class: 'muted small' }, 'Looking…');
  const loadLibraries = () => api('/api/sillytavern').then((list) => {
    if (!list.length) return stList.replaceChildren(h('div', {}, 'No character folders found for this profile.'));
    const groups = [...new Set(list.map((x) => x.label))];
    const existing = new Set(list.filter(x => x.imported).map(x => x.name.toLowerCase()));
    const unique = new Map();
    for (const x of list.filter(x => !x.imported && !existing.has(x.name.toLowerCase()))) {
      const key = x.name.toLowerCase();
      if (!unique.has(key) || (x.verified && !unique.get(key).verified)) unique.set(key, x);
    }
    const waiting = [...unique.values()];
    const all = h('button', { class: 'btn primary', onclick: async () => {
      all.disabled = true;
      let n = 0, ok = 0;
      for (const x of waiting) { all.textContent = `Importing ${++n} of ${waiting.length}…`; try { await api('/api/sillytavern/import', { method: 'POST', body: { id: x.id } }); ok++; } catch (e) { toast(e.message); } }
      toast(`Imported ${ok} of ${n}`); loadLibraries();
    } }, `Import all ${waiting.length}`);
    stList.replaceChildren(
      ...(waiting.length > 1 ? [all] : []),
      ...groups.flatMap((g) => [h('div', { class: 'group-label' }, g), ...list.filter((x) => x.label === g).map((x) => h('div', { class: 'list-item' },
        h('div', { class: 'grow' }, h('div', {}, x.name), h('div', { class: 'muted small' },
          x.imported ? 'Already in your library' : (x.verified ? 'Matches the export manifest · original stays as it is' : 'Copied in; the original stays as it is'))),
        x.imported ? null : h('button', { class: 'btn', onclick: async () => { try { const r = await api('/api/sillytavern/import', { method: 'POST', body: { id: x.id } }); location.hash = '#/c/' + r.id; } catch (e) { toast(e.message); } } }, 'Import')))]));
  }).catch((e) => stList.replaceChildren(e.message));
  loadLibraries();
  mount(bar('New character', back()), h('div', { class: 'wrap' },
    ...quickPicker(ms),
    h('details', { class: 'card' }, h('summary', {}, h('b', {}, 'Set every detail by hand')), builder()),
    h('div', { class: 'card stack' }, h('b', {}, 'Or describe one in words'), desc,
      h('div', {}, h('label', { class: 'f' }, 'Model that writes the profile'), modelSelect(ms, draftModel, (v) => (draftModel = v), false)), draftBtn, out),
    h('div', { class: 'card stack' }, h('b', {}, 'Import a file'), h('div', { class: 'muted small' }, 'Character Card V2 or V3 (JSON or PNG), or a Markdown/text description. The original file is kept as it was.'),
      h('button', { class: 'btn', onclick: () => file.click() }, 'Choose file…'), file),
    h('div', { class: 'card stack' }, h('b', {}, 'From your card folders'), stList)));
}

function quickPicker(ms) {
  const q = { name: '', gender: 'Woman', archetype: 'Romantic', rating: 'PG-13', line: '' };
  const ratings = Object.keys(RATINGS).filter((r) => r !== 'R' || state.profile === 'sandbox');
  const shown = h('textarea', { rows: 8, readonly: true, 'aria-label': 'Your prompt' });
  const refresh = () => (shown.value = outsidePrompt(q));
  const pick = h('div', { class: 'stack' }), paste = h('textarea', { rows: 4, placeholder: 'Paste the AI\'s answer here', 'aria-label': 'Paste the answer' });
  const chip = (on, text, onclick) => h('button', { type: 'button', class: 'btn chip' + (on ? ' primary' : ''), 'aria-pressed': String(on), onclick }, (on ? '✓ ' : '') + text);
  const row = (kids) => h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' }, kids);
  const save = async (btn, make) => {
    btn.disabled = true;
    try {
      const card = make();
      const r = await api('/api/characters', { method: 'POST', body: { card, model: pickModel(ms, q.rating) } });
      toast('Saved'); location.hash = '#/c/' + r.id;
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
  const name = h('input', { type: 'text', maxlength: '60', placeholder: 'Name (optional)', 'aria-label': 'Name', oninput: (e) => { q.name = e.target.value; refresh(); } });
  const line = h('input', { type: 'text', maxlength: '300', placeholder: 'Anything else? e.g. sarcastic chef, lowercase texts', 'aria-label': 'Anything else', oninput: (e) => { q.line = e.target.value; refresh(); } });
  const create = h('button', { type: 'button', class: 'btn primary', onclick: () => save(create, () => quickCard(q)) }, 'Create character');
  function draw() {
    pick.replaceChildren(
      h('label', { class: 'f' }, 'Rating'), row(ratings.map((r) => chip(q.rating === r, r, () => { q.rating = r; draw(); }))),
      h('div', { class: 'small muted' }, RATINGS[q.rating][1] + (ratings.includes('R') ? '' : '. R is in the Sandbox profile.')),
      row(['Woman', 'Man', 'Nonbinary'].map((g) => chip(q.gender === g, g, () => { q.gender = g; draw(); }))),
      h('label', { class: 'f' }, 'You text: "I had a long day." Tap the reply you like.'),
      ...ARCH.map((a) => h('button', { type: 'button', class: 'btn' + (q.archetype === a[0] ? ' primary' : ''), 'aria-pressed': String(q.archetype === a[0]), style: 'display:block;width:100%;text-align:left;white-space:normal;height:auto;padding:12px 14px', onclick: () => { q.archetype = a[0]; draw(); } },
        h('b', {}, (q.archetype === a[0] ? '✓ ' : '') + a[0]), h('div', {}, '“' + sample(a, q.rating) + '”'))),
      name, line, create);
    refresh();
  }
  draw();
  const copy = h('button', { type: 'button', class: 'btn', onclick: async () => {
    try { await navigator.clipboard.writeText(shown.value); toast('Prompt copied'); }
    catch { shown.select(); toast('Press Command+C to copy'); }
  } }, 'Copy prompt');
  const use = h('button', { type: 'button', class: 'btn primary', onclick: () => save(use, () => fromPaste(paste.value, q.rating)) }, 'Use this answer');
  return [
    h('div', { class: 'card stack' }, h('b', {}, 'Pick a character'), pick),
    h('div', { class: 'card stack' }, h('b', {}, 'Or let your own AI write it'),
      h('div', { class: 'small muted' }, 'Copy this prompt into any AI you like, then paste its answer back below.'),
      shown, copy, paste, use),
  ];
}

function builder() {
  const c = defaults();
  const adultRoom = state.profile === 'sandbox'; // Mature is offered only in the Sandbox workspace
  const box = h('div', { class: 'stack' });
  const chips = (key, label, options, many) => h('div', {}, h('label', { class: 'f' }, label), h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' }, options.map((o) => {
    const on = many ? c[key].includes(o) : c[key] === o;
    return h('button', { type: 'button', class: 'btn chip' + (on ? ' primary' : ''), 'aria-pressed': String(on), onclick: () => {
      c[key] = many ? (on ? c[key].filter((x) => x !== o) : [...c[key], o]) : o; draw();
    } }, (on ? '✓ ' : '') + o);
  })));
  const meter = ([key, label, words]) => {
    const now = h('span', { class: 'small muted' }, words[c[key] - 1]);
    return h('div', {}, h('label', { class: 'f' }, label + ': ', now),
      h('input', { type: 'range', min: '1', max: '5', step: '1', value: String(c[key]), 'aria-label': label, style: 'width:100%', oninput: (e) => { c[key] = +e.target.value; now.textContent = words[c[key] - 1]; } }));
  };
  const name = h('input', { type: 'text', maxlength: '60', placeholder: 'Name', 'aria-label': 'Name', oninput: (e) => (c.name = e.target.value) });
  const age = h('input', { type: 'number', min: '21', max: '99', value: String(c.age), 'aria-label': 'Age', onchange: (e) => { c.age = Math.min(99, Math.max(21, Math.round(+e.target.value) || 30)); e.target.value = c.age; } });
  const save = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    if (!c.name.trim()) return toast('Give the character a name');
    save.disabled = true;
    try { const r = await api('/api/characters', { method: 'POST', body: { card: buildCard(c) } }); toast('Saved'); location.hash = '#/c/' + r.id; }
    catch (e) { toast(e.message); save.disabled = false; }
  } }, 'Create character');
  function draw() {
    const mature = c.rating === 'Mature';
    const roles = CHOICES.role[1].filter((r) => mature || r !== 'Romantic partner');
    if (!roles.includes(c.role)) c.role = 'Friend';
    box.replaceChildren(name,
      h('div', {}, h('label', { class: 'f' }, 'Age (21 and over)'), age),
      adultRoom ? chips('rating', 'Audience', ['General', 'Mature'], false) : h('div', { class: 'small muted' }, 'General audience. Switch to Sandbox to make a mature character.'),
      ...Object.entries(CHOICES).map(([k, [label, options, many]]) => chips(k, label, k === 'role' ? roles : options, many)),
      ...METERS.map(meter), ...(mature ? [meter(FLIRT)] : []), save);
  }
  draw();
  return box;
}

function editor(card, { voice, id } = {}) {
  const fields = [['name', 'Name', 'text'], ['description', 'Who they are', 'area'], ['personality', 'Personality and way of speaking', 'area'], ['scenario', 'Scenario', 'area'], ['first_mes', 'Opening line', 'area'], ['mes_example', 'Example dialogue (optional)', 'area'], ['system_prompt', 'Behaviour instructions (optional)', 'area'], ['post_history_instructions', 'Reminder sent every turn (optional)', 'area']];
  const inputs = {};
  let avatar = null;
  const pic = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', onchange: async (e) => { avatar = await readFile(e.target.files[0]); toast('Portrait ready'); } });
  const world = h('input', { type: 'text', value: card.world || '', placeholder: 'Optional: a world name shared with other characters' });
  const wrap = h('div', { class: 'stack' }, fields.map(([k, label, t]) => {
    inputs[k] = t === 'text' ? h('input', { type: 'text', value: card[k] || '' }) : h('textarea', { rows: k === 'description' ? 5 : 3 }, card[k] || '');
    return h('div', {}, h('label', { class: 'f' }, label), inputs[k]);
  }), h('div', {}, h('label', { class: 'f' }, 'Portrait'), pic), h('div', {}, h('label', { class: 'f' }, 'Shared world (lore and memories)'), world),
  h('button', { class: 'btn primary', onclick: async () => {
    const c = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
    try {
      if (id) { await api('/api/characters/' + id, { method: 'PUT', body: { card: c, avatar, world: world.value } }); location.hash = '#/c/' + id; }
      else { const r = await api('/api/characters', { method: 'POST', body: { card: c, voice, avatar } }); if (world.value) await api('/api/characters/' + r.id, { method: 'PUT', body: { world: world.value } }); location.hash = '#/c/' + r.id; }
      toast('Saved');
    } catch (e) { toast(e.message); }
  } }, id ? 'Save changes' : 'Save character'));
  return wrap;
}

async function editView(id) {
  const c = await api('/api/characters/' + id);
  mount(bar('Edit ' + c.name, back('#/c/' + id)), h('div', { class: 'wrap' },
    h('div', { class: 'card' }, editor({ ...c.card, world: c.world }, { id })),
    h('div', { class: 'card stack' }, h('b', {}, 'Lore entries'), h('div', { class: 'muted small' }, `${c.lore.length} entries from the card. They are added only when their keywords come up.`)),
    h('button', { class: 'btn danger', style: 'margin-top:20px', onclick: async () => {
      if (!confirm(`Remove ${c.name} from the library? Conversations and the original imported file are kept.`)) return;
      await api('/api/characters/' + id, { method: 'DELETE' }); location.hash = '#/';
    } }, 'Remove from library')));
}

async function memoryView(id) {
  const [c, m] = await Promise.all([api('/api/characters/' + id), api('/api/memory?character=' + id)]);
  const note = h('textarea', { rows: 2, placeholder: 'Add something to remember (for example: Your book club meets on Fridays)' });
  mount(bar('Memories · ' + c.name, back('#/c/' + id)), h('div', { class: 'wrap' },
    h('div', { class: 'card stack' }, note, h('button', { class: 'btn', onclick: async () => { await api('/api/memory', { method: 'POST', body: { character_id: id, content: note.value } }); memoryView(id); } }, 'Remember this')),
    m.summaries.map((s) => h('div', { class: 'card' }, h('b', {}, 'Story so far · ' + s.title), h('div', { class: 'muted small', style: 'white-space:pre-wrap;margin-top:6px' }, s.summary))),
    h('div', { class: 'section-title' }, `${m.memories.length} saved memories`),
    m.memories.map((x) => h('div', { class: 'list-item' }, h('div', { class: 'grow' }, h('div', { style: 'white-space:normal' }, x.content), h('div', { class: 'muted small' }, new Date(x.created_at).toLocaleDateString() + ' · ' + x.kind)),
      h('button', { class: 'btn icon ghost', 'aria-label': 'Forget', onclick: async () => { await api('/api/memory/' + x.id, { method: 'DELETE' }); memoryView(id); } }, '×')))));
}

// ---------- chat ----------
const player = new Player(() => updateControls());
let gen = null; // { controller }
let stopMic = () => {};
let updateControls = () => {};

function renderText(el, text) {
  const parts = text.split(/(\*[^*\n]+\*)/g);
  el.replaceChildren(...parts.filter(Boolean).map((p) => (/^\*[^*]+\*$/.test(p) ? h('span', { class: 'act' }, p.slice(1, -1)) : document.createTextNode(p))));
}

async function chatView(id, prefill = '') {
  const [data, ms, vs, settings] = await Promise.all([api('/api/chats/' + id), models(), voices().catch(() => []), api('/api/settings')]);
  const { chat, character } = data;
  let speakOn = localStorage.getItem('speak') ? localStorage.getItem('speak') === '1' : settings.speakByDefault;
  const log = h('div', { class: 'log' });
  const addMsg = (role, text, meta = {}) => {
    const el = h('div', { class: 'msg ' + role });
    renderText(el, text);
    if (meta.aborted) el.append(h('span', { class: 'note' }, 'Stopped'));
    else if (meta.truncated) el.append(h('span', { class: 'note' }, 'Shortened to the last full sentence'));
    log.append(el);
    return el;
  };
  for (const m of data.messages) addMsg(m.role, m.content, m.meta);
  // Follow the reply only while the reader is at the bottom; scrolling up pauses it.
  let follow = true, lastTop = 0;
  log.addEventListener('scroll', () => {
    const gap = log.scrollHeight - log.scrollTop - log.clientHeight;
    if (log.scrollTop < lastTop && gap > 1) follow = false;
    else if (gap < 40) follow = true;
    lastTop = log.scrollTop;
  }, { passive: true });
  const scroll = (force = false) => {
    if (force) follow = true;
    if (follow) log.scrollTop = log.scrollHeight;
  };

  const input = h('textarea', { rows: 1, value: prefill, placeholder: character ? `Message ${character.name}` : 'Message', 'aria-label': 'Message', enterkeyhint: 'send' });
  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, window.innerHeight * 0.4) + 'px'; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); main.click(); } });
  const main = h('button', { class: 'btn primary big', 'aria-label': 'Send' }, '↑');
  const voiceBtn = h('button', { class: 'btn voice-toggle' + (speakOn ? ' on' : ''), 'aria-label': 'Voice on or off', title: 'Voice on/off' }, speakOn ? '🔊' : '🔇');
  let audioSuppressed = false, micMode = 'idle', recorder = null, micTimer, transcription = null, leftView = false;
  const micBtn = h('button', { class: 'btn mic-toggle', type: 'button', 'aria-label': 'Start recording', title: 'Dictate a message' }, '🎙');
  const micStatus = h('div', { class: 'mic-status muted small', role: 'status' });
  const micAvailable = state.server?.stt && canRecord();
  function micUI(mode, status = '') {
    micMode = mode; micStatus.textContent = status;
    micBtn.textContent = mode === 'recording' ? '■' : mode === 'transcribing' || mode === 'starting' ? '×' : '🎙';
    micBtn.setAttribute('aria-label', mode === 'recording' ? 'Stop recording' : mode === 'idle' ? 'Start recording' : 'Cancel recording or transcription');
    micBtn.classList.toggle('recording', mode === 'recording');
  }
  function cancelMic() {
    clearTimeout(micTimer); recorder?.cancel(); recorder = null; transcription?.abort(); transcription = null; micUI('idle');
  }
  stopMic = () => { leftView = true; cancelMic(); };
  async function finishRecording() {
    clearTimeout(micTimer);
    const r = recorder;
    if (!r) return;
    recorder = null;
    const ac = new AbortController(); transcription = ac;
    micUI('transcribing', 'Transcribing locally…');
    try {
      const wav = r.stop();
      const response = await fetch('/api/transcribe', { method: 'POST', signal: ac.signal, credentials: 'same-origin',
        headers: { 'X-APC': '1', 'X-Profile': state.profile, 'Content-Type': 'application/json' }, body: JSON.stringify({ data: wav }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Transcription failed');
      if (leftView || ac.signal.aborted) return;
      if (result.text?.trim()) { input.value += (input.value.trim() ? ' ' : '') + result.text.trim(); input.dispatchEvent(new Event('input')); }
      micUI('idle', result.text?.trim() ? 'Transcript ready. Edit or send it.' : 'No speech detected. Try again.');
    } catch (err) { if (!leftView && !ac.signal.aborted) micUI('idle', err.message); }
    finally { if (transcription === ac) transcription = null; }
  }
  micBtn.onclick = async () => {
    if (micMode === 'recording') return finishRecording();
    if (micMode !== 'idle') return cancelMic();
    if (gen) return toast('Stop the current reply before recording');
    player.stop(); audioSuppressed = true;
    const r = new MicRecorder(); recorder = r; micUI('starting', 'Waiting for microphone permission…');
    try {
      await r.start();
      if (leftView || recorder !== r) { r.cancel(); return; }
      micUI('recording', 'Recording… Tap stop when finished (45 seconds max).');
      micTimer = setTimeout(finishRecording, 45000);
    } catch (err) { if (!leftView && recorder === r) { recorder = null; micUI('idle', err.message); } }
  };
  const lbl = h('div', { class: 'lbl' });
  const pauseBtn = h('button', { class: 'btn icon', 'aria-label': 'Pause or play voice' }, '❚❚');
  const stopVoice = h('button', { class: 'btn icon danger', 'aria-label': 'Stop voice' }, '■');
  const playerBar = h('div', { class: 'player' }, h('div', { style: 'font-size:22px' }, '🔊'), lbl, pauseBtn, stopVoice);

  voiceBtn.onclick = () => { speakOn = !speakOn; localStorage.setItem('speak', speakOn ? '1' : '0'); voiceBtn.textContent = speakOn ? '🔊' : '🔇'; voiceBtn.classList.toggle('on', speakOn); if (!speakOn) { if(gen?.kind === 'speech')return stopAll(); audioSuppressed = true; player.stop(); } };
  pauseBtn.onclick = () => (player.paused ? player.resume() : player.pause());
  stopVoice.onclick = () => { if(gen?.kind === 'speech')return stopAll(); audioSuppressed = true; player.stop(); };

  updateControls = () => {
    const busy = !!gen;
    main.textContent = busy ? '■' : '↑';
    main.classList.toggle('stop', busy);
    main.setAttribute('aria-label', busy ? 'Stop' : 'Send');
    playerBar.classList.toggle('show', player.active || player.paused || gen?.kind === 'speech');
    pauseBtn.disabled = !player.active;
    pauseBtn.textContent = player.paused ? '▶' : '❚❚';
    lbl.textContent = player.paused ? 'Paused' : player.current ? player.current : 'Preparing voice…';
  };

  const stopAll = () => {
    const t = performance.now();
    audioSuppressed = true;
    gen?.controller.abort();
    gen = null;
    player.stop();
    api('/api/stop', { method: 'POST' }).catch(() => {});
    console.log('interrupt (client) ms', (performance.now() - t).toFixed(1));
    updateControls();
  };

  async function readAloud(text) {
    if (!text) return toast('Type /speak followed by text to read aloud');
    if (text.length > 4000) return toast('Read aloud supports up to 4,000 characters');
    player.stop(); audioSuppressed = false; micStatus.textContent = '';
    player.unlock();  // explicit playback request, even with auto-voice off
    input.value = ''; input.style.height = 'auto';
    const controller = new AbortController();
    gen = {controller,kind:'speech'}; updateControls();
    try {
      const r=await fetch('/api/chats/'+id+'/speak',{
        method:'POST',signal:controller.signal,credentials:'same-origin',
        headers:{'X-APC':'1','X-Profile':state.profile,'Content-Type':'application/json'},
        body:JSON.stringify({text})
      });
      if (!r.ok) { const j=await r.json().catch(()=>({})); throw new Error(j.error||'Voice error '+r.status); }
      const reader=r.body.getReader(),dec=new TextDecoder();let buf='';
      for(;;){
        const {value,done}=await reader.read();if(done)break;
        buf+=dec.decode(value,{stream:true});
        let nl;
        while((nl=buf.indexOf('\n'))>=0){
          const line=buf.slice(0,nl);buf=buf.slice(nl+1);if(!line.trim())continue;
          const ev=JSON.parse(line);
          if(ev.t==='audio'&&!controller.signal.aborted&&!audioSuppressed)await player.add(ev.wav,'Reading supplied text');
          if(ev.t==='voice_error')toast(ev.error);
        }
      }
    }catch(e){if(e.name!=='AbortError')toast(e.message);}
    finally{if(gen?.controller===controller)gen=null;updateControls();}
  }

  main.onclick = async () => {
    if (gen) return stopAll();
    if (micMode !== 'idle') return toast('Finish or cancel the microphone first');
    const text = input.value.trim();
    if (!text) return;
    if (/^\/speak(?:\s|$)/i.test(text)) return readAloud(text.replace(/^\/speak\s*/i,'').trim());
    player.stop(); audioSuppressed = false; micStatus.textContent = '';
    if (speakOn) player.unlock(); // must run inside the tap on iPhone
    input.value = ''; input.style.height = 'auto';
    addMsg('user', text);
    const bubble = addMsg('assistant', '');
    bubble.classList.add('typing');
    scroll(true);
    const controller = new AbortController();
    gen = { controller };
    updateControls();
    let full = '';
    const t0 = performance.now();
    let firstAudio = null;
    try {
      const r = await fetch(`/api/chats/${id}/send`, {
        method: 'POST', signal: controller.signal, credentials: 'same-origin',
        headers: { 'X-APC': '1', 'X-Profile': state.profile, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, speak: speakOn }),
      });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'Error ' + r.status); }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          if (ev.t === 'd') { full += ev.v; renderText(bubble, full); scroll(); }
          else if (ev.t === 'audio' && !controller.signal.aborted && speakOn && !audioSuppressed) { if (firstAudio == null) firstAudio = performance.now() - t0; await player.add(ev.wav, ev.text).catch(() => toast('Voice playback failed')); }
          else if (ev.t === 'text_done') {
            bubble.classList.remove('typing'); renderText(bubble, ev.text || full);
            if (ev.truncated) bubble.append(h('span', { class: 'note' }, 'Shortened to the last full sentence'));
            // Keep Stop active until the stream and any pending voice synthesis finish.
          }
          else if (ev.t === 'error' || ev.t === 'voice_error') toast(ev.error);
          else if (ev.t === 'end') {
            const st = ev.stats;
            bubble.title = `first word ${st.ttft_s}s · ${st.gen_tok_s || '?'} tok/s${st.first_audio_s ? ' · first voice ' + st.first_audio_s + 's' : ''}`;
          }
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') toast(e.message);
      else if (full) bubble.append(h('span', { class: 'note' }, 'Stopped'));
    } finally {
      bubble.classList.remove('typing');
      if (!full && !bubble.textContent) bubble.remove();
      if (gen?.controller === controller) gen = null;
      updateControls();
    }
  };

  const menu = h('select', { class: 'pill', 'aria-label': 'More', onchange: async (e) => {
    const v = e.target.value; e.target.value = '';
    if(v==='speak'){if(gen)return toast('Stop the current reply first');if(!/^\/speak(?:\s|$)/i.test(input.value))input.value='/speak '+input.value;input.focus();input.dispatchEvent(new Event('input'));return;}
    if (v === 'undo' || v === 'retry') {
      if (gen) return toast('Stop the reply before changing this exchange');
      if (!confirm(v === 'retry' ? 'Replace the last exchange? Your last message will be restored for editing.' : 'Remove the last exchange?')) return;
      const latest = await api('/api/chats/' + id);
      const last = [...latest.messages].reverse().find(m => m.role === 'user');
      if (!last) return toast('No exchange to change');
      await api(`/api/chats/${id}/undo`, { method: 'POST' }); stopMic(); player.stop(); chatView(id, v === 'retry' ? last.content : '');
    }
    if (v === 'export') location.href = `/api/chats/${id}/export${state.profile === 'sandbox' ? '?p=sandbox' : ''}`;
    if (v === 'delete' && confirm('Delete this conversation?')) { await api('/api/chats/' + id, { method: 'DELETE' }); location.hash = character ? '#/c/' + character.id : '#/'; }
  } }, h('option', { value: '' }, '•••'), h('option', { value: 'speak' }, 'Read text aloud (/speak)'), h('option', { value: 'retry' }, 'Retry last exchange'), h('option', { value: 'undo' }, 'Undo last exchange'), h('option', { value: 'export' }, 'Export conversation'), h('option', { value: 'delete' }, 'Delete conversation'));

  const head = bar(h('h1', {}, character ? character.name : 'Direct chat'),
    h('div', { class: 'row', style: 'gap:8px' }, back(character ? '#/c/' + character.id : '#/c/direct'), h('div', { class: 'av' }, portrait(character || { name: '✦' }))), menu);
  const chips = h('div', { class: 'chips' },
    modelSelect(ms, chat.model || '', (v) => api('/api/chats/' + id, { method: 'PATCH', body: { model: v } }).then(() => api(`/api/chats/${id}/warm`, { method: 'POST' }))),
    voicePicker(vs, chat.voice || '', (v) => { api('/api/chats/' + id, { method: 'PATCH', body: { voice: v } }); if (v === 'none' && speakOn) voiceBtn.click(); },
      { defaultId: character?.voice || settings.defaultVoice }),
    speedButton(settings));
  mount(h('div', { class: 'chat' }, head, chips, log, h('div', { class: 'dock' }, playerBar, micStatus, h('div', { class: 'composer' }, voiceBtn, micAvailable ? micBtn : null, input, main))));
  scroll();
  updateControls();
  api(`/api/chats/${id}/warm`, { method: 'POST' }).catch(() => {}); // load the model and read the history while you type
}

// ---------- admin ----------
async function adminView() {
  const [s, st, ms, vs, metrics] = await Promise.all([api('/api/settings'), api('/api/status'), models(), voices().catch(() => []), api('/api/metrics')]);
  const f = {};
  const num = (k, label, help) => h('div', {}, h('label', { class: 'f' }, label), (f[k] = h('input', { type: 'number', value: s[k], step: k === 'temperature' || k === 'speechSpeed' ? '0.05' : '1' })), help ? h('div', { class: 'muted small' }, help) : null);
  f.userName = h('input', { type: 'text', value: s.userName });
  f.defaultModel = modelSelect(ms, s.defaultModel, () => {}, true); f.defaultModel.value = s.defaultModel;
  f.defaultVoice = voiceSelect(vs, s.defaultVoice, () => {}, false); f.defaultVoice.value = normVoice(s.defaultVoice);
  f.speechMode = h('select', {}, [['all', 'Read everything'], ['skip_actions', 'Skip *actions*'], ['quotes_only', 'Only "quoted" speech']].map(([v, l]) => h('option', { value: v, selected: s.speechMode === v }, l)));
  f.keepAlive = h('input', { type: 'text', value: s.keepAlive });
  f.speakByDefault = h('input', { type: 'checkbox', checked: s.speakByDefault });
  const saveBtn = h('button', { class: 'btn primary', onclick: async () => {
    const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.type === 'number' ? +el.value : el.value]));
    try { await api('/api/settings', { method: 'PUT', body }); toast('Saved'); } catch (e) { toast(e.message); }
  } }, 'Save settings');
  const oldP = h('input', { type: 'password', placeholder: 'Current passcode', autocomplete: 'current-password' });
  const newP = h('input', { type: 'password', placeholder: 'New passcode', autocomplete: 'new-password' });
  mount(bar('Settings and admin', back()), h('div', { class: 'wrap' },
    h('div', { class: 'card stack' }, h('b', {}, `Profile: ${state.profile === 'sandbox' ? 'Sandbox fiction' : 'Everyday'}`),
      h('div', {}, h('label', { class: 'f' }, 'Your name in conversations'), f.userName),
      h('div', {}, h('label', { class: 'f' }, 'Default model'), f.defaultModel),
      h('div', {}, h('label', { class: 'f' }, 'Default voice'), h('div', { class: 'row voice-pick' }, f.defaultVoice,
        h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Hear this voice', onclick: (e) => previewVoice(f.defaultVoice.value, e.currentTarget) }, '▶'))),
      h('button', { class: 'btn', type: 'button', onclick: () => (location.hash = '#/voices') }, 'Open the voice library'),
      h('label', { class: 'row small' }, f.speakByDefault, 'Speak replies by default'),
      h('div', {}, h('label', { class: 'f' }, 'What the voice reads'), f.speechMode),
      saveBtn),
    h('details', { class: 'card' }, h('summary', {}, 'Advanced: context, memory and speed'),
      h('div', { class: 'stack' },
        num('numCtx', 'Context size (tokens)', 'Keep it the same between chats; changing it makes Ollama reload the model.'),
        num('maxReply', 'Longest reply (tokens)'),
        num('windowMax', 'Messages kept word for word', 'Older ones are summarised and searched when relevant.'),
        num('memoryBudget', 'Memory and lore per turn (tokens)'),
        num('temperature', 'Creativity (temperature)'),
        num('speechSpeed', 'Voice speed'),
        h('div', {}, h('label', { class: 'f' }, 'Keep the model loaded for'), f.keepAlive),
        h('button', { class: 'btn', onclick: () => saveBtn.click() }, 'Save'))),
    h('div', { class: 'card stack' }, h('b', {}, 'Status'),
      h('div', { class: 'small' }, `Ollama: ${st.ollama} · loaded: ${st.loaded.join(', ') || 'none'}`),
      Object.values(st.voice).map((e) => h('div', { class: 'small' }, `Voice engine ${e.label}: ${e.status}${e.dtype ? ' · ' + e.dtype : ''}`)),
      h('div', { class: 'small muted' }, `Data folder: ${st.data}`),
      h('button', { class: 'btn', onclick: async () => { const r = await api('/api/backup', { method: 'POST' }); toast('Backup saved'); console.log(r.file); } }, 'Back up this profile now')),
    h('details', { class: 'card' }, h('summary', {}, `Recent speed (${metrics.length} replies)`),
      h('table', { class: 'm' }, h('tr', {}, ['Model', 'First word', 'First voice', 'Tok/s', 'Read'].map((x) => h('th', {}, x))),
        metrics.slice().reverse().slice(0, 20).map((m) => h('tr', {}, h('td', {}, (m.model || '').split('/').pop().slice(0, 22)), h('td', {}, m.ttft_s + ' s'), h('td', {}, m.first_audio_s ? m.first_audio_s + ' s' : '–'), h('td', {}, m.gen_tok_s ?? '–'), h('td', {}, (m.prompt_tokens ?? '–') + ' tok'))))),
    state.server.passwordless
      ? h('div', { class: 'card stack' }, h('b', {}, 'Profiles'), h('div', { class: 'muted small' }, 'Mac-only access · No app passcode required'),
        h('button', { class: 'btn', onclick: () => switchProfile() }, state.profile === 'sandbox' ? 'Switch to Everyday' : 'Switch to Sandbox'))
      : h('details', { class: 'card' }, h('summary', {}, 'Passcode and profiles'), h('div', { class: 'stack' },
      oldP, newP, h('button', { class: 'btn', onclick: async () => { try { await api('/api/passcode', { method: 'POST', body: { old: oldP.value, new: newP.value } }); toast('Passcode changed'); } catch (e) { toast(e.message); } } }, 'Change passcode'),
      h('button', { class: 'btn ghost', onclick: () => switchProfile() }, state.profile === 'sandbox' ? 'Lock the sandbox profile' : 'Open the sandbox profile'),
      h('button', { class: 'btn ghost', onclick: async () => { await api('/api/logout', { method: 'POST' }); boot(); } }, 'Sign out on this device')))));
}

// ---------- voice library ----------
async function voicesView() {
  const [vs, s] = await Promise.all([voices(), api('/api/settings')]);
  state.speed = s.speechSpeed || 1;
  let filter = 'english';
  let defaultVoice = normVoice(s.defaultVoice);
  const list = h('div');
  const filters = [['english', 'English'], ['Kokoro', 'Kokoro'], ['macOS', 'Mac voices'], ['other', 'Other languages']];
  const pills = h('div', { class: 'row wrap-row' }, filters.map(([k, l]) => h('button', { class: 'pill' + (k === filter ? ' on' : ''), onclick: (e) => {
    filter = k; pills.querySelectorAll('.pill').forEach((p) => p.classList.toggle('on', p === e.currentTarget)); draw();
  } }, l)));
  const speed = h('input', { type: 'range', min: '0.7', max: '1.5', step: '0.05', value: String(state.speed), 'aria-label': 'Speaking speed' });
  const speedLbl = h('span', { class: 'muted' }, `${state.speed}×`);
  speed.oninput = () => { state.speed = +speed.value; speedLbl.textContent = `${state.speed}×`; };
  speed.onchange = () => api('/api/settings', { method: 'PUT', body: { speechSpeed: state.speed } }).catch((e) => toast(e.message));
  const draw = () => {
    const shown = vs.filter((v) => filter === 'english' ? v.english : filter === 'other' ? !v.english : v.engine === filter);
    list.replaceChildren(...shown.map((v) => {
      const play = h('button', { class: 'btn icon', 'aria-label': `Hear ${v.name}`, onclick: () => previewVoice(v.id, play) }, '▶');
      const isDef = v.id === defaultVoice;
      return h('div', { class: 'list-item voice-row' }, play,
        h('div', { class: 'grow' }, h('div', {}, h('b', {}, v.name), isDef ? h('span', { class: 'badge' }, 'default') : null),
          h('div', { class: 'muted small' }, [v.gender, v.language, v.engine].filter(Boolean).join(' · '))),
        isDef ? null : h('button', { class: 'btn small-btn', onclick: async () => {
          try { await api('/api/settings', { method: 'PUT', body: { defaultVoice: v.id } }); defaultVoice = v.id; toast(`${v.name} is now the default voice`); draw(); } catch (e) { toast(e.message); }
        } }, 'Make default'));
    }));
  };
  draw();
  mount(bar('Voice library', back('#/admin')), h('div', { class: 'wrap' },
    h('div', { class: 'card stack' },
      h('div', { class: 'muted small' }, `${vs.length} voices on this Mac, all spoken locally. Tap ▶ to hear one. Pick a voice for a character on its page.`),
      h('div', {}, h('label', { class: 'f' }, 'Speaking speed for every voice'), h('div', { class: 'row' }, speed, speedLbl)),
      pills),
    list));
}

// ---------- router ----------
async function route() {
  stopMic(); stopMic = () => {};
  if (gen) { gen.controller.abort(); gen = null; }
  player.stop();
  previewer.audio?.pause();
  const hsh = location.hash.slice(1) || '/';
  const [, a, b] = hsh.split('/');
  try {
    if (!a) return await libraryView();
    if (a === 'c') return await characterView(b);
    if (a === 'player') return await playerView();
    if (a === 'chat') return await chatView(b);
    if (a === 'new') return await newView(b);
    if (a === 'edit') return await editView(b);
    if (a === 'memory') return await memoryView(b);
    if (a === 'boundaries') { location.hash = '#/'; return; } // removed from the screen
    if (a === 'admin') return await adminView();
    if (a === 'voices') return await voicesView();
    if (a === 'gate') return gateView();
    location.hash = '#/';
  } catch (e) {
    if (!e.noOllama) return toast(e.message);
    mount(bar('AI Arcade', back()), h('div', { class: 'wrap' }, h('div', { class: 'card stack' },
      h('b', {}, 'Ollama isn’t running'),
      h('div', {}, 'AI Arcade uses Ollama to run the model. Open Ollama on your computer, then try again.'),
      h('button', { class: 'btn primary', onclick: () => route() }, 'Try again'))));
  }
}
window.addEventListener('hashchange', () => state.server?.authed && route());
boot();

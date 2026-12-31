// Passcode sign-in. The passcode is created by the user on first open (only
// from this Mac). The sandbox-fiction profile has its own passcode and adult
// confirmation, and locks again after 30 idle minutes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SESSION_DAYS = 30;
const SANDBOX_IDLE_MS = 30 * 60 * 1000;

export class Auth {
  constructor(dataRoot) {
    this.file = path.join(dataRoot, 'auth.json');
    this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : { sessions: {} };
    this.fails = new Map();
  }
  save() {
    fs.writeFileSync(this.file, JSON.stringify(this.state, null, 1), { mode: 0o600 });
  }
  static hash(pass, salt = crypto.randomBytes(16).toString('hex')) {
    return { salt, hash: crypto.scryptSync(pass, salt, 64).toString('hex') };
  }
  static check(pass, rec) {
    if (!rec) return false;
    const h = crypto.scryptSync(pass, rec.salt, 64);
    return crypto.timingSafeEqual(h, Buffer.from(rec.hash, 'hex'));
  }
  get configured() { return !!this.state.main; }
  get sandboxConfigured() { return !!this.state.sandbox; }

  throttle(ip) {
    const f = this.fails.get(ip) || { n: 0, until: 0 };
    if (Date.now() < f.until) throw Object.assign(new Error('Too many tries. Wait a minute.'), { status: 429 });
  }
  fail(ip) {
    const f = this.fails.get(ip) || { n: 0, until: 0 };
    f.n++;
    if (f.n >= 5) { f.until = Date.now() + 60_000; f.n = 0; }
    this.fails.set(ip, f);
  }

  setup(pass) {
    if (this.configured) throw Object.assign(new Error('Already set up'), { status: 409 });
    if (!pass || pass.length < 6) throw Object.assign(new Error('Use at least 6 characters'), { status: 400 });
    this.state.main = Auth.hash(pass);
    this.save();
    return this.newSession();
  }
  login(pass, ip) {
    this.throttle(ip);
    if (!Auth.check(pass, this.state.main)) { this.fail(ip); throw Object.assign(new Error('Wrong passcode'), { status: 401 }); }
    return this.newSession();
  }
  changePasscode(oldPass, newPass) {
    if (!Auth.check(oldPass, this.state.main)) throw Object.assign(new Error('Wrong passcode'), { status: 401 });
    if (!newPass || newPass.length < 6) throw Object.assign(new Error('Use at least 6 characters'), { status: 400 });
    this.state.main = Auth.hash(newPass);
    this.state.sessions = {};
    this.save();
    return this.newSession();
  }
  newSession() {
    const token = crypto.randomBytes(32).toString('hex');
    const id = crypto.createHash('sha256').update(token).digest('hex');
    this.state.sessions[id] = { created: Date.now(), sandboxUntil: 0 };
    // Drop expired sessions.
    for (const [k, v] of Object.entries(this.state.sessions)) if (Date.now() - v.created > SESSION_DAYS * 864e5) delete this.state.sessions[k];
    this.save();
    return token;
  }
  session(token) {
    if (!token) return null;
    const id = crypto.createHash('sha256').update(token).digest('hex');
    const s = this.state.sessions[id];
    if (!s || Date.now() - s.created > SESSION_DAYS * 864e5) return null;
    return { id, ...s };
  }
  devSession() {
    this.state.sessions.dev ||= { created: Date.now(), sandboxUntil: 0 };
    return { id: 'dev', ...this.state.sessions.dev };
  }
  logout(token) {
    const s = this.session(token);
    if (s) { delete this.state.sessions[s.id]; this.save(); }
  }

  sandboxOpen(sess) { return !!sess && this.state.sessions[sess.id]?.sandboxUntil > Date.now(); }
  touchSandbox(sess) {
    const s = this.state.sessions[sess.id];
    if (s && s.sandboxUntil > Date.now()) s.sandboxUntil = Date.now() + SANDBOX_IDLE_MS; // in memory; saved on next write
  }
  setupSandbox(sess, pass, workspaceConfirmed) {
    if (this.sandboxConfigured) throw Object.assign(new Error('Already set up'), { status: 409 });
    if (workspaceConfirmed !== true) throw Object.assign(new Error('Separate workspace confirmation is required'), { status: 400 });
    if (!pass || pass.length < 6) throw Object.assign(new Error('Use at least 6 characters'), { status: 400 });
    this.state.sandbox = { ...Auth.hash(pass), confirmedAt: Date.now() };
    this.save();
    return this.unlockSandbox(sess, pass, 'local');
  }
  unlockSandbox(sess, pass, ip) {
    this.throttle(ip);
    if (!Auth.check(pass, this.state.sandbox)) { this.fail(ip); throw Object.assign(new Error('Wrong passcode'), { status: 401 }); }
    this.state.sessions[sess.id].sandboxUntil = Date.now() + SANDBOX_IDLE_MS;
    this.save();
  }
  lockSandbox(sess) {
    if (this.state.sessions[sess.id]) { this.state.sessions[sess.id].sandboxUntil = 0; this.save(); }
  }
}

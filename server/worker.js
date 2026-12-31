// Hood Audio online: the live globe and the suggestions inbox. One Cloudflare Worker, two Durable Objects.
// Globe: a stage name, a country, and a city and state, all sent by choice, kept only while that person is connected.
// The city comes from Cloudflare's own guess for the connection, or from what the person typed. Its position is rounded to about 10 km, so it never marks a home.
// Inbox: the words someone chose to send, the app version and the kind of computer. No names, accounts or IP addresses are stored.
import { DurableObject } from 'cloudflare:workers'; import { Fans, isFan, fans, fanAdmin } from './fans.js'; export { Fans };
const OPEN = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...OPEN } });
export default {
  async fetch(q, env) {
    const p = new URL(q.url).pathname, world = () => env.ROOM.get(env.ROOM.idFromName('world')), box = () => env.INBOX.get(env.INBOX.idFromName('inbox'));
    if (q.headers.get('Upgrade') === 'websocket') return world().fetch(q);
    if (isFan(p)) return fans(env).fetch(q);
    if (p === '/suggest') return q.method === 'OPTIONS' ? new Response(null, { status: 204, headers: OPEN }) : q.method === 'POST' ? box().fetch(q) : json({ ok: false }, 405);
    if (p === '/inbox' || p.startsWith('/inbox/')) return box().fetch(q);
    return new Response(p === '/' ? 'Hood Audio is online.' : 'Not found', { status: p === '/' ? 200 : 404 });
  },
};

const word = (s) => String(s || '').replace(/[^\p{L}\p{M}\p{N} .,'’()-]/gu, '').trim().slice(0, 40);
/** A city and state, with a rounded position. Anything finer than about 10 km is thrown away here, whatever was sent. */
export const spot = (l) => { const y = word(l?.y), a = l?.a, o = l?.o; return y && Number.isFinite(a) && Number.isFinite(o) && Math.abs(a) <= 90 && Math.abs(o) <= 180 ? { y, s: word(l.s), a: Math.round(a * 10) / 10, o: Math.round(o * 10) / 10 } : null; };
export class Room extends DurableObject {
  constructor(c, e) { super(c, e); c.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); }
  fetch(q) {
    if (this.ctx.getWebSockets().length >= 5000) return new Response('full', { status: 503 });
    const [a, b] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(b); b.serializeAttachment({ id: crypto.randomUUID().slice(0, 8), m: 0, at: 0 }); b.send(this.list()); const f = q.cf || {}, y = spot({ y: f.city, s: f.region, a: +f.latitude, o: +f.longitude }); if (y && /^[A-Z]{2}$/.test(f.country || '')) b.send(JSON.stringify({ t: 'you', c: f.country, l: y }));
    return new Response(null, { status: 101, webSocket: a });
  }
  list() { const l = []; for (const w of this.ctx.getWebSockets()) { if (w.readyState !== 1) continue; const d = w.deserializeAttachment(); if (d?.c) l.push(d.l ? [d.id, d.n, d.c, d.l.y, d.l.s, d.l.a, d.l.o] : [d.id, d.n, d.c]); if (l.length >= 1000) break; } return JSON.stringify({ t: 'all', l }); }
  async webSocketMessage(w, m) {
    const d = w.deserializeAttachment(), now = Date.now(); if (now - d.at > 60000) { d.at = now; d.m = 0; } if (++d.m > 30) return w.close(1008, 'too many messages'); w.serializeAttachment(d);
    if (typeof m !== 'string' || m.length > 300) return; let q; try { q = JSON.parse(m); } catch { return; }
    if (q?.t === 'me' && /^[A-Z]{2}$/.test(q.c)) { d.c = q.c; d.n = String(q.n || '').replace(/[^\p{L}\p{M}\p{N} .,_$&'’@!-]/gu, '').trim().slice(0, 24); d.l = spot(q.l) || undefined; } else if (q?.t === 'hide') { delete d.c; delete d.n; delete d.l; } else return;
    w.serializeAttachment(d); await this.soon();
  }
  async webSocketClose(w, code) { try { w.close(code === 1005 || code === 1006 ? 1000 : code); } catch {} await this.soon(); }
  async webSocketError() { await this.soon(); }
  async soon() { if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 1500); }
  async alarm() { const m = this.list(); for (const w of this.ctx.getWebSockets()) try { w.send(m); } catch {} }
}

const KINDS = ['Idea', 'Problem', 'Something I love'], esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`), enc = new TextEncoder(), hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const page = (body, status = 200, more = {}) => new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Hood Audio suggestions</title><style>body{background:#000;color:#f6f3ee;font:16px/1.5 system-ui,sans-serif;max-width:680px;margin:0 auto;padding:24px 16px}h1{font-size:26px}article,form.in{background:#121212;border:1px solid #2a2a2a;border-radius:12px;padding:16px;margin:12px 0}p{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0}small{color:#aaa}input{font:inherit;width:100%;box-sizing:border-box;padding:12px;border-radius:8px;border:1px solid #555;background:#000;color:#fff;margin:6px 0 12px}button{font:inherit;font-weight:700;padding:10px 16px;border:0;border-radius:8px;background:#39ff5a;color:#000}button.q{background:#2a2a2a;color:#fff}</style>${body}</html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', ...more } });

export class Inbox extends DurableObject {
  constructor(c, e) { super(c, e); this.sql = c.storage.sql; this.sql.exec('CREATE TABLE IF NOT EXISTS s (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, k TEXT, t TEXT, v TEXT, p TEXT)'); this.seen = new Map(); this.day = { d: 0, n: 0 }; this.bad = { at: 0, n: 0 }; }
  async mac(s) { const k = await crypto.subtle.importKey('raw', enc.encode(this.env.INBOX_PASSWORD), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); return hex(await crypto.subtle.sign('HMAC', k, enc.encode(s))); }
  async same(a, b) { const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', enc.encode(String(s))))); return crypto.subtle.timingSafeEqual(x, y); }
  async inside(q) { const m = /(?:^|; )ha=(\d+)\.([0-9a-f]{64})/.exec(q.headers.get('cookie') || ''); return !!m && +m[1] > Date.now() && (await this.same(m[2], await this.mac(m[1]))); }
  async fetch(q) {
    const u = new URL(q.url), p = u.pathname; if (p === '/suggest') return this.take(q);
    if ((this.env.INBOX_PASSWORD || '').length < 10) return page('<h1>Suggestions</h1><p>The inbox needs a password of 10 or more characters. Set INBOX_PASSWORD in Cloudflare, under Settings, Variables and Secrets.</p>', 503);
    if (q.method === 'POST' && q.headers.get('origin') !== u.origin) return page('<p>Not allowed.</p>', 403);
    if (q.method === 'POST' && p === '/inbox') return this.enter(q); if (!(await this.inside(q))) return this.door();
    if (p === '/inbox/fans') return fanAdmin(q, this.env, page);
    if (q.method === 'POST' && p === '/inbox/delete') { const id = +(await q.formData()).get('id'); if (Number.isInteger(id)) this.sql.exec('DELETE FROM s WHERE id = ?', id); return new Response(null, { status: 303, headers: { location: '/inbox' } }); }
    const l = [...this.sql.exec('SELECT * FROM s ORDER BY id DESC LIMIT 200')], n = this.sql.exec('SELECT COUNT(*) AS n FROM s').one().n;
    return page(`<h1>Suggestions</h1><p><a href="/inbox/fans" style="color:#39ff5a">Fan tests</a></p><p>${n ? `${n} in your inbox${n > 200 ? ', newest 200 shown' : ''}.` : 'Nothing yet.'}</p>${l.map((r) => `<article><small>${esc(r.k)} · ${new Date(r.at).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' })} · ${esc(r.p)} ${esc(r.v)}</small><p>${esc(r.t)}</p><form method="post" action="/inbox/delete"><input type="hidden" name="id" value="${r.id}"><button class="q">Delete</button></form></article>`).join('')}`);
  }
  door(say = '', status = 200) { return page(`<h1>Suggestions</h1><form class="in" method="post" action="/inbox"><label for="w">Password</label><input id="w" name="w" type="password" autocomplete="current-password" required><button>Open</button>${say ? `<p role="alert">${say}</p>` : ''}</form>`, status); }
  async enter(q) {
    const now = Date.now(); if (now - this.bad.at > 600000) this.bad = { at: now, n: 0 }; if (this.bad.n >= 10) return this.door('Too many tries. Wait ten minutes.', 429);
    let w = ''; try { w = (await q.formData()).get('w') || ''; } catch {} if (!(await this.same(w, this.env.INBOX_PASSWORD))) { this.bad.n++; return this.door('That is not the password.', 401); }
    const t = String(now + 30 * 864e5); return new Response(null, { status: 303, headers: { location: '/inbox', 'set-cookie': `ha=${t}.${await this.mac(t)}; Path=/inbox; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict` } });
  }
  async take(q) {
    // The address is only used in memory, to stop one person from flooding the inbox. It is never written down.
    const now = Date.now(), who = q.headers.get('cf-connecting-ip') || '?', d = Math.floor(now / 864e5); if (this.day.d !== d) this.day = { d, n: 0 }; if (this.seen.size > 2000) this.seen.clear();
    const mine = (this.seen.get(who) || []).filter((x) => now - x < 36e5); if (mine.length >= 10 || this.day.n >= 1000) return json({ ok: false, why: 'busy' }, 429);
    if (+(q.headers.get('content-length') || 0) > 8000) return json({ ok: false }, 413); let b; try { const s = await q.text(); if (s.length > 8000) return json({ ok: false }, 413); b = JSON.parse(s); } catch { return json({ ok: false }, 400); }
    const t = String(b?.t || '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 1500); if (!t) return json({ ok: false }, 400); mine.push(now); this.seen.set(who, mine); this.day.n++;
    this.sql.exec('INSERT INTO s (at, k, t, v, p) VALUES (?, ?, ?, ?, ?)', now, KINDS.includes(b.k) ? b.k : 'Idea', t, /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(b.v) ? b.v : '', b.p === 'Mac' ? 'Mac' : 'Windows'); this.sql.exec('DELETE FROM s WHERE id <= (SELECT MAX(id) FROM s) - 5000'); return json({ ok: true });
  }
}

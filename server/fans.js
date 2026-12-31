// Fan test: two mixes of one song behind a link that is hard to guess. People listen without knowing which is which, and vote.
// Everything sits in one Durable Object, in the free storage. No R2, no KV, nothing that can send a bill.
// Kept: the title, the two mixes until the test ends, and votes with the words people chose to write. No names, accounts or IP addresses are stored.
import { DurableObject } from 'cloudflare:workers';
const DAY = 864e5, PART = 1572864;
/** The limits. The free plan gives 5 GB of storage and 100,000 requests a day to the globe, the inbox and this together, so this keeps to a small share. */
export const MAX = { mix: 9e6, secs: 390, all: 5e8, live: 40, perDay: 40, mine: 6, votes: 500, loads: 30000, days: [3, 7, 14], after: 30 * DAY };
const OPEN = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PUT, DELETE', 'access-control-allow-headers': 'content-type, x-key', 'access-control-max-age': '86400' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...OPEN } });
const enc = new TextEncoder(), rnd = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, ''), hash = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(s))))].map((x) => x.toString(16).padStart(2, '0')).join('');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`), text = (s, n) => String(s ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, n), whole = (x, a, b) => Number.isInteger(x) && x >= a && x <= b, parts = (n) => Math.ceil(n / PART);
export const isFan = (p) => p === '/fan' || p.startsWith('/fan/') || p.startsWith('/t/');
export const fans = (env) => env.FANS.get(env.FANS.idFromName('fans'));

export class Fans extends DurableObject {
  constructor(c, e) {
    super(c, e); this.sql = c.storage.sql; this.make = new Map(); this.vote = new Map(); this.loads = null;
    // st: 0 being uploaded, 1 open, 2 over (the mixes are gone, the votes stay a while)
    for (const q of ['CREATE TABLE IF NOT EXISTS t (id TEXT PRIMARY KEY, k TEXT, n TEXT, at INTEGER, till INTEGER, st INTEGER, na INTEGER, nb INTEGER, secs INTEGER) WITHOUT ROWID', 'CREATE TABLE IF NOT EXISTS part (t TEXT, m TEXT, i INTEGER, d BLOB, PRIMARY KEY (t, m, i)) WITHOUT ROWID', 'CREATE TABLE IF NOT EXISTS vote (t TEXT, v TEXT, c TEXT, w TEXT, at INTEGER, PRIMARY KEY (t, v)) WITHOUT ROWID', 'CREATE TABLE IF NOT EXISTS day (d INTEGER PRIMARY KEY, n INTEGER, r INTEGER)']) this.sql.exec(q);
  }
  one(id) { return [...this.sql.exec('SELECT * FROM t WHERE id = ?', id)][0]; }
  /** Too many from one address in the last hour? The address is only used in memory and never written down. */
  flood(map, q, n) { const now = Date.now(), who = q.headers.get('cf-connecting-ip') || '?'; if (map.size > 3000) map.clear(); const l = (map.get(who) || []).filter((x) => now - x < 36e5); if (l.length >= n) return true; l.push(now); map.set(who, l); return false; }
  today() { const d = Math.floor(Date.now() / DAY); if (this.loads?.d !== d) { const r = [...this.sql.exec('SELECT r FROM day WHERE d = ?', d)][0]; this.loads = { d, n: r?.r || 0 }; } return this.loads; }
  async fetch(q) {
    if (q.method === 'OPTIONS') return new Response(null, { status: 204, headers: OPEN });
    const u = new URL(q.url), [, top, id, a, b] = u.pathname.split('/');
    try {
      if (top === 'inbox') return this.admin(q, u);
      if (top === 'fan' && !id) return q.method === 'POST' ? await this.create(q) : json({ ok: true, fans: 1 });
      const t = /^[\w-]{22}$/.test(id || '') ? this.one(id) : null;
      if (top === 't') { if (!t || !t.st) return a ? json({ ok: false }, 404) : gone(q, 404); if (!a) return q.method === 'GET' || q.method === 'HEAD' ? (t.st === 1 && t.till > Date.now() ? show(q, t) : gone(q, 410)) : json({ ok: false }, 405); if (t.st !== 1 || t.till <= Date.now()) return json({ ok: false, why: 'over' }, 410); if (a === 'vote' && q.method === 'POST') return await this.cast(q, u, t); if ((a === 'a' || a === 'b') && q.method === 'GET') return this.play(t, a, b); return json({ ok: false }, 404); }
      if (!t || (await hash(q.headers.get('x-key') || '')) !== t.k) return json({ ok: false }, 404);
      if (!a && q.method === 'DELETE') { this.drop(id); return json({ ok: true }); }
      if ((a === 'a' || a === 'b') && q.method === 'PUT') return await this.take(q, t, a, b);
      if (a === 'open' && q.method === 'POST') return await this.start(t);
      if (a === 'votes' && q.method === 'GET') return this.votes(t);
      return json({ ok: false }, 404);
    } catch (e) { return json({ ok: false, why: /FULL|full/.test(e?.message) ? 'full' : 'error' }, 500); }
  }
  async body(q, n) { if (+(q.headers.get('content-length') || 0) > n) return null; const r = q.body?.getReader(); if (!r) return null; const l = []; let s = 0; for (;;) { const { done, value } = await r.read(); if (done) break; s += value.length; if (s > n) { r.cancel(); return null; } l.push(value); } const o = new Uint8Array(s); let i = 0; for (const x of l) { o.set(x, i); i += x.length; } return o; }
  async create(q) {
    const raw = await this.body(q, 2000); let b; try { b = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ ok: false }, 400); }
    const n = text(b?.n, 80), now = Date.now(); if (!n || !whole(b.a, 1000, MAX.mix) || !whole(b.b, 1000, MAX.mix) || !whole(b.secs, 1, MAX.secs) || !MAX.days.includes(b.days)) return json({ ok: false, why: 'size' }, 400);
    this.sweep(); const l = this.sql.exec('SELECT COUNT(*) AS n, COALESCE(SUM(na + nb), 0) AS s FROM t WHERE st < 2').one(), d = this.today().d, made = [...this.sql.exec('SELECT n FROM day WHERE d = ?', d)][0]?.n || 0;
    if (l.n >= MAX.live || l.s + b.a + b.b > MAX.all) return json({ ok: false, why: 'full' }, 507); if (made >= MAX.perDay || this.flood(this.make, q, MAX.mine)) return json({ ok: false, why: 'busy' }, 429);
    const id = rnd(), key = rnd(), till = now + b.days * DAY; this.sql.exec('INSERT INTO t VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)', id, await hash(key), n, now, till, b.a, b.b, b.secs); this.sql.exec('INSERT INTO day VALUES (?, 1, 0) ON CONFLICT (d) DO UPDATE SET n = n + 1', d); await this.wake(); return json({ ok: true, id, key, till, part: PART });
  }
  async take(q, t, m, i) {
    const size = m === 'a' ? t.na : t.nb, k = +i; if (t.st || !/^\d{1,2}$/.test(i || '') || k >= parts(size)) return json({ ok: false }, 409); const want = Math.min(PART, size - k * PART), d = await this.body(q, want); if (!d || d.length !== want) return json({ ok: false, why: 'size' }, 400);
    if (!k && !(d[0] === 0xff && (d[1] & 0xe0) === 0xe0)) return json({ ok: false, why: 'mp3' }, 415); this.sql.exec('INSERT OR REPLACE INTO part VALUES (?, ?, ?, ?)', t.id, m, k, d); return json({ ok: true });
  }
  async start(t) { const c = this.sql.exec('SELECT COUNT(*) AS n FROM part WHERE t = ?', t.id).one().n; if (t.st === 2 || c !== parts(t.na) + parts(t.nb)) return json({ ok: false }, 409); this.sql.exec('UPDATE t SET st = 1 WHERE id = ?', t.id); await this.wake(); return json({ ok: true, till: t.till }); }
  play(t, m, i) {
    const r = /^\d{1,2}$/.test(i || '') && [...this.sql.exec('SELECT d FROM part WHERE t = ? AND m = ? AND i = ?', t.id, m, +i)][0]; if (!r) return json({ ok: false }, 404); const l = this.today(); if (l.n >= MAX.loads) return json({ ok: false, why: 'busy' }, 429); if (++l.n % 50 === 0) this.sql.exec('INSERT INTO day VALUES (?, 0, ?) ON CONFLICT (d) DO UPDATE SET r = excluded.r', l.d, l.n);
    return new Response(r.d, { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", 'cross-origin-resource-policy': 'same-origin' } });
  }
  async cast(q, u, t) {
    if (q.headers.get('origin') !== u.origin) return json({ ok: false }, 403); const raw = await this.body(q, 2000); let b; try { b = JSON.parse(new TextDecoder().decode(raw)); } catch { return json({ ok: false }, 400); } if (!/^[\w-]{22}$/.test(b?.v || '') || !['a', 'b', 'n'].includes(b.c)) return json({ ok: false }, 400);
    const old = [...this.sql.exec('SELECT 1 FROM vote WHERE t = ? AND v = ?', t.id, b.v)].length; if (!old && this.sql.exec('SELECT COUNT(*) AS n FROM vote WHERE t = ?', t.id).one().n >= MAX.votes) return json({ ok: false, why: 'full' }, 429); if (this.flood(this.vote, q, 30)) return json({ ok: false, why: 'busy' }, 429);
    this.sql.exec('INSERT OR REPLACE INTO vote VALUES (?, ?, ?, ?, ?)', t.id, b.v, b.c, text(b.w, 280), Date.now()); return json({ ok: true });
  }
  votes(t) { const o = { a: 0, b: 0, n: 0 }, l = [...this.sql.exec('SELECT c, w, at FROM vote WHERE t = ? ORDER BY at DESC', t.id)]; for (const r of l) o[r.c]++; return json({ ok: true, open: t.st === 1 && t.till > Date.now(), till: t.till, ...o, words: l.filter((r) => r.w).slice(0, 100).map((r) => ({ c: r.c, w: r.w, at: r.at })) }); }
  drop(id) { for (const x of ['part', 'vote']) this.sql.exec(`DELETE FROM ${x} WHERE t = ?`, id); this.sql.exec('DELETE FROM t WHERE id = ?', id); }
  /** Uploads that were never finished go after an hour, mixes when the test ends, votes 30 days later. */
  sweep() { const now = Date.now(); for (const r of [...this.sql.exec('SELECT id, st, at, till FROM t')]) { if ((!r.st && now - r.at > 36e5) || now > r.till + MAX.after) this.drop(r.id); else if (r.st === 1 && now >= r.till) { this.sql.exec('DELETE FROM part WHERE t = ?', r.id); this.sql.exec('UPDATE t SET st = 2 WHERE id = ?', r.id); } } this.sql.exec('DELETE FROM day WHERE d < ?', Math.floor(now / DAY) - 2); }
  async wake() { const n = Math.min(...[...this.sql.exec('SELECT st, at, till FROM t')].map((r) => (!r.st ? r.at + 36e5 : r.st === 1 ? r.till : r.till + MAX.after))); if (Number.isFinite(n)) await this.ctx.storage.setAlarm(Math.max(n + 1000, Date.now() + 1000)); }
  async alarm() { this.sweep(); await this.wake(); }
  /** For the person who runs the server: what is up right now, and a way to take it down. The inbox has already checked the password. */
  async admin(q, u) {
    if (q.method === 'POST') { const id = String((await q.formData()).get('id') || ''); if (/^[\w-]{22}$/.test(id)) this.drop(id); return new Response(null, { status: 303, headers: { location: '/inbox/fans' } }); }
    const l = [...this.sql.exec('SELECT t.*, (SELECT COUNT(*) FROM vote WHERE vote.t = t.id) AS v FROM t WHERE st < 2 ORDER BY at DESC')], mb = (n) => (n / 1e6).toFixed(1) + ' MB'; return json({ html: `<h1>Fan tests</h1><p><a href="/inbox" style="color:#39ff5a">Suggestions</a></p><p>${l.length} up now, ${mb(l.reduce((s, r) => s + r.na + r.nb, 0))} of ${mb(MAX.all)}. ${this.today().n} of ${MAX.loads} loads today.</p>${l.map((r) => `<article><small>${r.v} votes · ${mb(r.na + r.nb)} · ends ${new Date(r.till).toISOString().slice(0, 10)}</small><p>${esc(r.n)}</p><form method="post" action="/inbox/fans"><input type="hidden" name="id" value="${r.id}"><button class="q">Take it down</button></form></article>`).join('')}` });
  }
}
/** Called by the inbox, after its password check. */
export async function fanAdmin(q, env, page) { const r = await fans(env).fetch(q); return r.status === 303 ? r : page((await r.json()).html); }

// ---- the page people open from the link ----
const EN = { ask: 'Which mix sounds better?', how: 'Same song, two mixes. Switch between them while it plays, then vote. Both are at the same volume.', load: 'Listen', big: 'about {0} MB', loading: 'Loading', mix: 'Mix {0}', play: 'Play', stop: 'Pause', where: 'Place in the song', hear: 'Listen to both mixes to vote.', best: 'Mix {0} is better', same: 'I can’t tell', why: 'Say why, if you like', send: 'Send my vote', sent: 'Your vote is in. Thank you.', change: 'You can change it until {0}.', mine: 'The artist sees the votes and what people write, but not who voted.', gone: 'This test is over', gone2: 'The mixes were taken down. Ask the person who sent you the link.', busy: 'Too many people are using this right now. Try again later.', bad: 'That did not work. Check your internet and try again.' };
const ES = { ask: '¿Qué mezcla suena mejor?', how: 'La misma canción, dos mezclas. Cambia entre ellas mientras suena y luego vota. Las dos tienen el mismo volumen.', load: 'Escuchar', big: 'unos {0} MB', loading: 'Cargando', mix: 'Mezcla {0}', play: 'Reproducir', stop: 'Pausa', where: 'Lugar en la canción', hear: 'Escucha las dos mezclas para votar.', best: 'La mezcla {0} es mejor', same: 'No noto la diferencia', why: 'Di por qué, si quieres', send: 'Enviar mi voto', sent: 'Tu voto llegó. Gracias.', change: 'Puedes cambiarlo hasta el {0}.', mine: 'El artista ve los votos y lo que escribe la gente, pero no quién votó.', gone: 'Esta prueba terminó', gone2: 'Las mezclas ya no están. Pregunta a la persona que te envió el enlace.', busy: 'Hay demasiada gente usando esto ahora. Inténtalo más tarde.', bad: 'No funcionó. Revisa tu internet e inténtalo otra vez.' };
const say = (q) => (/^\s*es\b/i.test(q.headers.get('accept-language') || '') ? ['es', ES] : ['en', EN]);
const CSS = `*{box-sizing:border-box}[hidden]{display:none!important}body{background:#000;color:#f6f3ee;font:17px/1.5 system-ui,sans-serif;margin:0 auto;max-width:560px;padding:28px 18px 48px}h1{font-size:28px;line-height:1.15;margin:0 0 6px;text-wrap:balance}h2{font-size:19px;margin:0 0 14px;color:#39ff5a;overflow-wrap:anywhere}p{margin:0 0 16px}small,.d{color:#b4afa8;font-size:15px}button{font:inherit;font-weight:700;min-height:52px;border-radius:12px;border:2px solid #3a3a3d;background:#161617;color:#f6f3ee;width:100%;padding:10px 14px;cursor:pointer}button:focus-visible,textarea:focus-visible,input:focus-visible{outline:3px solid #fff;outline-offset:2px}button:disabled{opacity:.45;cursor:default}button.go{background:#39ff5a;border-color:#39ff5a;color:#001a06}.two{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:0 0 12px}.two button{min-height:96px;font-size:21px}.two button.on{border-color:#39ff5a;background:#0c2411}.col{display:grid;gap:10px}.col button.on{border-color:#39ff5a;background:#0c2411}.bar{display:flex;gap:12px;align-items:center;margin:0 0 26px}.bar button{width:auto;min-width:118px}input[type=range]{flex:1;min-width:0;accent-color:#39ff5a;height:30px}#t{font-variant-numeric:tabular-nums;font-size:15px}textarea{font:inherit;width:100%;border-radius:12px;border:2px solid #3a3a3d;background:#000;color:#fff;padding:12px;resize:vertical}label{display:block;font-size:15px;margin:6px 0}#done{margin:14px 0}#done:empty{margin:0}footer{margin-top:34px;color:#b4afa8;font-size:14px}`;
function html(q, body, status, script = '') {
  const n = rnd(), [l, w] = say(q);
  return new Response(`<!doctype html><html lang="${l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="theme-color" content="#000000"><title>${esc(w.ask)}</title><meta property="og:title" content="${esc(w.ask)}"><meta property="og:site_name" content="Hood Audio"><style nonce="${n}">${CSS}</style></head><body>${body}<footer>Hood Audio</footer>${script ? `<script nonce="${n}">${script}</script>` : ''}</body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'content-security-policy': `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; connect-src 'self'; media-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` } });
}
const gone = (q, status) => { const w = say(q)[1]; return html(q, `<main><h1>${esc(w.gone)}</h1><p>${esc(w.gone2)}</p></main>`, status); };
function show(q, t) {
  const [l, w] = say(q), f = (s, x) => esc(s.replace('{0}', x)), cfg = JSON.stringify({ id: t.id, a: parts(t.na), b: parts(t.nb), size: t.na + t.nb, till: t.till, l, w }).replace(/</g, '\\u003c');
  return html(q, `<main><h1>${esc(w.ask)}</h1><h2>${esc(t.n)}</h2><p>${esc(w.how)}</p><button class="go" id="load">${esc(w.load)} (${f(w.big, Math.max(1, Math.round((t.na + t.nb) / 1e6)))})</button><p id="msg" role="status"></p>
<div id="p" hidden><div class="two"><button id="m0" aria-pressed="false">${f(w.mix, 1)}</button><button id="m1" aria-pressed="false">${f(w.mix, 2)}</button></div><div class="bar"><button id="pp">${esc(w.play)}</button><input id="s" type="range" min="0" max="1000" value="0" aria-label="${esc(w.where)}"><span id="t">0:00</span></div>
<p class="d" id="hear">${esc(w.hear)}</p><div class="col" id="v"><button data-c="0" disabled>${f(w.best, 1)}</button><button data-c="1" disabled>${f(w.best, 2)}</button><button data-c="n" disabled>${esc(w.same)}</button><div id="more" hidden><label for="w">${esc(w.why)}</label><textarea id="w" rows="3" maxlength="280"></textarea><p></p><button class="go" id="send">${esc(w.send)}</button></div></div><p id="done" role="status"></p><small>${esc(w.mine)}</small></div></main>`, 200, `const __name=(f)=>f,C=${cfg};(${client})(C);`);
}
/** Runs on the phone of the person voting. Each person gets the two mixes in their own order, so the first one has no head start. */
function client(C) {
  const $ = (i) => document.getElementById(i), W = C.w, f = (s, x) => s.replace('{0}', x), K = 'ha-' + C.id, id = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  let me; try { me = JSON.parse(localStorage.getItem(K)); } catch {} me = me || { v: id(), flip: crypto.getRandomValues(new Uint8Array(1))[0] & 1 }; const keep = () => { try { localStorage.setItem(K, JSON.stringify(me)); } catch {} }; keep();
  const ord = me.flip ? ['b', 'a'] : ['a', 'b'], au = [new Audio(), new Audio()], heard = [0, 0], last = [0, 0]; let cur = 0, pick = null, ready = false;
  const clock = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'), wrong = (e) => (e && e.message === '429' ? W.busy : e && e.message === '410' ? W.gone : W.bad);
  const paint = () => { const on = !au[cur].paused; [0, 1].forEach((i) => { $('m' + i).classList.toggle('on', i === cur); $('m' + i).setAttribute('aria-pressed', i === cur); }); $('pp').textContent = on ? W.stop : W.play; };
  const go = (i) => { const at = au[cur].currentTime; if (i !== cur) { au[cur].pause(); cur = i; au[i].currentTime = Math.min(at, (au[i].duration || at + 1) - 0.1); } au[i].play().then(paint, paint); paint(); };
  $('load').onclick = async () => {
    $('load').disabled = true; let n = 0; const all = C.a + C.b;
    try { for (const i of [0, 1]) { const m = ord[i], l = []; for (let k = 0; k < C[m]; k++) { $('msg').textContent = W.loading + ' ' + Math.round((n / all) * 100) + '%'; const r = await fetch('/t/' + C.id + '/' + m + '/' + k); if (!r.ok) throw new Error(r.status); l.push(await r.arrayBuffer()); n++; } au[i].src = URL.createObjectURL(new Blob(l, { type: 'audio/mpeg' })); au[i].preload = 'auto'; } }
    catch (e) { $('msg').textContent = wrong(e); $('load').disabled = false; return; }
    $('msg').textContent = ''; $('load').hidden = true; $('p').hidden = false; paint(); $('pp').focus();
  };
  $('m0').onclick = () => go(0); $('m1').onclick = () => go(1); $('pp').onclick = () => (au[cur].paused ? go(cur) : au[cur].pause());
  let drag = false; $('s').oninput = () => { drag = true; $('t').textContent = clock(($('s').value / 1000) * (au[cur].duration || 0)); }; $('s').onchange = () => { drag = false; const x = ($('s').value / 1000) * (au[cur].duration || 0); au[cur].currentTime = x; last[cur] = x; };
  au.forEach((a, i) => { a.onpause = a.onplay = paint; a.onended = () => { a.currentTime = 0; last[i] = 0; paint(); }; a.ontimeupdate = () => { const d = a.currentTime - last[i]; if (d > 0 && d < 1.5) heard[i] += d; last[i] = a.currentTime; if (i !== cur) return; if (!drag) { $('s').value = a.duration ? (a.currentTime / a.duration) * 1000 : 0; $('t').textContent = clock(a.currentTime); } if (!ready && heard[0] >= 4 && heard[1] >= 4) { ready = true; $('hear').hidden = true; vs.forEach((b) => (b.disabled = false)); } }; });
  const vs = [...document.querySelectorAll('[data-c]')]; vs.forEach((b) => (b.onclick = () => { pick = b.dataset.c; vs.forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); $('more').hidden = false; $('done').textContent = ''; $('send').disabled = false; }));
  const thanks = () => W.sent + ' ' + f(W.change, new Date(C.till).toLocaleDateString(C.l, { month: 'long', day: 'numeric' }));
  $('send').onclick = async () => { $('send').disabled = true; try { const r = await fetch('/t/' + C.id + '/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: me.v, c: pick === 'n' ? 'n' : ord[+pick], w: $('w').value }) }); if (!r.ok) throw new Error(r.status); me.did = 1; keep(); $('done').textContent = thanks(); } catch (e) { $('done').textContent = wrong(e); $('send').disabled = false; } };
  $('w').oninput = () => { if (pick !== null) $('send').disabled = false; };
  if (me.did) $('msg').textContent = thanks();
}

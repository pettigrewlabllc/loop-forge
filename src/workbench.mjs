// The owner's page: blind pairs, decisions, steer and the brief, for every loop
// under one root. Plain node:http, no dependencies. Binds to 127.0.0.1 unless
// --lan, and with --lan every request needs the token printed at start.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import * as L from './loops.mjs';

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.html': 'text/html', '.htm': 'text/html' };
export const kindOf = (file) => { const e = extname(file).toLowerCase(); return /^\.(png|jpe?g|webp|gif|svg)$/.test(e) ? 'image' : /^\.html?$/.test(e) ? 'html' : 'text'; };

export function state(root) {
  const loops = L.listLoops(root).map((l) => ({
    name: l.name,
    purpose: l.purpose,
    steer: L.readSteer(l),
    decisions: L.loadDecisions(l),
    batches: L.listBatches(l).filter((b) => b.pending.length).map((b) => ({
      batch: b.batch,
      pending: b.pending.map((p) => ({ pair: p.pair, case: p.case, left: kindOf(p.left.file), right: kindOf(p.right.file) })),
    })),
  }));
  return { loops, brief: L.brief(root) };
}

// Only files a pair points at can be served, so the page can't be used to read
// anything else on disk.
export function pairFile(root, loopName, batch, pair, side) {
  if (!['left', 'right'].includes(side)) return null;
  const loop = L.listLoops(root).find((l) => l.name === loopName);
  const b = loop && L.listBatches(loop).find((x) => x.batch === batch);
  const p = b && b.pairs.find((x) => x.pair === pair);
  return p && existsSync(p[side].file) ? p[side].file : null;
}

export function handler(root, { token } = {}) {
  const loopNamed = (n) => { const l = L.listLoops(root).find((x) => x.name === n); if (!l) throw new Error(`no loop ${n}`); return l; };
  return async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (token && url.searchParams.get('t') !== token && req.headers['x-token'] !== token) return send(403, { error: 'token' });
    try {
      if (req.method === 'GET' && url.pathname === '/') return send(200, PAGE, 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/state') return send(200, state(root));
      if (req.method === 'GET' && url.pathname === '/api/file') {
        const q = (k) => url.searchParams.get(k);
        const f = pairFile(root, q('loop'), q('batch'), q('pair'), q('side'));
        if (!f) return send(404, { error: 'not a pair file' });
        const type = TYPES[extname(f).toLowerCase()] ?? 'text/plain; charset=utf-8';
        // Pages under review run with no scripts and no access to this origin.
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': 'sandbox', 'x-content-type-options': 'nosniff' });
        return res.end(readFileSync(f));
      }
      if (req.method === 'POST') {
        let raw = '';
        for await (const c of req) { raw += c; if (raw.length > 1e6) return send(413, { error: 'too big' }); }
        const body = JSON.parse(raw || '{}');
        if (url.pathname === '/api/pick') { L.recordPick(loopNamed(body.loop), body.batch, body.pair, body.pick); return send(200, { ok: true }); }
        if (url.pathname === '/api/decide') { L.answerDecision(loopNamed(body.loop), body.id, body.answer); return send(200, { ok: true }); }
        if (url.pathname === '/api/steer') { const changed = L.writeSteer(loopNamed(body.loop), String(body.text ?? '')); return send(200, { ok: true, changed }); }
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(400, { error: e.message });
    }
  };
}

export async function serve(root, { port = 3098, lan = false } = {}) {
  L.listLoops(root); // fail fast on a bad root
  const token = lan ? randomBytes(9).toString('base64url') : null;
  const server = createServer(handler(root, { token }));
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', ok); });
  console.log(`workbench: http://127.0.0.1:${port}/${token ? `?t=${token}` : ''}`);
  if (lan) {
    for (const nets of Object.values(networkInterfaces())) for (const n of nets ?? []) if (n.family === 'IPv4' && !n.internal) console.log(`  phone: http://${n.address}:${port}/?t=${token}`);
  }
  return server;
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Loop workbench</title>
<style>
:root{--bg:#f6f5f1;--fg:#1d1d1b;--mute:#6b6a64;--line:#dcd9d0;--card:#fff;--acc:#2f5d50}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--fg:#ecebe6;--mute:#9a988f;--line:#34332f;--card:#1f1f1c;--acc:#7fb8a4}}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--fg)}
header{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;z-index:2}
header h1{font-size:17px;margin:0 12px 0 0}nav{display:flex;flex-wrap:wrap;gap:6px}
nav button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--fg);padding:6px 12px;border-radius:8px;cursor:pointer;min-height:40px}
nav button[aria-current=true]{border-color:var(--acc);color:var(--acc);font-weight:600}
main{padding:16px;max-width:1200px;margin:0 auto}
.muted{color:var(--mute)}.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;margin:0 0 14px}
.pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}@media (max-width:700px){.pair{grid-template-columns:minmax(0,1fr)}main{padding:10px}}
.side h3{margin:0 0 8px;font-size:15px}.side img{max-width:100%;border:1px solid var(--line);border-radius:6px}
.side iframe{width:100%;height:60vh;border:1px solid var(--line);border-radius:6px;background:#fff}
.side pre,#brief{white-space:pre-wrap;word-break:break-word;margin:0;font:14px/1.5 ui-monospace,Menlo,monospace}
.picks{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;position:sticky;bottom:0;background:var(--card);padding:10px 0}
.picks button,.save{font:inherit;padding:10px 18px;border-radius:8px;border:1px solid var(--acc);background:var(--acc);color:var(--bg);cursor:pointer;min-height:44px}
.picks button.tie{background:transparent;color:var(--acc)}
textarea,input[type=text]{width:100%;font:inherit;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}
textarea{min-height:40vh;font-family:ui-monospace,Menlo,monospace;font-size:14px}
.row{display:flex;gap:8px;margin-top:8px}.row input{flex:1}
.status{margin-left:10px;color:var(--mute)}
:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
</style></head><body>
<header><h1>Loop workbench</h1><nav>
<button data-tab=pairs>Pairs</button><button data-tab=decisions>Decisions</button><button data-tab=steer>Steer</button><button data-tab=brief>Brief</button>
</nav></header>
<main id=main></main>
<script>
const T = new URLSearchParams(location.search).get('t');
const q = (p) => p + (T ? (p.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(T) : '');
const post = (p, b) => fetch(q(p), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let S = null, tab = 'pairs';
async function load() { S = await fetch(q('/api/state')).then((r) => r.json()); render(); }
function nextPair() { for (const l of S.loops) for (const b of l.batches) for (const p of b.pending) return { l, b, p }; return null; }
function pendingCount() { return S.loops.reduce((n, l) => n + l.batches.reduce((m, b) => m + b.pending.length, 0), 0); }
async function side(l, b, p, s, kind) {
  const src = q('/api/file?loop=' + encodeURIComponent(l.name) + '&batch=' + encodeURIComponent(b.batch) + '&pair=' + p.pair + '&side=' + s);
  if (kind === 'image') return '<img alt="' + s + ' option" src="' + src + '">';
  if (kind === 'html') return '<iframe sandbox title="' + s + ' option" src="' + src + '"></iframe>';
  const t = await fetch(src).then((r) => r.text());
  return '<pre>' + esc(t) + '</pre>';
}
async function render() {
  document.querySelectorAll('nav button').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === tab));
  const m = document.getElementById('main');
  if (tab === 'pairs') {
    const n = nextPair();
    if (!n) { m.innerHTML = '<div class=card><p>No pairs waiting right now.</p></div>'; return; }
    const { l, b, p } = n;
    m.innerHTML = '<div class=card><p><strong>Which one is better?</strong> <span class=muted>' + esc(l.name) + ', case ' + esc(p.case) + ', ' + pendingCount() + ' left</span></p>'
      + '<p class=muted>You won\\'t see which version made which. Pick the one you\\'d ship. Keys: 1 left, 2 right, 0 about the same.</p>'
      + '<div class=pair><div class=side><h3>Left</h3>' + await side(l, b, p, 'left', p.left) + '</div><div class=side><h3>Right</h3>' + await side(l, b, p, 'right', p.right) + '</div></div>'
      + '<div class=picks><button data-pick=left>Left</button><button data-pick=right>Right</button><button class=tie data-pick=tie>About the same</button></div></div>';
    m.querySelectorAll('[data-pick]').forEach((btn) => btn.onclick = () => pick(l, b, p, btn.dataset.pick));
  } else if (tab === 'decisions') {
    const open = S.loops.flatMap((l) => l.decisions.filter((d) => !d.answer).map((d) => ({ l, d })));
    if (!open.length) { m.innerHTML = '<div class=card><p>Nothing waiting on you.</p></div>'; return; }
    m.innerHTML = open.map(({ l, d }, i) => '<div class=card><p class=muted>' + esc(l.name) + ' ' + esc(d.id) + '</p><p><strong>' + esc(d.question) + '</strong></p>'
      + (d.notes ? '<p>' + esc(d.notes) + '</p>' : '')
      + (d.options.length ? '<p>Options: ' + d.options.map(esc).join(' / ') + '</p>' : '')
      + '<p class=muted>Running on: ' + esc(d.default || 'nothing yet') + '</p>'
      + '<div class=row><input type=text id=a' + i + ' aria-label="Your answer" placeholder="Your answer" value="' + esc(d.default) + '"><button class=save data-i=' + i + '>Save answer</button></div></div>').join('');
    m.querySelectorAll('[data-i]').forEach((btn) => btn.onclick = async () => {
      const { l, d } = open[btn.dataset.i];
      const r = await post('/api/decide', { loop: l.name, id: d.id, answer: document.getElementById('a' + btn.dataset.i).value });
      if (r.error) alert(r.error); else load();
    });
  } else if (tab === 'steer') {
    m.innerHTML = S.loops.map((l, i) => '<div class=card><p><strong>' + esc(l.name) + '</strong> <span class=muted>' + esc(l.purpose) + '</span></p>'
      + '<p class=muted>Every round reads this first. When you save, the old copy is kept.</p>'
      + '<textarea id=s' + i + ' aria-label="Steer for ' + esc(l.name) + '">' + esc(l.steer) + '</textarea>'
      + '<div class=row><button class=save data-s=' + i + '>Save</button><span class=status id=st' + i + '></span></div></div>').join('');
    m.querySelectorAll('[data-s]').forEach((btn) => btn.onclick = async () => {
      const i = btn.dataset.s;
      const r = await post('/api/steer', { loop: S.loops[i].name, text: document.getElementById('s' + i).value });
      document.getElementById('st' + i).textContent = r.error ? r.error : r.changed ? 'Saved' : 'No changes';
    });
  } else {
    m.innerHTML = '<div class=card><pre id=brief>' + esc(S.brief) + '</pre></div>';
  }
}
async function pick(l, b, p, choice) { const r = await post('/api/pick', { loop: l.name, batch: b.batch, pair: p.pair, pick: choice }); if (r.error) alert(r.error); load(); }
document.querySelectorAll('nav button').forEach((b) => b.onclick = () => { tab = b.dataset.tab; load(); });
addEventListener('keydown', (e) => {
  if (tab !== 'pairs' || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const k = { '1': 'left', '2': 'right', '0': 'tie' }[e.key];
  const n = S && nextPair();
  if (k && n) pick(n.l, n.b, n.p, k);
});
load();
</script></body></html>`;

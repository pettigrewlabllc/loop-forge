// The owner's page: blind pairs, decisions, steer and the brief, for every loop
// under one root. Plain node:http, no dependencies. Binds to 127.0.0.1 unless
// --lan, and with --lan every request needs the token printed at start.
import { createServer } from 'node:http';
import { readFileSync, existsSync, writeFileSync, mkdirSync, chmodSync, readdirSync } from 'node:fs';
import { extname, join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { networkInterfaces, homedir } from 'node:os';
import * as L from './loops.mjs';
import * as G from './grader.mjs';
import { runsFor } from './spans.mjs';

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.html': 'text/html', '.htm': 'text/html' };
export const kindOf = (file) => { const e = extname(file).toLowerCase(); return /^\.(png|jpe?g|webp|gif|svg)$/.test(e) ? 'image' : /^\.html?$/.test(e) ? 'html' : 'text'; };

export function state(root) {
  const loops = L.listLoops(root).map((l) => {
    // The review queue decides order and what the owner still has to see.
    let rq = null;
    try { rq = G.reviewQueue(l); } catch { /* a loop the grader can't read yet */ }
    const qi = new Map((rq?.items ?? []).map((it, i) => [it.kind === 'pair' ? it.batch + '/' + it.pair : it.case, { ...it, i }]));
    const qOf = (k) => qi.get(k) ?? { show: true, reason: null, i: 1e9 };
    return {
    name: l.name,
    left_to_grader: rq?.left_to_grader ?? 0,
    purpose: l.purpose,
    question: l.question ?? null,
    steer: L.readSteer(l),
    decisions: L.loadDecisions(l),
    unlabelled: L.examProblems(l).map((p) => p.match(/^case (\S+) has no label /)?.[1]).filter(Boolean).map((id) => {
      let url = null;
      for (const f of ['case.yaml', 'page.yaml']) { const p = join(l.root, 'exam', 'cases', id, f); if (existsSync(p)) { const m = readFileSync(p, 'utf8').match(/^url:\s*(\S+)/m); if (m) url = /^https?:/.test(m[1]) ? m[1] : 'https://' + m[1]; } }
      const f = latestFinding(l, id);
      return { id, url, split: (l.holdout_cases ?? []).includes(id) ? 'holdout' : 'train', found: f.found, shot: !!f.shot, full: !!f.full, reason: qOf(id).reason, show: qOf(id).show, qi: qOf(id).i };
    }).filter((u) => u.show).sort((a, b) => a.qi - b.qi),
    // An exam the system wrote waits for the owner's yes before anything is scored.
    // The card shows every case as written, so the owner reads what he approves.
    exam: l.exam_author !== 'system' || L.examApproved(l) || l.status === 'retired' ? null : L.examCases(l).map((id) => {
      const dir = join(l.root, 'exam', 'cases', id);
      const f = ['brief.yaml', 'case.yaml', 'page.yaml'].map((x) => join(dir, x)).find((x) => existsSync(x));
      return { id, split: (l.holdout_cases ?? []).includes(id) ? 'holdout' : 'train', text: f ? readFileSync(f, 'utf8').slice(0, 2000) : '' };
    }),
    examines: l.examines ?? null,
    batches: L.listBatches(l).filter((b) => b.pending.length).map((b) => ({
      batch: b.batch,
      pending: b.pending.map((p) => ({ pair: p.pair, case: p.case, left: kindOf(p.left.file), right: kindOf(p.right.file), reason: qOf(b.batch + '/' + p.pair).reason, show: qOf(b.batch + '/' + p.pair).show, qi: qOf(b.batch + '/' + p.pair).i }))
        .filter((p) => p.show).sort((x, y) => x.qi - y.qi),
    })).filter((b) => b.pending.length),
  };
  });
  let tree = null;
  try { tree = L.tree(root); } catch (e) { tree = { error: e.message }; }
  const strip = (n) => ({ name: n.name, kind: n.kind, purpose: n.purpose, state: n.state, pass: n.pass, total: n.total, trust: n.trust ?? null, status: n.status ?? null, disagree: n.disagree ?? [], used_by: n.used_by ?? [], applies_to: n.applies_to, needs: n.after ?? n.needs, waits_on: n.waits_on, cases: n.cases, children: n.children.map(strip) });
  return { loops, brief: L.brief(root), tree: tree.error ? tree : { roots: tree.roots.map(strip), problems: tree.problems } };
}

// The Gantt: live task runs from the run log, then past sessions from the
// inventory's history.json (written beside catalog.json), newest first.
export function runsState(root, catalog) {
  const strip = (s) => ({ id: s.id, kind: s.kind, subject: s.subject, title: s.title ?? null, start: s.start ?? s.planned ?? null, end: s.end ?? null, state: s.rolled ?? s.state, detail: s.detail ?? null, waits_on: s.waits_on ?? [], after: s.after ?? [], children: (s.children ?? []).map(strip) });
  const live = runsFor(root).roots.map(strip);
  let history = [], built = null;
  const h = catalog && join(dirname(catalog), 'history.json');
  if (h && existsSync(h)) { const j = JSON.parse(readFileSync(h, 'utf8')); const live = new Set(runsFor(root).roots.map((r) => r.id)); history = j.runs.filter((r) => !live.has(r.id)).map(strip); built = j.built; }
  return { live, history, built };
}

// What the champion's newest run found about one case, and the newest first-screen
// screenshot of it, so the owner can label from the laptop's copy instead of
// loading the live page.
const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export function latestFinding(loop, id) {
  const out = { found: null, shot: null, full: null, tiles: [] };
  if (!CASE_ID.test(id)) return out;
  const runs = join(loop.root, 'runs');
  if (!existsSync(runs)) return out;
  for (const r of readdirSync(runs).filter((d) => !d.startsWith('.')).sort().reverse()) {
    if (!out.found) {
      const f = join(runs, r, 'out', `${id}.json`);
      if (existsSync(f)) { try { const j = JSON.parse(readFileSync(f, 'utf8')); out.found = { verdict: j.verdict ?? null, why: j.why ?? null, box: j.box ?? null }; } catch { /* not JSON */ } }
    }
    if (!out.shot) { const p = join(runs, r, 'shots', `${id}.png`); if (existsSync(p)) out.shot = p; }
    if (!out.full) { const p = join(runs, r, 'shots', `${id}-full.png`); if (existsSync(p)) out.full = p; }
    // Phone-height slices of the whole page, newest run that has them.
    if (!out.tiles.length) { const d = join(runs, r, 'shots'); if (existsSync(d)) out.tiles = readdirSync(d).filter((f) => f.startsWith(`${id}-full-`) && /-full-\d+\.png$/.test(f)).sort().map((f) => join(d, f)); }
    if (out.found && out.shot && out.full && out.tiles.length) break;
  }
  return out;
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

// design.json: the skills system's own design (ingress and egress), drawn by the
// Design tab. It lives beside the inventory unless --design names it. Only the
// top-level shape is checked; the tab escapes every string it shows.
export function designPath(catalog, design) {
  if (design) return design;
  return catalog ? join(dirname(dirname(catalog)), 'design.json') : null;
}
export function readDesign(path) {
  if (!path || !existsSync(path)) return { missing: true };
  const d = JSON.parse(readFileSync(path, 'utf8'));
  const problems = [];
  if (!Array.isArray(d.directions)) problems.push('directions: a list');
  for (const dir of d.directions ?? []) if (!Array.isArray(dir.stages)) problems.push(`directions.${dir.id}: stages must be a list`);
  for (const k of ['artifacts', 'gates', 'coverage', 'failure_modes', 'decisions', 'build_order']) if (d[k] !== undefined && !Array.isArray(d[k])) problems.push(`${k}: a list`);
  if (problems.length) return { missing: true, problems };
  return d;
}

export function handler(root, { token, catalog = null, design = null } = {}) {
  const designFile = designPath(catalog, design);
  const loopNamed = (n) => { const l = L.listLoops(root).find((x) => x.name === n); if (!l) throw new Error(`no loop ${n}`); return l; };
  return async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (token && url.searchParams.get('t') !== token && req.headers['x-token'] !== token) return send(403, { error: 'token' });
    try {
      if (req.method === 'GET' && url.pathname === '/') return send(200, PAGE, 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/state') return send(200, state(root));
      if (req.method === 'GET' && url.pathname === '/api/runs') return send(200, runsState(root, catalog));
      if (req.method === 'GET' && url.pathname === '/api/judge-page') {
        const loop = loopNamed(url.searchParams.get('loop'));
        const rubric = loop.rubric && existsSync(join(loop.root, loop.rubric)) ? G.loadRubric(join(loop.root, loop.rubric)) : null;
        return send(200, G.judgeForCase(loop, url.searchParams.get('case') ?? '', rubric) ?? { none: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/judge') {
        const loop = loopNamed(url.searchParams.get('loop'));
        const rubric = loop.rubric && existsSync(join(loop.root, loop.rubric)) ? G.loadRubric(join(loop.root, loop.rubric)) : null;
        const j = G.judgeFor(loop, url.searchParams.get('batch') ?? '', url.searchParams.get('pair') ?? '', rubric);
        return send(200, j ?? { none: true });
      }
      if (req.method === 'GET' && url.pathname === '/api/design') return send(200, readDesign(designFile));
      if (req.method === 'GET' && url.pathname === '/api/catalog') {
        if (!catalog || !existsSync(catalog)) return send(200, { missing: true });
        return send(200, readFileSync(catalog, 'utf8'));
      }
      if (req.method === 'GET' && url.pathname === '/api/shot') {
        const f = latestFinding(loopNamed(url.searchParams.get('loop')), url.searchParams.get('case') ?? '');
        const p = url.searchParams.get('full') === '1' ? f.full : f.shot;
        if (!p) return send(404, { error: 'no screenshot' });
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600', 'x-content-type-options': 'nosniff' });
        return res.end(readFileSync(p));
      }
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
        if (url.pathname === '/api/correct-page') { G.recordCaseCorrection(loopNamed(body.loop), body.case, { note: body.note ?? null, right: body.right }); return send(200, { ok: true }); }
        if (url.pathname === '/api/correct') { G.recordCorrection(loopNamed(body.loop), body.batch, body.pair, { note: body.note ?? null, right: body.right }); return send(200, { ok: true }); }
        if (url.pathname === '/api/approve-exam') { const ex = L.approveExam(loopNamed(body.loop)); return send(200, { ok: true, exam: ex }); }
        if (url.pathname === '/api/label') { const split = L.labelCase(loopNamed(body.loop), body.case, body.expect); return send(200, { ok: true, split }); }
        if (url.pathname === '/api/steer') { const changed = L.writeSteer(loopNamed(body.loop), String(body.text ?? '')); return send(200, { ok: true, changed }); }
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(400, { error: e.message });
    }
  };
}

// The phone link stays the same across restarts: the token lives in a file
// readable only by this user, made once.
export function stableToken(file = process.env.LOOPFORGE_TOKEN_FILE ?? join(homedir(), '.config', 'loopforge', 'workbench-token')) {
  if (existsSync(file)) { const t = readFileSync(file, 'utf8').trim(); if (t.length >= 12) return t; }
  mkdirSync(dirname(file), { recursive: true });
  const t = randomBytes(12).toString('base64url');
  writeFileSync(file, t + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return t;
}

export async function serve(root, { port = 3098, lan = false, catalog = null, design = null } = {}) {
  L.listLoops(root); // fail fast on a bad root
  const token = lan ? stableToken() : null;
  const server = createServer(handler(root, { token, catalog, design }));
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
.node{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline;padding:8px 0;border-bottom:1px solid var(--line)}.node .nm{font-weight:600}.node.outcome .nm{color:var(--acc)}
.st{font-size:13px;padding:1px 8px;border-radius:99px;border:1px solid var(--line)}.lpage{display:flex;gap:16px;flex-wrap:wrap}.shot{position:relative;width:min(100%,300px);flex:none;overflow:hidden}.whole{margin-top:8px;width:min(100%,300px)}.whole img{width:100%;display:block;border:1px solid #0002;border-radius:6px;margin-top:6px}.whole summary{min-height:44px;line-height:44px;cursor:pointer}.q .ask{font-size:18px;font-weight:600}.q .row button{min-height:44px;min-width:96px;font-size:16px;margin-right:8px}.shot img{width:100%;display:block;border:1px solid #0002;border-radius:6px}.shot .box{position:absolute;border:2px solid #c9a227;border-radius:3px}.qs{flex:1;min-width:240px}.q{border-top:1px solid #0001;padding:6px 0}
.grow{display:grid;grid-template-columns:minmax(140px,38%) 1fr;gap:8px;align-items:center;padding:3px 0;border-top:1px solid #0001}.glabel{font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gtrack{position:relative;height:14px;background:#0000000a;border-radius:3px}.gbar{position:absolute;top:2px;height:10px;border-radius:3px;background:var(--acc)}.gbar.fail,.gbar.error{background:#b4532a}.gbar.running{background:#c9a227}.gbar.planned{background:none;border:1px dashed #888}
.st.done,.st.trusted{border-color:var(--acc);color:var(--acc)}.st.failing,.st.stale,.st.wrong-on-some{border-color:#b4532a;color:#b4532a}
.dots{display:flex;gap:3px;flex-wrap:wrap;width:100%}.dot{width:14px;height:14px;border-radius:3px;background:var(--line)}.dot.pass{background:var(--acc)}.dot.fail{background:#b4532a}.dot.incomplete,.dot.missing{background:transparent;border:1px dashed var(--mute)}
.lbl{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid var(--line)}.lbl .id{flex:1;min-width:140px}.lbl button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid var(--acc);background:transparent;color:var(--acc);min-height:40px;cursor:pointer}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--mute);font-weight:600}td.n{text-align:right;font-variant-numeric:tabular-nums}.scroll{overflow-x:auto}.tag{display:inline-block;padding:1px 8px;border-radius:99px;border:1px solid var(--line);font-size:13px}.tag.none{border-color:#b4532a;color:#b4532a}.tag.idle{color:var(--mute)}.tag.used{border-color:var(--acc);color:var(--acc)}.filters{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 10px}.filters select,.filters input{font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}.stats{display:flex;gap:18px;flex-wrap:wrap}.stats div strong{display:block;font-size:22px}
.flow{display:flex;flex-wrap:wrap;gap:6px;align-items:stretch}.arrow{align-self:center;color:var(--mute)}.stg{display:inline-flex;flex-direction:column;gap:2px;text-align:left;border:2px solid var(--line);border-radius:8px;padding:8px 10px;min-width:120px;max-width:210px;background:var(--card);color:var(--fg);font:inherit;font-size:14px;cursor:pointer}.stg.exists{border-color:var(--acc)}.stg.partial{border-style:dashed;border-color:#b8901f}.stg.new{border-style:dotted;border-color:#9a4f86}.stg.on{box-shadow:0 0 0 3px var(--acc)}.stg .sn{font-weight:600}.stg .so,.stg .gate{font-size:12px;color:var(--mute)}.stg .gate{color:#b4532a}.legend .stg{cursor:default;min-width:0;padding:2px 8px;font-size:12px}.sdetail{margin-top:10px;border-top:1px solid var(--line);padding-top:8px}.sdetail ul,.prop{margin:4px 0 8px;padding-left:18px}.chip{display:inline-block;padding:1px 7px;border-radius:99px;border:1px solid var(--line);font-size:12px;margin:1px 0}.chip.new{border-color:#9a4f86;color:#9a4f86}.chip.partial{border-color:#b8901f;color:#b8901f}.chip.exists{border-color:var(--acc);color:var(--acc)}.chip.src{border-color:var(--acc)}.covgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}.cov{border:1px solid var(--line);border-radius:8px;padding:8px 10px}.cov.missing{border-color:#b4532a}.cov.thin{border-color:#b8901f}.gnotes{list-style:none;padding:0;margin:4px 0 10px}.gn{border-top:1px solid var(--line);padding:8px 0}.gv{display:inline-block;min-width:34px;font-weight:600}.gn.meet .gv{color:var(--acc)}.gn.miss .gv{color:#b4532a}.gn.na .gv{color:var(--mute)}button.wrong{margin-top:6px;min-height:36px;padding:4px 14px}.gn .row input,.reveal .row input{flex:1;min-width:0;font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}#gm{flex:1;font:inherit;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}
.excase{border-top:1px solid var(--line);padding:4px 0}.excase summary{min-height:40px;line-height:40px;cursor:pointer}.excase pre{white-space:pre-wrap;font-size:13px;margin:4px 0 8px}.tag.t-proven{border-color:var(--acc);color:var(--acc);font-weight:600}.tag.t-examining{border-color:#b8901f;color:#b8901f}.tag.t-used{color:var(--fg)}.tag.t-idle{color:var(--mute)}.tag.ok{border-color:var(--acc);color:var(--acc)}.tag.thin{border-color:#b8901f;color:#b8901f}.tag.missing{border-color:#b4532a;color:#b4532a}
:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
</style></head><body>
<header><h1>Loop workbench</h1><nav>
<button data-tab=tree>Tree</button><button data-tab=runs>Runs</button><button data-tab=pairs>Pairs</button><button data-tab=decisions>Decisions</button><button data-tab=steer>Steer</button><button data-tab=brief>Brief</button><button data-tab=system>System</button><button data-tab=design>Design</button>
</nav></header>
<main id=main></main>
<script>
const T = new URLSearchParams(location.search).get('t');
const q = (p) => p + (T ? (p.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(T) : '');
const post = (p, b) => fetch(q(p), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let S = null, tab = 'tree';
async function load() { S = await fetch(q('/api/state')).then((r) => r.json()); render(); }
function nextPair() { for (const l of S.loops) for (const b of l.batches) for (const p of b.pending) return { l, b, p }; return null; }
// Why the review queue put this in front of you, in plain words.
function whyShown(reason) {
  const w = { 'votes split': 'The votes split on this one.', 'grader vs check': 'The grader and the script check disagree here.', 'spot check': 'Spot check: the votes agree on this one, and we still show you 1 in 10 of those.' }[reason];
  return w ? '<p class="muted why">' + esc(w) + '</p>' : '';
}
function leftToGrader(l) { return l.left_to_grader ? '<p class=muted>' + l.left_to_grader + ' more had every vote agree, so those are left to the grader.</p>' : ''; }
// Who voted what. Shown only after you answer.
function voterName(v) {
  if (v.voter === 'claude') return v.swapped ? 'Claude, sides swapped' : 'Claude';
  if (v.voter.startsWith('ollama:')) return 'Local model (' + v.voter.slice(7) + ')' + (v.swapped ? ', sides swapped' : '');
  return v.voter;
}
function votesLine(J, word) {
  const vs = J.votes || [];
  let h = '';
  if (vs.length > 1) h += '<p class=muted>How the votes went: ' + vs.map((v) => esc(voterName(v)) + ' ' + esc(word[v.pick ?? v.verdict]) + (v.set_aside ? ' (set aside: it gives the same answer every time)' : '')).join(' · ') + '</p>';
  if (J.consensus === 'unsure') h += '<p class=muted>The votes split, so this one always comes to you.</p>';
  if (J.script) h += '<p class=muted>' + (word.left ? 'Only the ' + esc(word[J.script]) + ' side passed the script check.' : 'The script check said ' + esc(word[J.script]) + '.') + '</p>';
  if (J.longer && J.pick === J.longer) h += '<p class=muted>Heads up: the grader picked the longer one. Graders lean that way, so look twice.</p>';
  return h;
}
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
      + whyShown(p.reason) + leftToGrader(l)
      + '<p class=muted>You won\\'t see which version made which. Pick the one you\\'d ship. Keys: 1 left, 2 right, 0 about the same.</p>'
      + '<div class=pair><div class=side><h3>Left</h3>' + await side(l, b, p, 'left', p.left) + '</div><div class=side><h3>Right</h3>' + await side(l, b, p, 'right', p.right) + '</div></div>'
      + '<div class=picks><button data-pick=left>Left</button><button data-pick=right>Right</button><button class=tie data-pick=tie>About the same</button></div></div>';
    m.querySelectorAll('[data-pick]').forEach((btn) => btn.onclick = () => pick(l, b, p, btn.dataset.pick));
  } else if (tab === 'tree') {
    const t = S.tree;
    if (!t || t.error) { m.innerHTML = '<div class=card><p>' + esc(t ? t.error : 'No tree yet.') + '</p></div>'; return; }
    const names = { done: 'all pages pass', failing: 'some pages fail', trusted: 'agrees with your labels', 'wrong on some': 'disagrees with some labels', 'not started': 'not started', stale: 'changed since last score', incomplete: 'waiting on children', empty: 'no children yet' };
    const row = (n, d) => '<div class="node ' + esc(n.kind) + '" style="padding-left:' + (d * 18) + 'px"><span class=nm>' + esc(n.name) + '</span>'
      + '<span class="st ' + esc(n.state.replace(/ /g, '-')) + '">' + esc(names[n.state] || n.state) + (n.trust ? ' ' + n.trust.correct + '/' + n.trust.of : '') + '</span>'
      + (n.total ? '<span class=muted>' + n.pass + ' of ' + n.total + ' pages pass</span>' : '')
      + (n.disagree.length ? '<span class=muted>you disagree on ' + n.disagree.map((d) => esc(d.case)).join(', ') + '</span>' : '')
      + (n.status === 'candidate' ? '<span class="st stale">new, not admitted yet</span>' : '')
      + (n.used_by.length > 1 ? '<span class=muted>also in ' + n.used_by.map(esc).join(', ') + '</span>' : '')
      + (n.applies_to.length ? '<span class=muted>' + n.applies_to.map(esc).join(', ') + ' only</span>' : '')
      + (n.waits_on.length ? '<span class=muted>waits on ' + n.waits_on.map(esc).join(', ') + '</span>' : n.needs.length ? '<span class=muted>after ' + n.needs.map(esc).join(', ') + '</span>' : '')
      + (Object.keys(n.cases).length ? '<div class=dots>' + Object.entries(n.cases).map(([c, v]) => '<span class="dot ' + esc(v) + '" title="' + esc(c + ': ' + v) + '"></span>').join('') + '</div>' : '')
      + '<div class=muted style="width:100%;font-size:14px">' + esc(n.purpose) + '</div></div>' + n.children.map((k) => row(k, d + 1)).join('');
    m.innerHTML = '<div class=card><p class=muted>Each square is one page. Green: the page passed this check. Red: it failed. Dashed: not checked yet. A parent passes a page when its children do. The number beside a check is how often it agreed with your labels.</p>'
      + t.roots.map((r) => row(r, 0)).join('') + (t.problems.length ? '<p>' + t.problems.map(esc).join('<br>') + '</p>' : '') + '</div>';
  } else if (tab === 'decisions') {
    const open = S.loops.flatMap((l) => l.decisions.filter((d) => !d.answer).map((d) => ({ l, d })));
    const toLabel = S.loops.filter((l) => l.unlabelled.length);
    // One page at a time: its first screen from the laptop, then every question
    // about it, each with what the check found.
    const byCase = {};
    for (const l of toLabel) for (const u of l.unlabelled) (byCase[u.id] ??= []).push({ l, u });
    const ids = Object.keys(byCase);
    const pc = ids[0];
    const labels = !pc ? '' : (() => {
      const items = byCase[pc];
      const withShot = items.find((x) => x.u.shot);
      const url = items.map((x) => x.u.url).find(Boolean);
      const box = items.map((x) => x.u.found && x.u.found.box).find(Boolean);
      const withFull = items.find((x) => x.u.full);
      const img = withShot ? '<div class=shot><img alt="First phone screen of ' + esc(pc) + '" src="' + q('/api/shot?loop=' + encodeURIComponent(withShot.l.name) + '&case=' + encodeURIComponent(pc)) + '">'
        + (box ? '<span class=box style="left:' + (box.left / 3.9) + '%;top:' + (box.top / 8.44) + '%;width:' + ((box.right - box.left) / 3.9) + '%;height:' + ((box.bottom - box.top) / 8.44) + '%"></span>' : '') + '</div>'
        : '<p class=muted>No screenshot on this laptop yet.</p>';
      const whole = withFull ? '<details class=whole><summary>See the whole page</summary><img loading=lazy alt="The whole page of ' + esc(pc) + '" src="' + q('/api/shot?full=1&loop=' + encodeURIComponent(withFull.l.name) + '&case=' + encodeURIComponent(pc)) + '"></details>' : '';
      return '<div class=card><p><strong>' + esc(pc) + '</strong> <span class=muted>' + ids.length + (ids.length === 1 ? ' page' : ' pages') + ' left</span>'
        + (items.some((x) => x.l.left_to_grader) ? ' <span class=muted>(' + Math.max(...items.map((x) => x.l.left_to_grader)) + ' more left to the grader)</span>' : '')
        + (url ? ' <a class=muted href="' + esc(url) + '" target=_blank rel=noopener>live page</a>' : '') + '</p>'
        + '<div class=lpage><div>' + img + whole + '</div><div class=qs>' + items.map(({ l, u }) => '<div class=q><p><strong>' + esc(l.name) + '</strong> <span class=muted>' + esc(u.split) + '</span></p><p class=ask>' + esc(l.question || l.purpose) + '</p>' + (l.question ? '' : '<p class=muted>Pass means yes.</p>')
          + whyShown(u.reason)
          + '<div class=row><button data-lb="' + esc(l.name) + '" data-c="' + esc(pc) + '" data-e=pass>' + (l.question ? 'Yes' : 'Pass') + '</button><button data-lb="' + esc(l.name) + '" data-c="' + esc(pc) + '" data-e=fail>' + (l.question ? 'No' : 'Fail') + '</button></div></div>').join('') + '</div></div></div>';
    })();
    const exams = S.loops.filter((l) => l.exam && l.exam.length);
    const examCards = exams.map((l) => '<div class=card><p><strong>Approve the exam for ' + esc(l.name) + '?</strong></p><p>' + esc(l.purpose) + '</p>'
      + '<p class=muted>Nothing gets scored until you say yes. These are the ' + l.exam.length + ' cases it will be judged on (' + l.exam.filter((c) => c.split === 'holdout').length + ' kept back as the final test).</p>'
      + l.exam.map((c) => '<details class=excase><summary>' + esc(c.id) + ' <span class=muted>' + esc(c.split) + '</span></summary><pre>' + esc(c.text) + '</pre></details>').join('')
      + '<div class=row><button class=save data-ax="' + esc(l.name) + '">Approve this exam</button></div><p class=muted>To change a case first, say which one in the Steer tab.</p></div>').join('');
    if (!open.length && !toLabel.length && !exams.length) { m.innerHTML = '<div class=card><p>Nothing waiting on you.</p></div>'; return; }
    m.innerHTML = examCards + labels + open.map(({ l, d }, i) => '<div class=card><p class=muted>' + esc(l.name) + ' ' + esc(d.id) + '</p><p><strong>' + esc(d.question) + '</strong></p>'
      + (d.notes ? '<p>' + esc(d.notes) + '</p>' : '')
      + (d.options.length ? '<p>Options: ' + d.options.map(esc).join(' / ') + '</p>' : '')
      + '<p class=muted>Running on: ' + esc(d.default || 'nothing yet') + '</p>'
      + '<div class=row><input type=text id=a' + i + ' aria-label="Your answer" placeholder="Your answer" value="' + esc(d.default) + '"><button class=save data-i=' + i + '>Save answer</button></div></div>').join('');
    m.querySelectorAll('[data-ax]').forEach((btn) => btn.onclick = async () => {
      const r = await post('/api/approve-exam', { loop: btn.dataset.ax });
      if (r.error) alert(r.error); else load();
    });
    // After each answer the grader's read of that page shows in place of the
    // buttons (never before: it would anchor the answer). Next page once all are in.
    m.querySelectorAll('[data-lb]').forEach((btn) => btn.onclick = async () => {
      const r = await post('/api/label', { loop: btn.dataset.lb, case: btn.dataset.c, expect: btn.dataset.e });
      if (r.error) return alert(r.error);
      const qbox = btn.closest('.q');
      const card = btn.closest('.card');
      const J = await fetch(q('/api/judge-page?loop=' + encodeURIComponent(btn.dataset.lb) + '&case=' + encodeURIComponent(btn.dataset.c))).then((x) => x.json());
      if ((!J || J.none || J.error) && !card.querySelector('.reveal')) return load();
      pageReveal(qbox, btn.dataset.lb, btn.dataset.c, J && !J.none && !J.error ? J : null, btn.dataset.e);
      if (!card.querySelector('[data-lb]') && !card.querySelector('#pnext')) {
        card.insertAdjacentHTML('beforeend', '<div class=picks><button id=pnext>Next page</button></div>');
        document.getElementById('pnext').onclick = () => load();
      }
    });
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
  } else if (tab === 'runs') {
    await renderRuns(m);
  } else if (tab === 'system') {
    await renderSystem(m);
  } else if (tab === 'design') {
    await renderDesign(m);
  } else {
    m.innerHTML = '<div class=card><pre id=brief>' + esc(S.brief) + '</pre></div>';
  }
}
// One chart per run: the run's bar on top, its steps under it on the same time
// axis, and what it used listed beneath.
async function renderRuns(m) {
  const R = await fetch(q('/api/runs')).then((r) => r.json());
  const t = (x) => (x ? new Date(x).getTime() : null);
  const when = (x) => (x ? new Date(x).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const label = { pass: 'passed', done: 'done', fail: 'failed', error: 'error', running: 'running', planned: 'planned', skipped: 'skipped' };
  const chart = (r) => {
    const all = [r, ...r.children.filter((c) => c.state !== 'point')];
    const lo = Math.min(...[r, ...r.children].map((s) => t(s.start)).filter(Boolean));
    const hi = Math.max(...[r, ...r.children].map((s) => t(s.end) || Date.now()).filter(Boolean), lo + 60e3);
    const bar = (s, d) => {
      const a = t(s.start), b = t(s.end) || (s.state === 'running' ? Date.now() : a);
      const left = a ? ((a - lo) / (hi - lo)) * 100 : 0, width = a ? Math.max(((b - a) / (hi - lo)) * 100, 0.8) : 0;
      return '<div class=grow><div class=glabel style="padding-left:' + d * 14 + 'px">' + esc(s.title || s.subject || s.id) + ' <span class=muted>' + esc(label[s.state] || s.state) + (s.waits_on.length ? ', waits on ' + s.waits_on.map((w) => esc(w.split(':').pop())).join(', ') : '') + '</span></div>'
        + '<div class=gtrack>' + (a ? '<span class="gbar ' + esc(s.state) + (s.start && !s.end && s.state !== 'running' ? ' planned' : '') + '" style="left:' + left + '%;width:' + width + '%" title="' + esc(when(s.start) + (s.end ? ' to ' + when(s.end) : '')) + '"></span>' : '<span class="gbar planned" style="left:0;width:100%"></span>') + '</div></div>';
    };
    const used = {};
    for (const c of r.children) if (c.state === 'point') used[c.subject] = (used[c.subject] || 0) + 1;
    return '<div class=card><p><strong>' + esc(r.title || r.id) + '</strong> <span class=muted>' + esc(when(r.start)) + '</span></p>'
      + bar(r, 0) + all.slice(1).map((c) => bar(c, 1)).join('')
      + (Object.keys(used).length ? '<p class=muted>Used: ' + Object.entries(used).map(([k, n]) => esc(k) + (n > 1 ? ' ×' + n : '')).join(', ') + '</p>' : '') + '</div>';
  };
  m.innerHTML = (R.live.length ? '<div class=card><p><strong>Task runs</strong> <span class=muted>steps logged as they ran</span></p></div>' + R.live.slice(0, 15).map(chart).join('') : '')
    + '<div class=card><p><strong>Past sessions</strong> <span class=muted>' + (R.built ? 'from session history, built ' + esc(when(R.built)) : 'run loopforge inventory to fill this in') + '. Bars are agents; the rest is what each session used.</span></p></div>'
    + R.history.slice(0, 25).map(chart).join('');
}
// The skills system's own design, drawn from design.json: four directions of
// stages (who runs each, what it borrows, whether it exists yet), coverage per
// area with proposed skills, and the owner's open decisions.
async function renderDesign(m) {
  const D = await fetch(q('/api/design')).then((r) => r.json());
  if (D.missing) { m.innerHTML = '<div class=card><p>No design yet. Put a design.json beside the inventory (or start the workbench with --design).</p></div>'; return; }
  const arts = {}; (D.artifacts || []).forEach((a) => { arts[a.id] = a; });
  const gatesAt = {}; (D.gates || []).forEach((g) => { (gatesAt[g.at] = gatesAt[g.at] || []).push(g); });
  const chips = (xs, cls) => (xs || []).map((x) => '<span class="chip ' + (cls || '') + '">' + esc(x) + '</span>').join(' ');
  const statusWord = { exists: 'built', partial: 'part built', 'new': 'to build' };
  const artLine = (id) => { const a = arts[id]; return '<li><strong>' + esc(a ? a.name : id) + '</strong>' + (a ? ' <span class=chip>' + esc(a.where) + '</span> <span class=muted>' + esc(a.what) + '</span>' : '') + '</li>'; };
  const stageDetail = (s) => '<div class=sdetail><p><strong>' + esc(s.name) + '</strong> <span class="chip ' + esc(s.status) + '">' + esc(statusWord[s.status] || s.status) + '</span> <span class=chip>' + esc(s.owner) + '</span></p><p>' + esc(s.does) + '</p>'
    + ((s.inputs || []).length ? '<p class=muted>Takes in</p><ul>' + s.inputs.map(artLine).join('') + '</ul>' : '')
    + ((s.outputs || []).length ? '<p class=muted>Puts out</p><ul>' + s.outputs.map(artLine).join('') + '</ul>' : '')
    + ((s.borrows || []).length ? '<p class=muted>Borrowed from</p><ul>' + s.borrows.map((b) => '<li><span class="chip src">' + esc(b.from) + '</span> ' + esc(b.what) + '</li>').join('') + '</ul>' : '')
    + ((gatesAt[s.id] || []).length ? '<p class=muted>Gate here</p><ul>' + gatesAt[s.id].map((g) => '<li><strong>' + esc(g.who) + ':</strong> ' + esc(g.rule) + '</li>').join('') + '</ul>' : '') + '</div>';
  const lane = (d, di) => '<div class=card><p><strong>' + esc(d.name) + '</strong></p><p class=muted>' + esc(d.meaning) + '</p><div class=flow>'
    + d.stages.map((s, si) => (si ? '<span class=arrow aria-hidden=true>&rarr;</span>' : '') + '<button class="stg ' + esc(s.status) + '" data-d=' + di + ' data-s=' + si + '><span class=sn>' + (si + 1) + '. ' + esc(s.name) + '</span><span class=so>' + esc(s.owner) + '</span>' + ((gatesAt[s.id] || []).length ? '<span class=gate>gate: ' + esc(gatesAt[s.id].map((g) => g.who).join(', ')) + '</span>' : '') + '</button>').join('')
    + '</div><div id=sd' + di + '></div></div>';
  const cov = (D.coverage || []).map((c) => '<div class="cov ' + esc(c.status) + '"><p><strong>' + esc(c.area) + '</strong> <span class="tag ' + esc(c.status) + '">' + esc(c.status) + '</span></p>'
    + ((c.have || []).length ? '<p>' + chips(c.have) + '</p>' : '<p class=muted>Nothing yet.</p>') + (c.note ? '<p class=muted>' + esc(c.note) + '</p>' : '')
    + ((c.proposed || []).length ? '<ul class=prop>' + c.proposed.map((p) => '<li>' + (p.creative ? '<span class="chip new">creative</span> ' : '') + '<strong>' + esc(p.name) + '</strong> <span class=muted>' + esc(p.kind) + '</span><br>' + esc(p.why) + (p.from ? '<br><span class=muted>Made by: ' + esc(p.from) + '</span>' : '') + '</li>').join('') + '</ul>' : '') + '</div>').join('');
  const counts = (D.directions || []).flatMap((d) => d.stages).reduce((a, s) => { a[s.status] = (a[s.status] || 0) + 1; return a; }, {});
  const R = D.routing || {};
  m.innerHTML = '<div class=card><p><strong>' + esc(D.title) + '</strong></p><p>' + esc(D.summary) + '</p>'
    + '<p class=muted>' + Object.entries(counts).map(([k, n]) => n + ' ' + esc(statusWord[k] || k)).join(', ') + '. Tap a stage to see what it takes in, puts out and borrows.</p>'
    + '<p class=legend><span class="stg exists">built</span> <span class="stg partial">part built</span> <span class="stg new">to build</span></p></div>'
    + (D.directions || []).map(lane).join('')
    + '<div class=card><p><strong>How a task finds its skills</strong></p><p>' + esc(R.how || '') + '</p>'
    + ((R.signals || []).length ? '<div class=scroll><table><tr><th>Signal</th><th>Weight</th><th>From</th></tr>' + R.signals.map((s) => '<tr><td>' + esc(s.name) + '</td><td>' + esc(s.weight) + '</td><td>' + esc(s.from) + '</td></tr>').join('') + '</table></div>' : '')
    + (R.no_match ? '<p><strong>When nothing matches:</strong> ' + esc(R.no_match) + '</p>' : '') + '</div>'
    + '<div class=card><p><strong>What we have and what we are missing</strong></p><div class=covgrid>' + cov + '</div></div>'
    + ((D.decisions || []).length ? '<div class=card><p><strong>Open decisions</strong></p>' + D.decisions.map((x) => '<div class=q><p><strong>' + esc(x.question) + '</strong></p>' + ((x.options || []).length ? '<p class=muted>' + x.options.map(esc).join(' / ') + '</p>' : '') + (x.answer ? '<p><strong>Your call' + (x.answered ? ', ' + esc(x.answered) : '') + ':</strong> ' + esc(x.answer) + '</p>' : '<p>Recommended: ' + esc(x.recommend) + '</p>') + '<p class=muted>' + esc(x.why) + '</p></div>').join('') + '</div>' : '')
    + ((D.failure_modes || []).length ? '<div class=card><p><strong>What could go wrong</strong></p><div class=scroll><table><tr><th>Risk</th><th>Caught by</th></tr>' + D.failure_modes.map((f) => '<tr><td>' + esc(f.risk) + '</td><td>' + esc(f.caught_by) + '</td></tr>').join('') + '</table></div></div>' : '')
    + ((D.build_order || []).length ? '<div class=card><p><strong>Build order</strong></p><ol>' + D.build_order.map((b) => '<li>' + esc(b.what) + ((b.after || []).filter((x) => x).length ? ' <span class=muted>after ' + b.after.filter((x) => x).join(', ') + '</span>' : '') + ((b.touches || []).length ? '<br><span class=muted>' + b.touches.map(esc).join(', ') + '</span>' : '') + '</li>').join('') + '</ol></div>' : '');
  m.querySelectorAll('.stg[data-d]').forEach((b) => b.onclick = () => {
    const box = document.getElementById('sd' + b.dataset.d);
    const s = D.directions[b.dataset.d].stages[b.dataset.s];
    const open = b.classList.contains('on');
    b.parentNode.querySelectorAll('.stg').forEach((x) => x.classList.remove('on'));
    box.innerHTML = open ? '' : stageDetail(s);
    if (!open) b.classList.add('on');
  });
}
let C = null, F = { kind: '', q: '', unused: false, trust: '' };
const TRUST = { proven: 'proven', examining: 'in an exam', used: 'used, unproven', idle: 'idle' };
async function renderSystem(m) {
  C = await fetch(q('/api/catalog')).then((r) => r.json());
  if (C.missing) { m.innerHTML = '<div class=card><p>No inventory yet. Run <code>loopforge inventory &lt;inventory.yaml&gt;</code>, then start the workbench with <code>--catalog</code> pointing at its catalog.json.</p></div>'; return; }
  const items = C.items, used30 = items.filter((i) => i.d30 > 0).length, never = items.filter((i) => !i.total).length;
  const ch = C.changes ? '<p class=muted>Since ' + esc(C.changes.since) + ': ' + C.changes.added.length + ' added, ' + C.changes.removed.length + ' removed.' + (C.changes.added.length ? ' New: ' + C.changes.added.map(esc).join(', ') : '') + '</p>' : '';
  const kinds = [...new Set(items.map((i) => i.kind))];
  m.innerHTML = '<div class=card><div class=stats>'
    + '<div><strong>' + items.length + '</strong>in the inventory</div>'
    + '<div><strong>' + used30 + '</strong>used in the last 30 days</div>'
    + '<div><strong>' + never + '</strong>never used</div>'
    + '<div><strong>' + items.filter((i) => i.trust === 'proven').length + '</strong>proven by an exam</div>'
    + '<div><strong>' + items.filter((i) => i.trust === 'examining').length + '</strong>in an exam now</div>'
    + '<div><strong>' + C.coverage.filter((c) => c.status === 'none').length + '</strong>areas with nothing</div></div>'
    + '<p class=muted>Built ' + esc(C.built.slice(0, 16).replace('T', ' ')) + ' from ' + C.transcripts.files + ' session files.</p>' + ch + '</div>'
    + '<div class=card><p><strong>Coverage</strong> <span class=muted>what we have for each kind of work, and whether it gets used</span></p><div class=scroll><table><tr><th>Area</th><th>Status</th><th>What covers it (uses in 30 days)</th></tr>'
    + C.coverage.map((c) => '<tr><td>' + esc(c.area) + '</td><td><span class="tag ' + c.status + '">' + ({ none: 'nothing', idle: 'not used', used: 'in use' })[c.status] + '</span></td><td>'
      + (c.items.length ? c.items.map((i) => i.missing ? '<s>' + esc(i.name) + '</s>' : esc(i.name) + ' (' + i.d30 + ')').join(', ') : '<span class=muted>nothing yet</span>') + '</td></tr>').join('')
    + '</table></div></div>'
    + '<div class=card><p><strong>Everything</strong></p><div class=filters>'
    + '<select id=fk aria-label="Kind"><option value="">All kinds</option>' + kinds.map((k) => '<option' + (F.kind === k ? ' selected' : '') + '>' + esc(k) + '</option>').join('') + '</select>'
    + '<input id=fq type=text aria-label="Search" placeholder="Search names and descriptions" value="' + esc(F.q) + '">'
    + '<select id=ft aria-label="Trust"><option value="">Any trust</option>' + ['proven', 'examining', 'used', 'idle'].map((k) => '<option value=' + k + (F.trust === k ? ' selected' : '') + '>' + TRUST[k] + '</option>').join('') + '</select>'
    + '<label><input id=fu type=checkbox' + (F.unused ? ' checked' : '') + '> Never used only</label></div><div class=scroll id=tbl></div></div>'
    + (C.unknown.length ? '<div class=card><p><strong>Used but not in the inventory</strong> <span class=muted>renamed, uninstalled, or missing from the config</span></p><p>' + C.unknown.map((u) => esc(u.key) + ' (' + u.d30 + ')').join(', ') + '</p></div>' : '');
  const draw = () => {
    const rows = items.filter((i) => (!F.trust || i.trust === F.trust) && (!F.kind || i.kind === F.kind) && (!F.unused || !i.total) && (!F.q || (i.name + ' ' + (i.description || '')).toLowerCase().includes(F.q.toLowerCase())));
    document.getElementById('tbl').innerHTML = '<table><tr><th>Name</th><th>Kind</th><th>Trust</th><th class=n>30d</th><th class=n>7d</th><th class=n>All</th><th>Last used</th><th class=n>Open obs</th></tr>'
      + rows.map((i) => '<tr><td><strong>' + esc(i.name) + '</strong><br><span class=muted>' + esc(i.description || '') + '</span></td><td>' + esc(i.loop_kind ? 'loop, ' + i.loop_kind : i.kind) + '</td><td>' + (i.trust ? '<span class="tag t-' + esc(i.trust) + '">' + esc(TRUST[i.trust] || i.trust) + '</span>' : '') + '</td><td class=n>' + i.d30 + '</td><td class=n>' + i.d7 + '</td><td class=n>' + i.total + '</td><td>' + esc(i.last_used || 'never') + '</td><td class=n>' + (i.observations_open || '') + '</td></tr>').join('')
      + '</table><p class=muted>' + rows.length + ' shown</p>';
  };
  document.getElementById('fk').onchange = (e) => { F.kind = e.target.value; draw(); };
  document.getElementById('fq').oninput = (e) => { F.q = e.target.value; draw(); };
  document.getElementById('ft').onchange = (e) => { F.trust = e.target.value; draw(); };
  document.getElementById('fu').onchange = (e) => { F.unused = e.target.checked; draw(); };
  draw();
}
// After a pick: the grader's read of the same pair, if it graded this batch.
// Each note can be marked wrong with the right opinion; anything it missed can be
// added. Picks stay blind; this shows only once the owner has chosen.
let revealing = false;
function pageReveal(qbox, loopName, id, J, said) {
  const yn = { pass: 'Yes', fail: 'No' };
  const head = '<p><strong>' + esc(loopName) + '</strong></p>';
  if (!J) { qbox.innerHTML = head + '<p class=muted>You said ' + yn[said] + '. No grader read for this one.</p>'; return; }
  const note = (n) => '<li class="gn ' + (n.verdict === 'no' ? 'miss' : n.verdict === 'yes' ? 'meet' : 'na') + '"><span class=gv>' + esc(n.verdict === 'yes' ? 'Yes' : n.verdict === 'no' ? 'No' : 'n/a') + '</span> ' + esc(n.says)
    + (n.kind === 'error' ? ' <span class="chip partial">error</span>' : '') + (n.evidence ? '<br><span class=muted>' + esc(n.evidence) + '</span>' : '')
    + (n.corrected ? '<br><strong>You said:</strong> ' + esc(n.corrected) : '<br><button class=wrong data-n=' + n.i + '>Wrong</button><span class=fix></span>') + '</li>';
  qbox.classList.add('reveal');
  qbox.innerHTML = head + '<p><strong>You said ' + yn[J.owner] + '. The grader said ' + yn[J.verdict] + '.</strong> ' + (J.agrees ? '<span class="tag ok">agrees</span>' : '<span class="tag missing">disagrees</span>') + '</p>'
    + (J.why ? '<p>' + esc(J.why) + '</p>' : '')
    + votesLine(J, yn)
    + (J.notes.length ? '<ul class=gnotes>' + J.notes.map(note).join('') + '</ul>' : '')
    + (J.missed.length ? '<p class=muted>You added: ' + J.missed.map(esc).join(' / ') + '</p>' : '')
    + '<div class=row><input type=text class=gmiss aria-label="Something it missed" placeholder="Something it missed?"><button class="save gadd">Add</button></div>';
  const correct = async (noteIdx, right) => {
    const r = await post('/api/correct-page', { loop: loopName, case: id, note: noteIdx, right });
    if (r.error) return alert(r.error);
    const J2 = await fetch(q('/api/judge-page?loop=' + encodeURIComponent(loopName) + '&case=' + encodeURIComponent(id))).then((x) => x.json());
    pageReveal(qbox, loopName, id, J2, said);
  };
  qbox.querySelectorAll('.wrong').forEach((b) => b.onclick = () => {
    const box = b.nextElementSibling;
    box.innerHTML = '<div class=row><input type=text aria-label="What is right" placeholder="What is right?"><button class=save>Save</button></div>';
    const input = box.querySelector('input');
    box.querySelector('button').onclick = () => { if (input.value.trim()) correct(Number(b.dataset.n), input.value); };
    b.remove(); input.focus();
  });
  qbox.querySelector('.gadd').onclick = () => { const v = qbox.querySelector('.gmiss').value; if (v.trim()) correct(null, v); };
}
async function pick(l, b, p, choice) {
  const r = await post('/api/pick', { loop: l.name, batch: b.batch, pair: p.pair, pick: choice });
  if (r.error) { alert(r.error); return load(); }
  const J = await fetch(q('/api/judge?loop=' + encodeURIComponent(l.name) + '&batch=' + encodeURIComponent(b.batch) + '&pair=' + encodeURIComponent(p.pair))).then((x) => x.json());
  if (!J || J.none || J.error) return load();
  revealing = true;
  showJudge(l, b, p, J);
}
function showJudge(l, b, p, J) {
  const m = document.querySelector('main');
  const word = { left: 'Left', right: 'Right', tie: 'About the same' };
  const note = (n) => '<li class="gn ' + esc(n.verdict === 'no' ? 'miss' : n.verdict === 'yes' ? 'meet' : 'na') + '"><span class=gv>' + esc(n.verdict === 'yes' ? 'Yes' : n.verdict === 'no' ? 'No' : 'n/a') + '</span> ' + esc(n.says)
    + (n.kind === 'error' ? ' <span class="chip partial">error</span>' : '') + (n.evidence ? '<br><span class=muted>' + esc(n.evidence) + '</span>' : '')
    + (n.corrected ? '<br><strong>You said:</strong> ' + esc(n.corrected) : '<br><button class=wrong data-n=' + n.i + '>Wrong</button><span class=fix id=fx' + n.i + '></span>') + '</li>';
  const sideNotes = (s) => J.notes.filter((n) => n.side === s);
  m.innerHTML = '<div class=card><p><strong>You picked ' + esc(word[J.owner]) + '. The grader picked ' + esc(word[J.pick]) + '.</strong> ' + (J.agrees ? '<span class="tag ok">agrees</span>' : '<span class="tag missing">disagrees</span>') + '</p>'
    + (J.why ? '<p>' + esc(J.why) + '</p>' : '')
    + votesLine(J, word)
    + '<p class=muted>Tap Wrong on anything it got wrong and say what is right. That is how it learns your eye.</p>'
    + ['left', 'right'].map((s) => sideNotes(s).length ? '<h3>' + word[s] + '</h3><ul class=gnotes>' + sideNotes(s).map(note).join('') + '</ul>' : '').join('')
    + (J.missed.length ? '<p class=muted>You added: ' + J.missed.map(esc).join(' / ') + '</p>' : '')
    + '<label class=muted for=gm>Something it missed?</label><div class=row><textarea id=gm rows=2></textarea><button class=save id=gms>Add</button></div>'
    + '<div class=picks><button id=gnext>Next pair</button></div></div>';
  const correct = async (noteIdx, right) => {
    const r = await post('/api/correct', { loop: l.name, batch: b.batch, pair: p.pair, note: noteIdx, right });
    if (r.error) return alert(r.error);
    const J2 = await fetch(q('/api/judge?loop=' + encodeURIComponent(l.name) + '&batch=' + encodeURIComponent(b.batch) + '&pair=' + encodeURIComponent(p.pair))).then((x) => x.json());
    showJudge(l, b, p, J2);
  };
  m.querySelectorAll('.wrong').forEach((btn) => btn.onclick = () => {
    const i = Number(btn.dataset.n);
    const box = document.getElementById('fx' + i);
    box.innerHTML = '<div class=row><input type=text id=fi' + i + ' aria-label="What is right" placeholder="What is right?"><button class=save id=fs' + i + '>Save</button></div>';
    document.getElementById('fs' + i).onclick = () => correct(i, document.getElementById('fi' + i).value);
    btn.remove();
    document.getElementById('fi' + i).focus();
  });
  document.getElementById('gms').onclick = () => { const v = document.getElementById('gm').value; if (v.trim()) correct(null, v); };
  document.getElementById('gnext').onclick = () => { revealing = false; load(); };
}

document.querySelectorAll('nav button').forEach((b) => b.onclick = () => { tab = b.dataset.tab; load(); });
addEventListener('keydown', (e) => {
  if (tab !== 'pairs' || revealing || /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const k = { '1': 'left', '2': 'right', '0': 'tie' }[e.key];
  const n = S && nextPair();
  if (k && n) pick(n.l, n.b, n.p, k);
});
load();
</script></body></html>`;

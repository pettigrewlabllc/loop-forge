import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as L from '../src/loops.mjs';
import * as G from '../src/grader.mjs';
import * as P from '../src/pages.mjs';
import * as V from '../src/local-voter.mjs';
import { latestFinding } from '../src/workbench.mjs';

// A small RGB PNG, every row written with the given filter type.
function png(w, h, at, filter = 0) {
  const row = w * 3, px = Buffer.alloc(row * h), raw = Buffer.alloc((row + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.fill(at(x, y), (y * w + x) * 3, (y * w + x) * 3 + 3);
  for (let y = 0; y < h; y++) {
    raw[y * (row + 1)] = filter;
    for (let i = 0; i < row; i++) {
      const a = i >= 3 ? px[y * row + i - 3] : 0, b = y ? px[(y - 1) * row + i] : 0, c = y && i >= 3 ? px[(y - 1) * row + i - 3] : 0;
      const q = a + b - c, [x, z, t] = [a, b, c].map((v) => Math.abs(q - v));
      raw[y * (row + 1) + 1 + i] = px[y * row + i] - [0, a, b, (a + b) >> 1, x <= z && x <= t ? a : z <= t ? b : c][filter];
    }
  }
  const chunk = (t, d) => { const n = Buffer.alloc(4); n.writeUInt32BE(d.length); return Buffer.concat([n, Buffer.from(t), d, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const W = 48, H = 96;
const OLD = png(W, H, (x, y) => (y > 72 ? 20 : 220));                    // button at the bottom
const OLD_ANIMATED = png(W, H, (x, y) => (y > 72 ? 20 : x < 4 && y < 16 ? 90 : 220));   // same page, a few cells moved
const NEW = png(W, H, (x, y) => (y < 40 ? 20 : 220));                    // button at the top

function pageLoop(name = 'cta', root = mkdtempSync(join(tmpdir(), 'lf-pages-')), extra = 'looks_at: first-screen\n') {
  const dir = L.scaffold(join(root, name), { kind: 'script', purpose: 'Button on first screen.' });
  appendFileSync(join(dir, 'contract.yaml'), '\n' + extra);
  mkdirSync(join(dir, 'exam', 'cases', 'a'), { recursive: true }); writeFileSync(join(dir, 'exam', 'cases', 'a', 'page.yaml'), 'url: https://x/a\n');
  mkdirSync(join(dir, 'grader'), { recursive: true });
  return { root, dir, loop: L.loadLoop(dir), judge: join(dir, 'grader', 'judge.jsonl') };
}
function capture(dir, run, shot, { verdict = null, full = null } = {}) {
  const s = join(dir, 'runs', run, 'shots'); mkdirSync(s, { recursive: true }); writeFileSync(join(s, 'a.png'), shot);
  if (full) { writeFileSync(join(s, 'a-full.png'), full); writeFileSync(join(s, 'a-full-01.png'), full); }
  if (verdict) { mkdirSync(join(dir, 'runs', run, 'out'), { recursive: true }); writeFileSync(join(dir, 'runs', run, 'out', 'a.json'), JSON.stringify({ verdict, box: { top: 1 } })); }
}
const put = (f, r) => appendFileSync(f, JSON.stringify(r) + '\n');

test('fingerprint: every PNG row filter reads the same; animation is under the line, a redesign is over', () => {
  const d = mkdtempSync(join(tmpdir(), 'lf-fp-'));
  const fp = (b) => { writeFileSync(join(d, 'x.png'), b); return P.fingerprint(join(d, 'x.png')); };
  const grad = (f) => fp(png(W, H, (x, y) => (x * 5 + y * 2) % 256, f));
  for (const f of [1, 2, 3, 4]) assert.equal(grad(f), grad(0));
  const small = P.changed(fp(OLD), fp(OLD_ANIMATED));
  assert.ok(small > 0 && small <= P.CHANGED, String(small));
  assert.ok(P.changed(fp(OLD), fp(NEW)) > P.CHANGED);
  assert.equal(P.changed(fp(OLD), fp(png(W, H * 2, () => 220))), 1);
  assert.equal(fp(Buffer.from('not a png')), null);
});

test('a vote on an older version of the page stops counting, and the page asks for a new read', () => {
  const { dir, loop, judge } = pageLoop();
  capture(dir, 'r1', OLD, { verdict: 'fail' });
  put(judge, { case: 'a', verdict: 'fail', notes: [], seen: P.stamp(loop, 'a') });
  assert.equal(G.reviewQueue(loop).items[0].consensus, 'fail');
  assert.equal(G.needsGrade(loop, 'a'), false);
  capture(dir, 'r2', OLD_ANIMATED);
  assert.equal(G.needsGrade(loop, 'a'), false);      // animation is not a new page
  assert.equal(G.scriptVerdict(loop, 'a'), 'fail');
  capture(dir, 'r3', NEW);
  assert.equal(G.reviewQueue(loop).items[0].reason, 'no grader read');
  assert.equal(G.needsGrade(loop, 'a'), true);
  assert.equal(G.gradeReport(loop).stale, 1);
  assert.equal(G.scriptVerdict(loop, 'a'), null);    // the script measured the old page too
  assert.equal(latestFinding(loop, 'a').found.box, null);
  put(judge, { case: 'a', verdict: 'pass', notes: [], seen: P.stamp(loop, 'a') });
  assert.equal(G.reviewQueue(loop).items[0].consensus, 'pass');
});

test('a vote that does not say what it saw does not count once there are screenshots', () => {
  const { dir, loop, judge } = pageLoop();
  put(judge, { case: 'a', verdict: 'pass', notes: [] });
  assert.equal(G.needsGrade(loop, 'a'), false);
  capture(dir, 'r1', OLD);
  assert.equal(G.needsGrade(loop, 'a'), true);
});

test('an answer is compared with votes on the page it was given on, even after the page changes', () => {
  const { dir, loop, judge } = pageLoop();
  capture(dir, 'r1', OLD);
  put(judge, { case: 'a', verdict: 'fail', notes: [], seen: P.stamp(loop, 'a') });
  L.labelCase(loop, 'a', 'fail');
  capture(dir, 'r2', NEW);
  put(judge, { case: 'a', verdict: 'fail', notes: [], voter: 'other', seen: P.stamp(loop, 'a') });
  const r = G.gradeReport(loop);
  assert.deepEqual([r.compared, r.agree], [1, 1]);
  assert.equal(r.voters.other, undefined);
  assert.equal(G.gate(loop, 'c1').items, 0);         // nor can it test a grader on the new page
  L.labelCase(loop, 'a', 'pass');
  assert.equal(G.gradeReport(loop).compared, 0);
  assert.equal(G.gate(loop, 'c1').items, 1);
});

test('every loop reads the newest capture in the root, and the whole-page question notices a change below the fold', () => {
  const { root, dir, loop } = pageLoop('aaa');
  const b = pageLoop('zzz', root, 'looks_at: whole-page\n');
  capture(dir, 'r1', OLD, { full: png(W, 400, () => 220) });
  const seenA = P.stamp(loop, 'a'), seenB = P.stamp(b.loop, 'a');
  capture(b.dir, 'r2', OLD, { full: png(W, 600, () => 220) });
  assert.match(P.currentCapture(loop, 'a').from, /^zzz\/r2$/);
  assert.equal(P.matcher(loop, 'a').seen(seenA), true);
  assert.equal(P.matcher(b.loop, 'a').seen(seenB), false);
});

test('local page vote: describes first, one question, first screen only; a changed question retires the vote', async () => {
  const { dir, loop: bare } = pageLoop();
  capture(dir, 'r1', OLD);
  const page = (l) => ({ id: 'a', seen: P.stamp(l, 'a'), ...P.currentCapture(l, 'a') });
  assert.deepEqual(await V.votePages([bare], [page(bare)], { model: 'm' }), []);   // no question, no vote
  appendFileSync(join(dir, 'contract.yaml'), "local_vote:\n  describe: 'List the buttons.'\n  ask: 'Is it whole?'\n");
  const loop = L.loadLoop(dir);
  let body;
  const fetchImpl = async (_u, o) => { body = JSON.parse(o.body); return { ok: true, json: async () => ({ message: { content: '{"see":"a sliver","answer":"no"}' } }) }; };
  const [row] = await V.votePages([loop], [page(loop)], { model: 'm', fetchImpl });
  assert.equal(row.verdict, 'fail');
  assert.equal(body.messages[0].images.length, 1);
  assert.deepEqual(Object.keys(body.format.properties), ['see', 'answer']);
  assert.ok(body.messages[0].content.indexOf('List the buttons.') < body.messages[0].content.indexOf('Is it whole?'));
  assert.equal(G.reviewQueue(loop).items[0].consensus, 'fail');
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8').replace('Is it whole?', 'Is it red?'));
  assert.equal(G.reviewQueue(L.loadLoop(dir)).items[0].consensus, null);
  assert.match(G.gradePagesPrompt([loop], { domain: 'page', criteria: [] }, [page(loop)]), new RegExp(`\\[seen ${row.seen}\\]`));
});

test('contract: looks_at and local_vote are checked', () => {
  assert.throws(() => pageLoop('x', undefined, 'looks_at: sideways\nlocal_vote: { ask: hi }\n'), /looks_at[\s\S]*local_vote/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as L from '../src/loops.mjs';
import * as G from '../src/grader.mjs';
import * as V from '../src/local-voter.mjs';

const RUBRIC = "domain: copy\ncriteria:\n  - id: facts-only\n    says: 'Only facts from the brief?'\n    kind: error\n    sources: ['repo:x y.md']\n";

// n pairs; champion text short, baseline long (so "longer" is the right side when not swapped).
function pairsLoop(n = 6) {
  const root = mkdtempSync(join(tmpdir(), 'lf-votes-'));
  const dir = L.scaffold(join(root, 'voice'), { kind: 'judgment', purpose: 'Writes a line.' });
  const pairs = [];
  for (let i = 1; i <= n; i++) {
    for (const v of ['a', 'b']) { const out = join(dir, 'runs', `r-${v}`, 'out'); mkdirSync(out, { recursive: true }); writeFileSync(join(out, `c${i}.md`), v === 'a' ? 'Short and plain.' : 'A much longer version that keeps going and going with padding.'); }
    pairs.push({ pair: `p${i}`, case: `c${i}`, left: { run: 'r-a', version: 'champion', file: join(dir, 'runs', 'r-a', 'out', `c${i}.md`) }, right: { run: 'r-b', version: 'baseline', file: join(dir, 'runs', 'r-b', 'out', `c${i}.md`) } });
  }
  mkdirSync(join(dir, 'pairs', 'b1'), { recursive: true });
  writeFileSync(join(dir, 'pairs', 'b1', 'pairs.json'), JSON.stringify({ loop: 'voice', batch: 'b1', runs: ['r-a', 'r-b'], pairs }));
  const rp = join(root, 'r.yaml'); writeFileSync(rp, RUBRIC);
  return { dir, loop: L.loadLoop(dir), rubric: G.loadRubric(rp), judge: join(dir, 'pairs', 'b1', 'judge.jsonl') };
}
// A loop that asks a local model one page question, and that question's stamp.
const ASKS = "local_vote: { describe: 'List the buttons.', ask: 'Is it whole?' }\n";
const asks = (dir) => { appendFileSync(join(dir, 'contract.yaml'), '\n' + ASKS); return V.askedOf(L.loadLoop(dir)); };
const put = (f, r) => appendFileSync(f, JSON.stringify(r) + '\n');

test('votes: a swapped vote is flipped back; disagreement makes it unsure; longer side is flagged', () => {
  const { loop, rubric, judge } = pairsLoop(2);
  put(judge, { pair: 'p1', pick: 'left', notes: [] });
  put(judge, { pair: 'p1', pick: 'right', voter: 'claude', swapped: true });      // = left once flipped: agrees
  put(judge, { pair: 'p2', pick: 'left', notes: [] });
  put(judge, { pair: 'p2', pick: 'left', voter: 'claude', swapped: true });       // = right once flipped: split
  L.recordPick(loop, 'b1', 'p1', 'left'); L.recordPick(loop, 'b1', 'p2', 'left');
  const j1 = G.judgeFor(loop, 'b1', 'p1', rubric), j2 = G.judgeFor(loop, 'b1', 'p2', rubric);
  assert.equal(j1.consensus, 'left');
  assert.deepEqual(j1.votes.map((v) => v.pick), ['left', 'left']);
  assert.equal(j2.consensus, 'unsure');
  assert.equal(j1.longer, 'right');
  const r = G.gradeReport(loop);
  assert.deepEqual([r.consensus.compared, r.consensus.agree, r.consensus.unsure], [1, 1, 1]);
  assert.deepEqual(r.longer_pick, { picked_longer: 0, of: 2 });
  assert.deepEqual(r.voters['claude swapped'], { compared: 2, agree: 1 });
});

test('queue: everything shows until trusted; then only splits, check conflicts and the 1 in 10 audit', () => {
  const { loop, judge } = pairsLoop(14);
  // 10 picked pairs where all votes agree with the owner: trust.
  for (let i = 1; i <= 10; i++) { put(judge, { pair: `p${i}`, pick: 'left', notes: [] }); put(judge, { pair: `p${i}`, pick: 'right', voter: 'claude', swapped: true }); }
  let q = G.reviewQueue(loop);
  assert.equal(q.trusted, false);
  assert.equal(q.shown, 14);
  for (let i = 1; i <= 10; i++) L.recordPick(loop, 'b1', `p${i}`, 'left');
  // pending: p11 agree, p12 split, p13 no read, p14 agree
  put(judge, { pair: 'p11', pick: 'left' }); put(judge, { pair: 'p11', pick: 'right', voter: 'claude', swapped: true });
  put(judge, { pair: 'p12', pick: 'left' }); put(judge, { pair: 'p12', pick: 'left', voter: 'claude', swapped: true });
  put(judge, { pair: 'p14', pick: 'left' }); put(judge, { pair: 'p14', pick: 'right', voter: 'claude', swapped: true });
  q = G.reviewQueue(loop);
  assert.equal(q.trusted, true);
  const by = Object.fromEntries(q.items.map((i) => [i.pair, i]));
  assert.equal(by.p12.reason, 'votes split');
  assert.equal(by.p13.reason, 'no grader read');
  assert.equal(q.items[0].pair, 'p12');
  for (const p of ['p11', 'p14']) assert.equal(by[p].show, G.isAudit(loop, `b1/${p}`));
});

test('gate: not enough evidence, rejected on a regression the owner corrected, accepted and applied otherwise', () => {
  const { loop, judge, dir } = pairsLoop(6);
  for (let i = 1; i <= 6; i++) put(judge, { pair: `p${i}`, pick: i <= 4 ? 'left' : 'right', notes: [] });
  for (let i = 1; i <= 3; i++) L.recordPick(loop, 'b1', `p${i}`, 'left');
  assert.equal(G.gate(loop, 'c1').verdict, 'not enough evidence');
  for (let i = 4; i <= 6; i++) L.recordPick(loop, 'b1', `p${i}`, 'left');
  // current grader: right on p1-p4, wrong on p5, p6. Owner corrected p2.
  G.recordCorrection(loop, 'b1', 'p2', { right: 'tone' });
  const cand = join(dir, 'pairs', 'b1', 'candidates');
  mkdirSync(cand, { recursive: true });
  // c-bad: fixes p5, p6 but breaks p2 (corrected) -> rejected even though agreement rises
  for (let i = 1; i <= 6; i++) put(join(cand, 'bad.jsonl'), { pair: `p${i}`, pick: i === 2 ? 'right' : 'left', candidate: 'bad' });
  const bad = G.gate(loop, 'bad');
  assert.equal(bad.verdict, 'rejected');
  assert.match(bad.why, /corrected/);
  // c-skip: leaves out p6 -> rejected
  for (let i = 1; i <= 5; i++) put(join(cand, 'skip.jsonl'), { pair: `p${i}`, pick: 'left', candidate: 'skip' });
  assert.match(G.gate(loop, 'skip').why, /skipped 1/);
  // c-good: all left -> 6 of 6
  for (let i = 1; i <= 6; i++) put(join(cand, 'good.jsonl'), { pair: `p${i}`, pick: 'left', candidate: 'good', notes: [] });
  const good = G.gate(loop, 'good', { apply: true });
  assert.equal(good.verdict, 'accepted');
  assert.deepEqual(good.fixed, ['b1/p5', 'b1/p6']);
  assert.equal(G.gradeReport(loop).agree, 6);
  const led = readFileSync(join(dir, 'ledger.jsonl'), 'utf8');
  assert.match(led, /"gate-rejected"/);
  assert.match(led, /"grader-revised"[^\n]*"applied":true/);
});

test('page votes: a script check that disagrees with all model votes puts the page in the queue', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-pvotes-'));
  const dir = L.scaffold(join(root, 'cta'), { kind: 'script', purpose: 'Button on first screen.' });
  mkdirSync(join(dir, 'exam', 'cases', 'a'), { recursive: true }); writeFileSync(join(dir, 'exam', 'cases', 'a', 'page.yaml'), 'url: https://x/a\n');
  mkdirSync(join(dir, 'runs', 'r1', 'out'), { recursive: true }); writeFileSync(join(dir, 'runs', 'r1', 'out', 'a.json'), JSON.stringify({ verdict: 'fail' }));
  mkdirSync(join(dir, 'grader'), { recursive: true });
  put(join(dir, 'grader', 'judge.jsonl'), { case: 'a', verdict: 'pass', notes: [] });
  put(join(dir, 'grader', 'judge.jsonl'), { case: 'a', verdict: 'pass', voter: 'ollama:qwen2.5vl:7b', asked: asks(dir) });
  const loop = L.loadLoop(dir);
  const q = G.reviewQueue(loop);
  assert.equal(q.items[0].reason, 'grader vs check');
  L.labelCase(loop, 'a', 'fail');
  const j = G.judgeForCase(loop, 'a');
  assert.equal(j.script, 'fail');
  assert.equal(j.consensus, 'pass');
  assert.equal(j.votes.length, 2);
});

test('local voter: asks both orders, writes rows as seen, the grader flips them back', async () => {
  const { loop, rubric, judge } = pairsLoop(1);
  const seen = [];
  const fetchImpl = async (url, opts) => { const body = JSON.parse(opts.body); seen.push(body); const left = body.messages[0].content.split('LEFT:\n')[1]; return { ok: true, json: async () => ({ message: { content: JSON.stringify({ pick: left.startsWith('Short') ? 'left' : 'right', why: 'plainer' }) } }) }; };
  const rows = await V.votePairs(loop, 'b1', rubric, { model: 'qwen3:8b', fetchImpl });
  assert.deepEqual(rows.map((r) => [r.pick, r.swapped]), [['left', false], ['right', true]]);
  assert.equal(seen[0].think, false);
  assert.equal(seen[0].format.properties.pick.enum.length, 3);
  L.recordPick(loop, 'b1', 'p1', 'left');
  const j = G.judgeFor(loop, 'b1', 'p1', rubric);
  assert.deepEqual(j.votes.map((v) => v.pick), ['left', 'left']);
  assert.equal(j.consensus, 'left');
  assert.match(readFileSync(judge, 'utf8'), /ollama:qwen3:8b/);
});

test('sampleImages keeps the first screen and spreads the rest top to bottom', () => {
  const tiles = Array.from({ length: 20 }, (_, i) => `t${i}`);
  assert.deepEqual(V.sampleImages({ shot: 's', tiles }, 6), ['s', 't0', 't5', 't10', 't14', 't19']);
  assert.deepEqual(V.sampleImages({ shot: 's', tiles: ['t0', 't1'] }, 6), ['s', 't0', 't1']);
});

test('swapped brief exchanges the sides and stamps the row; a candidate brief writes elsewhere', () => {
  const { loop, rubric } = pairsLoop(1);
  const t = G.gradePrompt(loop, 'b1', rubric, { swap: true });
  assert.ok(t.indexOf('LEFT:\nA much longer') > 0);
  assert.match(t, /"voter":"claude","swapped":true/);
  assert.match(G.gradePrompt(loop, 'b1', rubric, { candidate: 'c1' }), /candidates\/c1\.jsonl/);
  assert.throws(() => G.gradePrompt(loop, 'b1', rubric, { swap: true, candidate: 'c1' }), /separately/);
});

test('a voter that says the same thing every time is set aside, out of the consensus', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-stamp-'));
  const dir = L.scaffold(join(root, 'pages'), { kind: 'script', purpose: 'Good page?' });
  const j = join(dir, 'grader', 'judge.jsonl');
  mkdirSync(join(dir, 'grader'), { recursive: true });
  const asked = asks(dir);
  for (let i = 0; i < 10; i++) {
    mkdirSync(join(dir, 'exam', 'cases', `p${i}`), { recursive: true });
    writeFileSync(join(dir, 'exam', 'cases', `p${i}`, 'page.yaml'), 'url: https://x\n');
    put(j, { case: `p${i}`, verdict: i < 5 ? 'pass' : 'fail', notes: [] });
    put(j, { case: `p${i}`, verdict: 'pass', voter: 'ollama:yes-man', asked });
  }
  const loop = L.loadLoop(dir);
  const q = G.reviewQueue(loop);
  assert.equal(q.items.filter((i) => i.reason === 'votes split').length, 0);
  L.labelCase(loop, 'p7', 'fail');
  const jj = G.judgeForCase(loop, 'p7');
  assert.equal(jj.consensus, 'fail');
  assert.equal(jj.votes.find((v) => v.voter === 'ollama:yes-man').set_aside, true);
  assert.deepEqual(G.gradeReport(loop).set_aside, ['ollama:yes-man']);
});

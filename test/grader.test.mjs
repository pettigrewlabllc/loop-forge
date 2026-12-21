import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as L from '../src/loops.mjs';
import * as G from '../src/grader.mjs';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lf-grade-'));
  const dir = L.scaffold(join(root, 'voice'), { kind: 'judgment', purpose: 'Writes a line.' });
  for (const v of ['a', 'b']) {
    const out = join(dir, 'runs', `r-${v}`, 'out'); mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'c1.md'), v === 'a' ? 'Plain and clear.' : 'In today\'s fast-paced world, unlock your potential.');
  }
  const batch = 'b1';
  mkdirSync(join(dir, 'pairs', batch), { recursive: true });
  const side = (v) => ({ run: `r-${v}`, version: v === 'a' ? 'champion' : 'baseline', file: join(dir, 'runs', `r-${v}`, 'out', 'c1.md') });
  writeFileSync(join(dir, 'pairs', batch, 'pairs.json'), JSON.stringify({ loop: 'voice', batch, runs: ['r-a', 'r-b'], pairs: [{ pair: 'p1', case: 'c1', left: side('a'), right: side('b') }] }));
  const rp = join(root, 'copy.yaml');
  writeFileSync(rp, "domain: copy\ncriteria:\n  - id: no-filler\n    says: 'Free of stock filler phrases?'\n    kind: taste\n    sources: ['web:example#filler']\n  - id: facts-only\n    says: 'Only facts from the brief?'\n    kind: error\n    sources: ['repo:x y.md']\n");
  return { root, dir, loop: L.loadLoop(dir), batch, rubric: G.loadRubric(rp), rp };
}

test('rubric: every line is a cited yes/no question marked error or taste', () => {
  const { root, rubric } = setup();
  assert.equal(rubric.criteria.length, 2);
  const bad = join(root, 'bad.yaml');
  writeFileSync(bad, "domain: copy\ncriteria:\n  - id: x\n    says: 'ok?'\n    kind: vibes\n");
  assert.throws(() => G.loadRubric(bad), /error or taste[\s\S]*sources/);
});

test('grader: hidden until the owner picks, then corrections and agreement are counted', () => {
  const { loop, batch, rubric, dir } = setup();
  const row = { pair: 'p1', pick: 'left', why: 'Right side is stock filler.', notes: [{ side: 'right', criterion: 'no-filler', verdict: 'no', evidence: 'In today\'s fast-paced world' }, { side: 'left', criterion: 'facts-only', verdict: 'yes', evidence: '' }] };
  assert.deepEqual(G.validateJudgeRow(row, rubric, L.listBatches(loop)[0].pairs), []);
  assert.ok(G.validateJudgeRow({ ...row, notes: [{ side: 'up', criterion: 'nope', verdict: 'maybe' }] }, rubric, L.listBatches(loop)[0].pairs).length === 3);
  appendFileSync(join(dir, 'pairs', batch, 'judge.jsonl'), JSON.stringify(row) + '\n');
  assert.throws(() => G.judgeFor(loop, batch, 'p1', rubric), /pick first/);
  L.recordPick(loop, batch, 'p1', 'right');
  let j = G.judgeFor(loop, batch, 'p1', rubric);
  assert.equal(j.agrees, false);
  assert.equal(j.notes[0].says, 'Free of stock filler phrases?');
  assert.equal(j.notes[1].kind, 'error');
  G.recordCorrection(loop, batch, 'p1', { note: 1, right: 'It added a feeling Joel never gave.' });
  G.recordCorrection(loop, batch, 'p1', { right: 'Neither side names the price.' });
  assert.throws(() => G.recordCorrection(loop, batch, 'p1', { note: 0, right: ' ' }), /say what is right/);
  j = G.judgeFor(loop, batch, 'p1', rubric);
  assert.equal(j.notes[1].corrected, 'It added a feeling Joel never gave.');
  assert.deepEqual(j.missed, ['Neither side names the price.']);
  const r = G.gradeReport(loop);
  assert.deepEqual([r.compared, r.agree, r.trusted, r.missed], [1, 0, false, 1]);
  assert.deepEqual(r.wrong, [{ criterion: 'facts-only', n: 1 }]);
});

test('grade prompt: carries the rubric and both texts, never which version wrote which', () => {
  const { loop, batch, rubric } = setup();
  const t = G.gradePrompt(loop, batch, rubric, { brief: () => 'task: write a line' });
  assert.match(t, /no-filler \[taste\]: Free of stock filler phrases\?/);
  assert.match(t, /Plain and clear\./);
  assert.match(t, /task: write a line/);
  assert.doesNotMatch(t, /champion|baseline|r-a|r-b/);
});

test('page mode: hidden until the page is labelled, then agreement and corrections per page', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-gpage-'));
  const dir = L.scaffold(join(root, 'cta'), { kind: 'script', purpose: 'Button on first screen.' });
  for (const id of ['a', 'b']) { mkdirSync(join(dir, 'exam', 'cases', id), { recursive: true }); writeFileSync(join(dir, 'exam', 'cases', id, 'page.yaml'), `url: https://example.com/${id}\n`); }
  const loop = L.loadLoop(dir);
  const rp = join(root, 'page.yaml');
  writeFileSync(rp, "domain: page\ncriteria:\n  - id: cta-above-fold\n    says: 'Is the main button on the first screen?'\n    kind: error\n    sources: ['skill:impeccable x']\n");
  const rubric = G.loadRubric(rp);
  const row = { case: 'a', verdict: 'fail', why: 'Badge is below the fold.', notes: [{ criterion: 'cta-above-fold', verdict: 'no', evidence: 'badge at 900px' }] };
  assert.deepEqual(G.validateCaseRow(row, rubric, loop), []);
  assert.equal(G.validateCaseRow({ case: 'zz', verdict: 'meh', notes: [] }, rubric, loop).length, 2);
  mkdirSync(join(dir, 'grader'), { recursive: true });
  appendFileSync(join(dir, 'grader', 'judge.jsonl'), JSON.stringify(row) + '\n' + JSON.stringify({ case: 'b', verdict: 'pass', notes: [] }) + '\n');
  assert.throws(() => G.judgeForCase(loop, 'a', rubric), /answer first/);
  L.labelCase(loop, 'a', 'pass');
  L.labelCase(loop, 'b', 'pass');
  let j = G.judgeForCase(loop, 'a', rubric);
  assert.equal(j.agrees, false);
  assert.equal(j.notes[0].says, 'Is the main button on the first screen?');
  G.recordCaseCorrection(loop, 'a', { note: 0, right: 'The badge is at the bottom edge but fully visible.' });
  j = G.judgeForCase(loop, 'a', rubric);
  assert.equal(j.notes[0].corrected, 'The badge is at the bottom edge but fully visible.');
  const r = G.gradeReport(loop);
  assert.deepEqual([r.compared, r.agree], [2, 1]);
  assert.deepEqual(r.wrong, [{ criterion: 'cta-above-fold', n: 1 }]);
  const t = G.gradePagesPrompt([loop], rubric, [{ id: 'a', url: 'https://example.com/a', shot: '/x/a.png', full: null }]);
  assert.match(t, /cta-above-fold \[error\]/);
  assert.match(t, /first phone screen \/x\/a\.png/);
  assert.match(t, /grader\/judge\.jsonl/);
  const t2 = G.gradePagesPrompt([loop], rubric, [{ id: 'a', shot: '/x/a.png', full: '/x/a-full.png', tiles: ['/x/a-full-01.png', '/x/a-full-02.png'] }]);
  assert.match(t2, /2 phone-height slices[^\n]*\/x\/a-full-01\.png, \/x\/a-full-02\.png/);
  assert.doesNotMatch(t2, /a-full\.png/);
});

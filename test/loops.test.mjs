import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as L from '../src/loops.mjs';
import { SpecError } from '../src/spec.mjs';
import { handler, pairFile } from '../src/workbench.mjs';
import { createServer } from 'node:http';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'loopforge.mjs');

// A small verdict loop: each case is a page, the answer is "pass" or "fail".
function fixture({ holdout = 6 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lf-loops-'));
  const dir = L.scaffold(join(root, 'cta-check'), { kind: 'checked', purpose: 'Says whether the CTA is in the first viewport.' });
  const train = {}, hold = {};
  for (let i = 1; i <= 4; i++) { mkdirSync(join(dir, 'exam/cases', `t${i}`)); train[`t${i}`] = { expect: i % 2 ? 'pass' : 'fail' }; }
  for (let i = 1; i <= holdout; i++) { mkdirSync(join(dir, 'exam/cases', `h${i}`)); hold[`h${i}`] = { expect: i % 2 ? 'pass' : 'fail' }; }
  writeFileSync(join(dir, 'exam/train.yaml'), `cases: ${JSON.stringify(train)}\n`);
  writeFileSync(join(dir, 'exam/holdout.yaml'), `cases: ${JSON.stringify(hold)}\n`);
  return { root, dir, loop: L.loadLoop(dir) };
}

// Answers each case; `wrong` lists cases to get wrong.
function answer(loop, version, split, wrong = []) {
  const r = L.newRun(loop, version, split);
  const labels = L.loadLabels(loop, split);
  for (const c of r.cases) {
    const right = labels[c].expect;
    writeFileSync(join(r.dir, 'out', `${c}.txt`), wrong.includes(c) ? (right === 'pass' ? 'fail' : 'pass') : right);
  }
  return r;
}

test('scaffold makes a loop that loads, with an empty exam', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-loops-'));
  const dir = L.scaffold(join(root, 'x'), { kind: 'script' });
  const loop = L.loadLoop(dir);
  assert.equal(loop.name, 'x');
  assert.equal(loop.calls_per_case, 0);
  for (const f of ['steer.md', 'decisions.md', 'exam/train.yaml', 'exam/holdout.yaml', 'champion/README.md']) assert.ok(existsSync(join(dir, f)), f);
  assert.throws(() => L.scaffold(dir, {}), /already has/);
});

test('a contract that is not valid YAML names the file instead of crashing', () => {
  const { dir } = fixture();
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8') + 'output: out/<id>.md, "headline: x"\n');
  assert.throws(() => L.loadLoop(dir), (e) => e instanceof SpecError && /contract\.yaml: not valid YAML/.test(e.message));
});

test('exam problems: a case in both splits, a label without a folder, a folder without a label', () => {
  const { dir, loop } = fixture();
  writeFileSync(join(dir, 'exam/train.yaml'), 'cases: {t1: {expect: pass}, h1: {expect: pass}, ghost: {expect: fail}}\n');
  const probs = L.examProblems(loop).join('\n');
  assert.match(probs, /h1 is in both/);
  assert.match(probs, /ghost is labelled/);
  assert.match(probs, /t2 has no label/);
});

test('score: default verdict comparison, ledger entry, exam version pinned', () => {
  const { dir, loop } = fixture();
  const r = answer(loop, 'champion', 'train', ['t2']);
  const s = L.scoreRun(loop, r.run);
  assert.equal(s.correct, 3);
  assert.equal(s.total, 4);
  assert.deepEqual(s.cases.find((c) => c.case === 't2').status, 'fail');
  assert.equal(L.ledger(loop).filter((e) => e.event === 'score').length, 1);
  // Changing a label changes the exam, and the old run can no longer be scored.
  writeFileSync(join(dir, 'exam/train.yaml'), readFileSync(join(dir, 'exam/train.yaml'), 'utf8').replace('"t1":{"expect":"pass"}', '"t1":{"expect":"fail"}'));
  assert.throws(() => L.scoreRun(loop, r.run), /answered exam/);
});

test('score: a missing output leaves the run incomplete and out of the ledger', () => {
  const { loop } = fixture();
  const r = L.newRun(loop, 'champion', 'train');
  writeFileSync(join(r.dir, 'out', 't1.txt'), 'pass');
  const s = L.scoreRun(loop, r.run);
  assert.equal(s.complete, false);
  assert.equal(L.ledger(loop).length, 0);
});

test('score: a verify command decides pass when the contract has one', () => {
  const { dir } = fixture();
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8') + 'verify: grep -qi -- "$(printf %s {expect})" {output}\n');
  const loop = L.loadLoop(dir);
  const r = answer(loop, 'champion', 'train', ['t3']);
  assert.equal(L.scoreRun(loop, r.run).correct, 3);
});

test('holdout leak: a challenger that names a holdout case is refused', () => {
  const { dir, loop } = fixture();
  mkdirSync(join(dir, 'challengers/peeked'), { recursive: true });
  // Positive control: a real holdout id from this exam, written the way a leaked prompt would.
  writeFileSync(join(dir, 'challengers/peeked/prompt.md'), 'Be careful with case h3, the CTA is tiny.');
  const r = answer(loop, 'peeked', 'holdout');
  assert.throws(() => L.scoreRun(loop, r.run), /holdout leak.*h3/s);
  // Negative control: an id that only contains a holdout id is not a leak.
  writeFileSync(join(dir, 'challengers/peeked/prompt.md'), 'Watch for h30-style pages and th3 headings.');
  assert.equal(L.scoreRun(loop, r.run).complete, true);
});

test('holdout looks: the fourth new challenger on one exam is refused without --force-look', () => {
  const { dir, loop } = fixture();
  for (const v of ['a', 'b', 'c', 'd']) mkdirSync(join(dir, 'challengers', v), { recursive: true });
  for (const v of ['a', 'b', 'c']) L.scoreRun(loop, answer(loop, v, 'holdout').run);
  const r = answer(loop, 'd', 'holdout');
  assert.throws(() => L.scoreRun(loop, r.run), /3 challengers already scored/);
  assert.equal(L.scoreRun(loop, r.run, { forceLook: true }).complete, true);
  // Re-scoring a challenger already looked at, and the champion, are never blocked.
  L.scoreRun(loop, answer(loop, 'a', 'holdout').run);
  L.scoreRun(loop, answer(loop, 'champion', 'holdout').run);
});

test('sign test matches the exact binomial tail', () => {
  assert.equal(L.signTestP(5, 0), 1 / 32);
  assert.equal(L.signTestP(3, 0), 1 / 8);
  assert.equal(L.signTestP(0, 0), 1);
  assert.ok(Math.abs(L.signTestP(6, 1) - 8 / 128) < 1e-12);
});

test('promote: needs a significant holdout win and the owner\'s yes', () => {
  const { dir, loop } = fixture({ holdout: 6 });
  mkdirSync(join(dir, 'challengers/better'), { recursive: true });
  writeFileSync(join(dir, 'challengers/better/prompt.md'), 'new prompt');
  L.scoreRun(loop, answer(loop, 'champion', 'holdout', ['h1', 'h2', 'h3', 'h4', 'h5']).run);
  L.scoreRun(loop, answer(loop, 'better', 'holdout').run);
  const cmp = L.compareOnHoldout(loop, 'better');
  assert.deepEqual([cmp.wins, cmp.losses, cmp.better], [5, 0, true]);
  assert.equal(L.promote(loop, 'better').promoted, false);
  assert.equal(L.promote(loop, 'better', { yes: true }).promoted, true);
  assert.equal(readFileSync(join(dir, 'champion/prompt.md'), 'utf8'), 'new prompt');
  assert.ok(existsSync(join(dir, 'history/v1/README.md')));
});

test('promote: a narrow win is refused', () => {
  const { dir, loop } = fixture({ holdout: 6 });
  mkdirSync(join(dir, 'challengers/meh'), { recursive: true });
  L.scoreRun(loop, answer(loop, 'champion', 'holdout', ['h1', 'h2']).run);
  L.scoreRun(loop, answer(loop, 'meh', 'holdout', ['h3']).run);
  assert.throws(() => L.promote(loop, 'meh', { yes: true }), /won 2 and lost 1/);
});

test('decisions: parse, answer, and the default stands until answered', () => {
  const { dir, loop } = fixture();
  writeFileSync(join(dir, 'decisions.md'), '# Decisions\n\n## D1: Should learning pages put a sample lesson above the fold?\nThe panel split 3 to 2.\n- options: yes | no\n- default: yes\n- answer:\n\n## D2: Tone for download pages?\n- options: playful | plain\n- default: plain\n- answer:\n');
  const ds = L.loadDecisions(loop);
  assert.equal(ds.length, 2);
  assert.deepEqual(ds[0].options, ['yes', 'no']);
  assert.equal(ds[0].notes, 'The panel split 3 to 2.');
  L.answerDecision(loop, 'D1', 'no,\nkeep it below');
  const after = L.loadDecisions(loop);
  assert.equal(after[0].answer, 'no, keep it below');
  assert.equal(after[1].answer, '');
  assert.match(L.brief(join(dir, '..')), /D2:\*\* Tone for download pages\?/);
  assert.doesNotMatch(L.brief(join(dir, '..')), /D1:/);
});

test('steer: saving keeps the old copy and logs the edit', () => {
  const { dir, loop } = fixture();
  assert.equal(L.writeSteer(loop, '# Steer\n\nFocus on CTA wording.\n'), true);
  assert.equal(L.writeSteer(loop, '# Steer\n\nFocus on CTA wording.\n'), false);
  assert.equal(readdirSync(join(dir, 'steer-history')).length, 1);
  assert.equal(L.ledger(loop).filter((e) => e.event === 'steer').length, 1);
});

test('pairs: sides are shuffled, picks unblind to versions, judge agreement measured', () => {
  const { dir, loop } = fixture();
  mkdirSync(join(dir, 'challengers/b'), { recursive: true });
  const a = answer(loop, 'champion', 'train');
  const b = answer(loop, 'b', 'train');
  const made = L.makePairs(loop, a.run, b.run, { n: 4, batch: 'day1' });
  assert.equal(made.count, 4);
  const pairs = JSON.parse(readFileSync(join(made.dir, 'pairs.json'), 'utf8')).pairs;
  // Owner always picks the challenger's side; the judge always picks left.
  for (const p of pairs) L.recordPick(loop, 'day1', p.pair, p.left.version === 'b' ? 'left' : 'right');
  writeFileSync(join(made.dir, 'judge.jsonl'), pairs.map((p) => JSON.stringify({ pair: p.pair, pick: 'left' })).join('\n'));
  const t = L.tally(loop, 'day1');
  assert.equal(t.wins.b, 4);
  assert.equal(t.wins.champion, undefined);
  const leftIsB = pairs.filter((p) => p.left.version === 'b').length;
  assert.equal(t.judge_agreement, leftIsB / 4);
  assert.throws(() => L.recordPick(loop, 'day1', 'p1', 'both'), /left, right or tie/);
});

test('workbench: serves only pair files, records picks, steer and decisions over http', async () => {
  const { root, dir, loop } = fixture();
  mkdirSync(join(dir, 'challengers/b'), { recursive: true });
  const made = L.makePairs(loop, answer(loop, 'champion', 'train').run, answer(loop, 'b', 'train').run, { n: 2, batch: 'w' });
  writeFileSync(join(dir, 'decisions.md'), '## D1: Go?\n- options: yes | no\n- default: yes\n- answer:\n');
  assert.ok(pairFile(root, 'cta-check', 'w', 'p1', 'left'));
  assert.equal(pairFile(root, 'cta-check', 'w', 'p1', '../../contract.yaml'), null);
  assert.equal(pairFile(root, 'cta-check', 'w', 'p9', 'left'), null);

  const server = createServer(handler(root, { token: 'tok' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/state`)).status, 403);
    const st = await (await fetch(`${base}/api/state?t=tok`)).json();
    assert.equal(st.loops[0].batches[0].pending.length, 2);
    assert.match(st.brief, /Loop brief/);
    const page = await fetch(`${base}/?t=tok`);
    assert.match(await page.text(), /Which one is better\?/);
    const file = await fetch(`${base}/api/file?t=tok&loop=cta-check&batch=w&pair=p1&side=left`);
    assert.equal(file.headers.get('content-security-policy'), 'sandbox');
    const post = (p, b) => fetch(`${base}${p}?t=tok`, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json());
    assert.deepEqual(await post('/api/pick', { loop: 'cta-check', batch: 'w', pair: 'p1', pick: 'tie' }), { ok: true });
    assert.equal((await post('/api/steer', { loop: 'cta-check', text: 'new steer' })).changed, true);
    assert.deepEqual(await post('/api/decide', { loop: 'cta-check', id: 'D1', answer: 'no' }), { ok: true });
    assert.equal(L.loadDecisions(loop)[0].answer, 'no');
    assert.match((await post('/api/pick', { loop: 'nope', batch: 'w', pair: 'p1', pick: 'tie' })).error, /no loop/);
  } finally { server.close(); }
});

test('cli: loop-new, loop-run, loop-score and brief', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-cli-'));
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' });
  assert.equal(run('loop-new', join(root, 'one'), '--kind', 'script', '--purpose', 'Checks spacing.').status, 0);
  const st = run('loop-status', join(root, 'one'));
  assert.equal(st.status, 0, st.stderr);
  assert.match(st.stdout, /one \(script\)/);
  const b = run('brief', root);
  assert.match(b.stdout, /## one \(script\)/);
  assert.match(b.stdout, /Checks spacing\./);
});

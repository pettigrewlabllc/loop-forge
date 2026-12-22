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
  // Editing the challenger made it a different version, so the old run is refused...
  assert.throws(() => L.scoreRun(loop, r.run), /changed since run/);
  // ...and a fresh run of the edited version scores.
  assert.equal(L.scoreRun(loop, answer(loop, 'peeked', 'holdout').run).complete, true);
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
  assert.match(b.stdout, /\*\*one\*\* \(script\)/);
  assert.match(b.stdout, /## Needs you/);
  assert.match(b.stdout, /Checks spacing\./);
});

// ---------- the tree, events, reachable promotion ----------

function treeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'lf-tree-'));
  mkdirSync(join(root, 'system'));
  const loops = join(root, 'loops');
  const mk = (name, kind, extra = '') => {
    const d = L.scaffold(join(loops, name), { kind });
    writeFileSync(join(d, 'contract.yaml'), readFileSync(join(d, 'contract.yaml'), 'utf8').replace('status: candidate', 'status: active') + extra);
    for (const [id, arch] of [['p1', 'download'], ['p2', 'learning']]) {
      mkdirSync(join(d, 'exam/cases', id), { recursive: true });
      writeFileSync(join(d, 'exam/cases', id, 'page.yaml'), `archetype: ${arch}\n`);
    }
    writeFileSync(join(d, 'exam/train.yaml'), 'cases: {p1: {expect: pass}, p2: {expect: pass}}\n');
    return d;
  };
  // The owner hasn't judged whole pages yet; tests that need it write page labels.
  writeFileSync(join(mk('page', 'outcome', 'rollup: all\n'), 'exam/train.yaml'), 'cases: {}\n');
  mk('cta', 'script', 'parent: page\n');
  mk('store-badge', 'script', 'parent: page\napplies_to: [download]\nneeds: [cta]\n');
  return { root, loops };
}
const scoreAs = (dir, results) => {
  const loop = L.loadLoop(dir);
  const r = L.newRun(loop, 'champion', 'train');
  for (const c of r.cases) writeFileSync(join(r.dir, 'out', `${c}.txt`), results[c]);
  return L.scoreRun(loop, r.run);
};

test('tree: parents roll up applicable children per case, predecessors block', () => {
  const { loops } = treeFixture();
  let t = L.tree(loops);
  assert.deepEqual(t.problems, []);
  const page = () => t.all.find((n) => n.name === 'page');
  assert.equal(page().state, 'incomplete');
  assert.deepEqual(t.all.find((n) => n.name === 'store-badge').waits_on, ['cta']);
  scoreAs(join(loops, 'cta'), { p1: 'pass', p2: 'fail' });
  scoreAs(join(loops, 'store-badge'), { p1: 'pass', p2: 'fail' });
  t = L.tree(loops);
  // p2 is a learning page, so the download-only check doesn't count there; cta failed it.
  assert.deepEqual(page().cases, { p1: 'pass', p2: 'fail' });
  assert.equal(page().state, 'failing');
  assert.deepEqual(t.all.find((n) => n.name === 'store-badge').waits_on, ['cta']);
  scoreAs(join(loops, 'cta'), { p1: 'pass', p2: 'pass' });
  t = L.tree(loops);
  assert.equal(page().state, 'done');
  assert.deepEqual(t.all.find((n) => n.name === 'store-badge').waits_on, []);
  assert.match(L.treeText(t), /\*\*page\*\*: all pages pass \(pages 2\/2 pass\)\n  - cta: agrees with your labels \(pages 2\/2 pass, right 2\/2\)\n  - store-badge \[download\]: disagrees with some labels \(pages 1\/2 pass, right 1\/2\)/);
});

test('tree: bad parents, missing predecessors and cycles are reported', () => {
  const { loops } = treeFixture();
  const cta = join(loops, 'cta', 'contract.yaml');
  writeFileSync(cta, readFileSync(cta, 'utf8').replace('parent: page', 'parent: nowhere') + 'needs: [store-badge, ghost]\n');
  const probs = L.tree(loops).problems.join('\n');
  assert.match(probs, /parent nowhere is not a loop/);
  assert.match(probs, /needs ghost/);
  assert.match(probs, /cycle: .*cta.*store-badge.*cta|cycle: .*store-badge.*cta.*store-badge/);
});

test('editing the champion in place makes its score stale, not silently current', () => {
  const { loops } = treeFixture();
  scoreAs(join(loops, 'cta'), { p1: 'pass', p2: 'pass' });
  writeFileSync(join(loops, 'cta', 'champion', 'check.mjs'), '// edited');
  const loop = L.loadLoop(join(loops, 'cta'));
  assert.equal(L.standings(loop).versions.champion.train.stale, true);
  assert.equal(L.tree(loops).all.find((n) => n.name === 'cta').state, 'stale');
});

test('a verify command exiting 2 is an error, not a fail, and the run is incomplete', () => {
  const { dir } = fixture();
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8') + 'verify: exit 2\n');
  const loop = L.loadLoop(dir);
  const s = L.scoreRun(loop, answer(loop, 'champion', 'train').run);
  assert.equal(s.complete, false);
  assert.equal(s.errors, 4);
  assert.equal(L.ledger(loop).filter((e) => e.event === 'score').length, 0);
  assert.equal(L.ledger(loop).filter((e) => e.event === 'score-error').length, 1);
});

test('script loops promote on one fix and no breaks; a break blocks it', () => {
  const { dir } = fixture({ holdout: 4 });
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8').replace('kind: checked', 'kind: script'));
  const loop = L.loadLoop(dir);
  for (const v of ['fix1', 'mixed']) { mkdirSync(join(dir, 'challengers', v), { recursive: true }); writeFileSync(join(dir, 'challengers', v, 'x'), v); }
  L.scoreRun(loop, answer(loop, 'champion', 'holdout', ['h1', 'h2']).run);
  L.scoreRun(loop, answer(loop, 'fix1', 'holdout', ['h2']).run);
  L.scoreRun(loop, answer(loop, 'mixed', 'holdout', ['h2', 'h3']).run);
  assert.equal(L.compareOnHoldout(loop, 'fix1').better, true);
  assert.equal(L.compareOnHoldout(loop, 'mixed').better, false);
  assert.throws(() => L.promote(loop, 'mixed', { yes: true }), /broke 1/);
  // No --yes: a script that fixes one and breaks none promotes itself.
  assert.equal(L.promote(loop, 'fix1').promoted, true);
});

test('judgment loops promote on the owner\'s blind picks, and say how many more are needed', () => {
  const { dir } = fixture();
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8').replace('kind: checked', 'kind: judgment') + 'pick_plan: 5\n');
  const loop = L.loadLoop(dir);
  mkdirSync(join(dir, 'challengers/warm'), { recursive: true });
  writeFileSync(join(dir, 'challengers/warm/p.md'), 'warm');
  const a = answer(loop, 'champion', 'train'), b = answer(loop, 'warm', 'train');
  const pick = (batch) => {
    for (const p of L.listBatches(loop).find((x) => x.batch === batch).pairs) L.recordPick(loop, batch, p.pair, p.left.version === 'warm' ? 'left' : 'right');
  };
  L.makePairs(loop, a.run, b.run, { n: 4, batch: 'b1' });
  pick('b1');
  assert.equal(L.picksVerdict(loop, 'warm').wins, 4);
  assert.equal(L.picksVerdict(loop, 'warm').needed, 1);
  assert.throws(() => L.promote(loop, 'warm', { yes: true }), /1 of 5 planned picks left/);
  L.makePairs(loop, a.run, b.run, { n: 1, batch: 'b2' });
  pick('b2');
  assert.equal(L.promote(loop, 'warm', { yes: true }).promoted, true);
});

test('picks past the plan do not count, so a loss inside the plan cannot be outvoted later', () => {
  const { dir } = fixture();
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8').replace('kind: checked', 'kind: judgment') + 'pick_plan: 5\n');
  const loop = L.loadLoop(dir);
  mkdirSync(join(dir, 'challengers/warm'), { recursive: true });
  writeFileSync(join(dir, 'challengers/warm/p.md'), 'warm');
  const a = answer(loop, 'champion', 'train'), b = answer(loop, 'warm', 'train');
  const pickAll = (batch, who) => { for (const p of L.listBatches(loop).find((x) => x.batch === batch).pairs) L.recordPick(loop, batch, p.pair, p.left.version === who ? 'left' : 'right'); };
  L.makePairs(loop, a.run, b.run, { n: 1, batch: 'b1' }); pickAll('b1', 'champion');
  L.makePairs(loop, a.run, b.run, { n: 4, batch: 'b2' }); pickAll('b2', 'warm');
  L.makePairs(loop, a.run, b.run, { n: 4, batch: 'b3' }); pickAll('b3', 'warm');
  const v = L.picksVerdict(loop, 'warm');
  assert.deepEqual([v.wins, v.losses, v.left], [4, 1, 0]);
  assert.equal(v.better, false);
});

test('scores are compared within one executor only', () => {
  const { dir } = fixture({ holdout: 4 });
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8').replace('kind: checked', 'kind: script') + 'auto_promote: false\n');
  const loop = L.loadLoop(dir);
  mkdirSync(join(dir, 'challengers', 'fix'), { recursive: true }); writeFileSync(join(dir, 'challengers', 'fix', 'x'), 'x');
  const run = (v, ex, wrong) => { const r = L.newRun(loop, v, 'holdout', { executor: ex }); const labels = L.loadLabels(loop, 'holdout'); for (const c of r.cases) writeFileSync(join(r.dir, 'out', `${c}.txt`), wrong.includes(c) ? (labels[c].expect === 'pass' ? 'fail' : 'pass') : labels[c].expect); L.scoreRun(loop, r.run); };
  run('champion', 'claude', ['h1']);
  run('fix', 'qwen3:8b', []);
  const c = L.compareOnHoldout(loop, 'fix');
  assert.equal(c.ready, false);
  assert.match(c.why, /executor qwen3:8b/);
  run('champion', 'qwen3:8b', ['h1']);
  assert.equal(L.compareOnHoldout(loop, 'fix').better, true);
  assert.equal(L.compareOnHoldout(loop, 'fix').executor, 'qwen3:8b');
  // auto_promote: false keeps the owner's yes.
  assert.equal(L.promote(loop, 'fix').promoted, false);
});

test('event log: sessions write, needs stay open until resolved, the brief leads with them', () => {
  const { root, loops } = treeFixture();
  assert.equal(L.eventsPath(loops), join(root, 'system', 'events.jsonl'));
  L.recordEvent(loops, { kind: 'created', subject: 'loop:cta', session: 'leaf', detail: 'first-screen script' });
  L.recordEvent(loops, { kind: 'researched', subject: 'loop:cta', session: 'learn', source: 'papers/voyager.pdf', detail: 'skills as code' });
  L.recordEvent(loops, { kind: 'needs-joel', id: 'n1', subject: 'loop:cta', session: 'leaf', detail: 'approve the exam' });
  writeFileSync(L.eventsPath(loops), readFileSync(L.eventsPath(loops), 'utf8') + 'not json\n');
  assert.throws(() => L.recordEvent(loops, { kind: 'bogus', subject: 'x' }), /kind: one of/);
  let b = L.brief(loops);
  assert.match(b, /## Needs you \(\d+\)[\s\S]*approve the exam/);
  assert.match(b, /\*\*leaf:\*\* 1 created/);
  assert.match(b, /researched loop:cta: skills as code \(source: papers\/voyager\.pdf\)/);
  assert.match(b, /1 event line in the log could not be read/);
  L.recordEvent(loops, { kind: 'resolved', id: 'n1', subject: 'loop:cta' });
  assert.doesNotMatch(L.brief(loops), /approve the exam/);
  // Engine actions land in the same log.
  scoreAs(join(loops, 'cta'), { p1: 'pass', p2: 'pass' });
  assert.ok(L.readEvents(loops).events.some((e) => e.kind === 'scored' && e.subject === 'loop:cta'));
});

test('label: holdout_cases decide the split, relabelling moves a case, the exam version changes', () => {
  const { loops } = treeFixture();
  const dir = join(loops, 'cta');
  writeFileSync(join(dir, 'exam/train.yaml'), 'cases: {}\n');
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8') + 'holdout_cases: [p2]\n');
  const loop = L.loadLoop(dir);
  const v0 = L.examVersion(loop);
  assert.equal(L.labelCase(loop, 'p1', 'pass'), 'train');
  assert.equal(L.labelCase(loop, 'p2', 'fail'), 'holdout');
  assert.equal(L.loadLabels(loop, 'holdout').p2.expect, 'fail');
  assert.equal(L.labelCase(loop, 'p2', 'pass', 'train'), 'train');
  assert.equal(L.loadLabels(loop, 'holdout').p2, undefined);
  assert.notEqual(L.examVersion(loop), v0);
  assert.throws(() => L.labelCase(loop, 'nope', 'pass'), /no exam case/);
});

test('workbench: stable token survives restarts; state carries the tree; label over http', async () => {
  const { stableToken, state } = await import('../src/workbench.mjs');
  const f = join(mkdtempSync(join(tmpdir(), 'lf-tok-')), 'tok');
  const a = stableToken(f);
  assert.equal(stableToken(f), a);
  assert.ok(a.length >= 12);
  const { loops } = treeFixture();
  writeFileSync(join(loops, 'cta', 'exam/train.yaml'), 'cases: {}\n');
  const st = state(loops);
  assert.equal(st.tree.roots[0].name, 'page');
  assert.deepEqual(st.loops.find((l) => l.name === 'cta').unlabelled.map((u) => u.id), ['p1', 'p2']);
  const server = createServer(handler(loops, { token: 'tok' }));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/label?t=tok`, { method: 'POST', body: JSON.stringify({ loop: 'cta', case: 'p1', expect: 'pass' }) }).then((x) => x.json());
  assert.deepEqual(r, { ok: true, split: 'train' });
  assert.equal((await fetch(`${base}/api/state`)).status, 403);
  server.close();
});

test('tree: a correct check on a bad page shows the page failing, and the check trusted', () => {
  const { loops } = treeFixture();
  // Joel says p2 is a bad page; the check agrees and says fail.
  writeFileSync(join(loops, 'cta', 'exam/train.yaml'), 'cases: {p1: {expect: pass}, p2: {expect: fail}}\n');
  scoreAs(join(loops, 'cta'), { p1: 'pass', p2: 'fail' });
  const t = L.tree(loops);
  const cta = t.all.find((n) => n.name === 'cta');
  assert.deepEqual(cta.cases, { p1: 'pass', p2: 'fail' });
  assert.deepEqual(cta.trust, { correct: 2, of: 2 });
  assert.equal(cta.state, 'trusted');
  assert.equal(t.all.find((n) => n.name === 'page').cases.p2, 'fail');
  // A wrong check: it passes the bad page. The page shows pass (what the check
  // said), and the check shows it disagreed with a label.
  scoreAs(join(loops, 'cta'), { p1: 'pass', p2: 'pass' });
  const cta2 = L.tree(loops).all.find((n) => n.name === 'cta');
  assert.equal(cta2.cases.p2, 'pass');
  assert.deepEqual(cta2.trust, { correct: 1, of: 2 });
  assert.equal(cta2.state, 'wrong on some');
});

test('tree: a loop whose output is the thing made shows pages passing, not agreement', () => {
  const { loops } = treeFixture();
  const loop = L.loadLoop(join(loops, 'cta'));
  const r = L.newRun(loop, 'champion', 'train');
  writeFileSync(join(r.dir, 'out', 'p1.md'), 'headline: x\ncta: y\n');
  writeFileSync(join(r.dir, 'out', 'p2.md'), 'headline: x\ncta: y\n');
  writeFileSync(join(loops, 'cta', 'contract.yaml'), readFileSync(join(loops, 'cta', 'contract.yaml'), 'utf8') + "verify: 'grep -q y {output}'\n");
  L.scoreRun(L.loadLoop(join(loops, 'cta')), r.run);
  const n = L.tree(loops).all.find((x) => x.name === 'cta');
  assert.equal(n.trust, null);
  assert.equal(n.state, 'done');
});

test('tree: an outcome lists what it uses, so one check sits under two outcomes', () => {
  const { loops } = treeFixture();
  // A second outcome reuses cta without copying it.
  mkdirSync(join(loops, 'listing'), { recursive: true });
  writeFileSync(join(loops, 'listing', 'contract.yaml'), 'loop: listing\nversion: 1\nkind: outcome\npurpose: The store listing does its job.\nrollup: all\nuses: [cta]\n');
  const t = L.tree(loops);
  const cta = t.all.find((n) => n.name === 'cta');
  assert.deepEqual(cta.used_by.sort(), ['listing', 'page']);
  assert.ok(t.roots.some((n) => n.name === 'listing'));
  assert.equal(t.all.find((n) => n.name === 'listing').children[0].name, 'cta');
  assert.ok(!t.roots.some((n) => n.name === 'cta'));
  writeFileSync(join(loops, 'listing', 'contract.yaml'), 'loop: listing\nversion: 1\nkind: outcome\npurpose: x\nuses: [nope]\n');
  assert.ok(L.tree(loops).problems.some((p) => /uses nope/.test(p)));
});

test('admission: a new skill needs an approved exam and must beat having no skill', () => {
  const { root, dir } = fixture({ holdout: 5 });
  let loop = L.loadLoop(dir);
  assert.equal(loop.status, 'candidate');
  // Champion 5/5 on holdout, but the system wrote the exam.
  L.scoreRun(loop, answer(loop, 'champion', 'holdout').run);
  assert.match(L.admissionVerdict(loop).blockers.join(), /not approved/);
  assert.match(L.brief(root), /Approve the exam/);
  assert.throws(() => L.admit(loop), /not admitted/);
  L.approveExam(loop);
  // A no-skill baseline that already gets 4/5: the champion fixes one, breaks none.
  mkdirSync(join(dir, 'baseline'), { recursive: true });
  writeFileSync(join(dir, 'baseline', 'README.md'), 'no skill');
  L.scoreRun(loop, answer(loop, 'baseline', 'holdout', ['h1']).run);
  assert.ok(L.admissionVerdict(loop).ok);
  assert.match(L.brief(root), /beats having no skill.*Admit it/);
  L.admit(loop);
  loop = L.loadLoop(dir);
  assert.equal(loop.status, 'active');
  // Relabelling changes the exam version, so the approval no longer covers it.
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8').replace('status: active', 'status: candidate'));
  L.labelCase(L.loadLoop(dir), 'h1', 'fail');
  assert.equal(L.examApproved(L.loadLoop(dir)), false);
});

test('retirement: an active loop that no longer beats no skill is flagged, and retiring takes it off the tree', () => {
  const { root, dir } = fixture({ holdout: 5 });
  writeFileSync(join(dir, 'contract.yaml'), readFileSync(join(dir, 'contract.yaml'), 'utf8').replace('status: candidate', 'status: active'));
  const loop = L.loadLoop(dir);
  mkdirSync(join(dir, 'baseline'), { recursive: true });
  writeFileSync(join(dir, 'baseline', 'README.md'), 'no skill');
  L.scoreRun(loop, answer(loop, 'champion', 'holdout').run);
  L.scoreRun(loop, answer(loop, 'baseline', 'holdout').run);
  assert.match(L.brief(root), /no longer beats having no skill.*Retire it/);
  assert.throws(() => L.retire(loop, {}), /say why/);
  L.retire(loop, { reason: 'the model does this unaided now' });
  assert.equal(L.loadLoop(dir).status, 'retired');
  assert.ok(!L.tree(root).all.some((n) => n.name === 'cta-check'));
  assert.doesNotMatch(L.brief(root), /cta-check/);
});

test('similar: a near-copy of an existing loop is found before it is made', () => {
  const { root } = fixture();
  const hits = L.similar(root, 'cta-first-screen whether the CTA is in the first viewport');
  assert.equal(hits[0].name, 'loop:cta-check');
  assert.ok(hits[0].score >= 0.6);
  assert.deepEqual(L.similar(root, 'balance constants for a tower defense game'), []);
});

test('outcome: the owner labels whole pages, and a roll-up that disagrees is flagged', () => {
  const { root, loops } = treeFixture();
  // Every check passes p2, but Joel says the p2 page is bad.
  scoreAs(join(loops, 'cta'), { p1: 'pass', p2: 'pass' });
  writeFileSync(join(loops, 'page', 'exam/train.yaml'), 'cases: {p1: {expect: pass}, p2: {expect: fail}}\n');
  const page = L.tree(loops).all.find((n) => n.name === 'page');
  assert.deepEqual(page.disagree, [{ case: 'p2', rollup: 'pass', owner: 'fail' }]);
  assert.equal(page.state, 'wrong on some');
  assert.match(L.brief(loops), /the checks say p2 passes, you said it fails\. A check is missing or too loose/);
});

test('tree: a loop that consumes what another produces comes after it', () => {
  const { loops } = treeFixture();
  writeFileSync(join(loops, 'cta', 'contract.yaml'), readFileSync(join(loops, 'cta', 'contract.yaml'), 'utf8') + 'produces: [cta-box]\n');
  writeFileSync(join(loops, 'page', 'contract.yaml'), readFileSync(join(loops, 'page', 'contract.yaml'), 'utf8').replace('rollup: all', 'rollup: all\nconsumes: [cta-box]'));
  const t = L.tree(loops);
  const page = t.all.find((n) => n.name === 'page');
  assert.deepEqual(page.after, ['cta']);
  assert.deepEqual(page.waits_on, ['cta']);
});

test('workbench: label cards carry what the check found and serve its screenshot, nothing else', async () => {
  const W = await import('../src/workbench.mjs');
  const { root, dir } = fixture();
  const loop = L.loadLoop(dir);
  mkdirSync(join(dir, 'runs', 'r1', 'out'), { recursive: true });
  mkdirSync(join(dir, 'runs', 'r1', 'shots'), { recursive: true });
  writeFileSync(join(dir, 'runs', 'r1', 'out', 'h1.json'), JSON.stringify({ verdict: 'fail', why: 'CTA below the screen', box: { top: 900, bottom: 950, left: 20, right: 370 } }));
  writeFileSync(join(dir, 'runs', 'r1', 'shots', 'h1.png'), 'PNG');
  const f = W.latestFinding(loop, 'h1');
  assert.equal(f.found.why, 'CTA below the screen');
  assert.ok(f.shot.endsWith('h1.png'));
  assert.equal(W.latestFinding(loop, '../h1').shot, null);
  const srv = (await import('node:http')).createServer(W.handler(root, { token: 'tk' }));
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const ok = await fetch(`${base}/api/shot?t=tk&loop=cta-check&case=h1`);
    assert.equal(ok.headers.get('content-type'), 'image/png');
    assert.equal(await ok.text(), 'PNG');
    assert.equal((await fetch(`${base}/api/shot?t=tk&loop=cta-check&case=..%2Fh1`)).status, 404);
    assert.equal((await fetch(`${base}/api/shot?loop=cta-check&case=h1`)).status, 403);
  } finally { srv.close(); }
});

test('a loop can carry a plain question, and a label can be taken back with the reason kept', () => {
  const { dir } = fixture();
  const cp = join(dir, 'contract.yaml');
  writeFileSync(cp, readFileSync(cp, 'utf8') + 'question: "Can you see the whole main button without scrolling?"\n');
  const loop = L.loadLoop(dir);
  assert.equal(loop.question, 'Can you see the whole main button without scrolling?');
  L.labelCase(loop, 'h1', 'fail');
  assert.equal(L.unlabelCase(loop, 'h1', 'question was unclear'), 'fail');
  assert.ok(L.examProblems(loop).some((p) => p.includes('h1 has no label')));
  const last = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
  assert.deepEqual([last.event, last.case, last.was, last.reason], ['unlabel', 'h1', 'fail', 'question was unclear']);
  assert.equal(L.unlabelCase(loop, 'h1'), null);
});

test('workbench: the design tab reads design.json beside the inventory and refuses a bad shape', async () => {
  const W = await import('../src/workbench.mjs');
  const d = mkdtempSync(join(tmpdir(), 'lf-design-'));
  mkdirSync(join(d, 'out'), { recursive: true });
  const cat = join(d, 'out', 'catalog.json');
  assert.equal(W.designPath(cat), join(d, 'design.json'));
  assert.equal(W.designPath(cat, '/x/d.json'), '/x/d.json');
  assert.deepEqual(W.readDesign(join(d, 'design.json')), { missing: true });
  writeFileSync(join(d, 'design.json'), JSON.stringify({ version: 1, title: 't', directions: [{ id: 'task-in', stages: [{ id: 'a', name: 'A' }] }], coverage: [] }));
  assert.equal(W.readDesign(join(d, 'design.json')).directions[0].stages[0].name, 'A');
  writeFileSync(join(d, 'design.json'), JSON.stringify({ directions: [{ id: 'x' }], coverage: {} }));
  const bad = W.readDesign(join(d, 'design.json'));
  assert.equal(bad.missing, true);
  assert.equal(bad.problems.length, 2);
});

test('workbench: an unapproved exam shows its cases, and the button approves it', async () => {
  const W = await import('../src/workbench.mjs');
  const { root, dir } = fixture();
  // The fixture's scaffold makes a candidate whose exam the system wrote.
  writeFileSync(join(dir, 'exam', 'cases', 'h1', 'brief.yaml'), 'task: write a line\n');
  const before = W.state(root).loops[0];
  assert.ok(before.exam.some((c) => c.id === 'h1' && c.text.includes('write a line')));
  const srv = (await import('node:http')).createServer(W.handler(root, { token: 'tk' }));
  await new Promise((r) => srv.listen(0, r));
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/approve-exam?t=tk`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ loop: before.name }) });
    assert.equal((await r.json()).ok, true);
  } finally { srv.close(); }
  assert.equal(W.state(root).loops[0].exam, null);
});

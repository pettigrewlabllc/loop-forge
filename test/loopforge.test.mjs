import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, cpSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import * as YAML from '../vendor/yaml.mjs';
import { loadSpec, validateSpec, topoOrder, pageNodes, loadCriteria, SpecError } from '../src/spec.mjs';
import { runCheck, readingGrade } from '../src/checks.mjs';
import { gate, addCandidates, promote, quotes, routeIntegration, descendants, staleNodes } from '../src/gate.mjs';
import { record, readLedger, band } from '../src/ledger.mjs';
import { plan } from '../src/readiness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE = join(ROOT, 'examples', 'window-repair');
const CLI = join(ROOT, 'bin', 'loopforge.mjs');

// Each test gets its own copy of the real example, so fixtures come from the shipped
// spec rather than from a toy one written next to the code it tests.
function exampleCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'lf-'));
  // Copy the spec and the shipped criteria only: never a run's outputs, ledger,
  // candidates or acquired knowledge, so tests start from the same state every time.
  cpSync(EXAMPLE, dir, {
    recursive: true,
    filter: (src) => !/[\\/](runs|runs-sample|ledger)([\\/]|$)|\.candidates\.yaml$|[\\/]knowledge[\\/].+/.test(src.slice(EXAMPLE.length)),
  });
  return { dir, spec: loadSpec(join(dir, 'task.yaml')) };
}

const tiny = (nodes) => ({ task: 't', goal: 'g', path: 'x', nodes });

test('the shipped example validates and orders persona -> rival -> narrative -> hero-copy -> cta', () => {
  const { spec } = exampleCopy();
  assert.deepEqual(topoOrder(spec), ['persona', 'rival', 'narrative', 'hero-copy', 'cta']);
  assert.deepEqual(pageNodes(spec), ['persona', 'narrative', 'hero-copy', 'cta']);
});

test('topological order is deterministic: ties keep declaration order', () => {
  const s = tiny({ b: { type: 'x', brief: '.' }, a: { type: 'x', brief: '.' }, c: { type: 'x', brief: '.', needs: ['a', 'b'] } });
  assert.deepEqual(topoOrder(s), ['b', 'a', 'c']);
});

test('spec validation catches cycles, unknown deps and missing fields', () => {
  assert.throws(() => validateSpec(tiny({ a: { type: 'x', brief: '.', needs: ['b'] }, b: { type: 'x', brief: '.', needs: ['a'] } })), /cycle/);
  assert.throws(() => validateSpec(tiny({ a: { type: 'x', brief: '.', needs: ['nope'] } })), /unknown node "nope"/);
  assert.throws(() => validateSpec(tiny({ a: { brief: '.' } })), /type: required/);
  assert.throws(() => validateSpec(tiny({ A_B: { type: 'x', brief: '.' } })), /kebab-case/);
});

test('criteria validation rejects duplicates and unknown check kinds', () => {
  const { dir, spec } = exampleCopy();
  const p = join(dir, 'criteria', 'copy.yaml');
  const c = YAML.parse(readFileSync(p, 'utf8'));
  c.criteria.push({ ...c.criteria[0] });
  writeFileSync(p, YAML.stringify(c));
  assert.throws(() => loadCriteria(spec, 'copy'), /duplicate/);
  c.criteria.pop();
  c.criteria.push({ id: 'weird', kind: 'check', check: { vibes: true } });
  writeFileSync(p, YAML.stringify(c));
  assert.throws(() => loadCriteria(spec, 'copy'), /exactly one of/);
});

test('checks: positive and negative controls for each kind', () => {
  // Positive control taken from the shipped copy criteria: the filler phrase list must fire on a real filler line.
  const { spec } = exampleCopy();
  const filler = loadCriteria(spec, 'copy').criteria.find((c) => c.id === 'no-filler-claims').check;
  assert.equal(runCheck(filler, 'Northpane Glass. Quality you can trust.').pass, false);
  assert.equal(runCheck(filler, 'Your window, fixed today.').pass, true);

  assert.equal(runCheck({ max_words: 3 }, '# One two three').pass, true);
  assert.equal(runCheck({ max_words: 2 }, 'one two three').pass, false);
  assert.equal(runCheck({ min_words: 4 }, 'one two three').pass, false);
  assert.equal(runCheck({ must_include: ['Same-Day Quote'] }, 'Get a same-day quote').pass, true);
  assert.equal(runCheck({ must_include: ['same-day quote'] }, 'Get a quote').pass, false);
  assert.equal(runCheck({ max_sentence_words: 4 }, 'Short one. This sentence is far too long here.').pass, false);
  assert.equal(runCheck({ max_sentence_words: 4 }, 'Short one. Also short.').pass, true);
});

test('no-gap-notes fires on the real run that inspired it, and not on gap-free text', () => {
  // Positive control: round 3 of the first sample run, where GAP lines pushed the persona map over its limit.
  const { spec } = exampleCopy();
  const real = readFileSync(join(EXAMPLE, 'runs-sample', 'run-1', 'persona', 'round-3', 'output.md'), 'utf8');
  for (const type of ['persona-map', 'narrative', 'copy', 'cta']) {
    const check = loadCriteria(spec, type).criteria.find((c) => c.id === 'no-gap-notes')?.check;
    assert.ok(check, `${type} has no-gap-notes`);
    assert.equal(runCheck(check, real).pass, false, `${type} catches the real GAP lines`);
    assert.equal(runCheck(check, 'The gap between the panes fogs up. Same-day if you call before noon.').pass, true);
  }
});

test('reading grade separates plain from dense text', () => {
  assert.ok(readingGrade('The glass broke. We fix it today. Send a photo.') < 4);
  assert.ok(readingGrade('Comprehensive fenestration rehabilitation methodologies necessitate considerable institutional deliberation.') > 12);
});

test('command check passes on exit 0 and fails otherwise', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lf-'));
  const f = join(dir, 'out.md');
  writeFileSync(f, 'hello');
  assert.equal(runCheck({ command: ['grep', '-q', 'hello', '{file}'] }, 'hello', { file: f }).pass, true);
  assert.equal(runCheck({ command: ['grep', '-q', 'absent', '{file}'] }, 'hello', { file: f }).pass, false);
});

test('gate: a rubric criterion the judge skipped fails instead of passing silently', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'narr.md');
  writeFileSync(out, 'Beat one. Beat two.');
  const judge = { criteria: [{ id: 'beat-count', pass: true, evidence: 'ok' }, { id: 'starts-in-the-moment', pass: true, evidence: 'ok' }] };
  const v = gate(spec, 'narrative', { outputFile: out, judge });
  assert.equal(v.pass, false);
  assert.match(v.results.find((r) => r.id === 'peak-before-ask').evidence, /no ruling/);
  judge.criteria.push({ id: 'peak-before-ask', pass: true, evidence: 'ok' });
  assert.equal(gate(spec, 'narrative', { outputFile: out, judge }).pass, true);
});

test('gate: executable checks fail the node even when the judge passes everything', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'hero.md');
  writeFileSync(out, 'Quality you can trust. Get a same-day quote.');
  const judge = { criteria: ['answers-top-fear', 'no-invented-facts', 'follows-narrative'].map((id) => ({ id, pass: true })) };
  const v = gate(spec, 'hero-copy', { outputFile: out, judge });
  assert.equal(v.pass, false);
  assert.equal(v.results.find((r) => r.id === 'no-filler-claims').pass, false);
});

test('gate: a blocking confirmed finding fails the round; a non-blocking one does not', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'narr.md');
  writeFileSync(out, 'Beat one.');
  const criteria = ['beat-count', 'starts-in-the-moment', 'peak-before-ask'].map((id) => ({ id, pass: true }));
  const finding = { title: 't', evidence: 'e', proposed_criterion: { id: 'names-the-cost-of-waiting', text: 'x' } };
  assert.equal(gate(spec, 'narrative', { outputFile: out, judge: { criteria, confirmed_findings: [{ ...finding, block: false }] } }).pass, true);
  const v = gate(spec, 'narrative', { outputFile: out, judge: { criteria, confirmed_findings: [{ ...finding, block: true }] } });
  assert.equal(v.pass, false);
  assert.ok(v.results.some((r) => r.id === 'finding:names-the-cost-of-waiting'));
  record(spec, v, { runId: 'r' });
  assert.ok(!readLedger(spec.ledger_dir).some((r) => r.criterion.startsWith('finding:')));
});

test('checks-only verdict: unjudged rubric rules are not recorded as fails', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'p.md');
  writeFileSync(out, 'word '.repeat(600));
  const v = gate(spec, 'persona', { outputFile: out, judge: null, round: 3 });
  assert.equal(v.pass, false);
  record(spec, v, { runId: 'r' });
  const rows = readLedger(spec.ledger_dir);
  assert.deepEqual(rows.map((r) => [r.criterion, r.pass]), [['length', false], ['no-gap-notes', true]]);
});

test('checks-only with --carry keeps the last judged rulings for the ledger', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'p.md');
  writeFileSync(out, 'word '.repeat(600));
  const prev = { round: 2, results: [{ id: 'grounded', kind: 'rubric', pass: false, evidence: 'merged facts' }, { id: 'trigger-moment', kind: 'rubric', pass: true }] };
  const v = gate(spec, 'persona', { outputFile: out, judge: null, round: 3, carry: prev });
  assert.equal(v.results.find((r) => r.id === 'grounded').carried_from_round, 2);
  record(spec, v, { runId: 'r' });
  const got = Object.fromEntries(readLedger(spec.ledger_dir).map((r) => [r.criterion, r.pass]));
  assert.equal(got.grounded, false);
  assert.equal(got['trigger-moment'], true);
  assert.equal(got.length, false);
  assert.ok(!('fear-answer-map' in got), 'a rule judged in no round is still skipped');
});

test('candidates dedupe, and promote bumps the version and logs why', () => {
  const { spec } = exampleCopy();
  const f = [{ title: 'Claim not checkable', evidence: '"fast service" has no proof on the page', proposed_criterion: { id: 'claims-have-proof', text: 'Every claim has its proof on the page.' } }];
  assert.deepEqual(addCandidates(spec, 'copy', f, { source: 'r1' }), ['claims-have-proof']);
  assert.deepEqual(addCandidates(spec, 'copy', f, { source: 'r2' }), []);
  const before = loadCriteria(spec, 'copy').version;
  const after = promote(spec, 'copy', 'claims-have-proof', { today: '2026-12-13' });
  assert.equal(after, before + 1);
  const c = loadCriteria(spec, 'copy');
  assert.ok(c.criteria.some((x) => x.id === 'claims-have-proof' && x.origin === 'adversary'));
  assert.match(c.changelog.at(-1), /seen 2x/);
  assert.throws(() => promote(spec, 'copy', 'claims-have-proof'), /no candidate/);
});

test('promoting several candidates at once is one version bump', () => {
  const { spec } = exampleCopy();
  const mk = (id) => ({ title: id, evidence: 'e', proposed_criterion: { id, text: `rule ${id}` } });
  addCandidates(spec, 'cta', [mk('a-rule'), mk('b-rule'), mk('c-rule')], { source: 'r' });
  const before = loadCriteria(spec, 'cta').version;
  assert.equal(promote(spec, 'cta', ['a-rule', 'b-rule']), before + 1);
  const c = loadCriteria(spec, 'cta');
  assert.match(c.changelog.at(-1), /a-rule \(seen 1x\), b-rule/);
  assert.throws(() => promote(spec, 'cta', ['c-rule', 'nope']), /no candidate nope/);
});

test('ledger + band: tighten what always passes, loosen what never does, wait on thin data', () => {
  const { spec } = exampleCopy();
  for (let i = 0; i < 10; i++) {
    record(spec, {
      task: 't', node: 'hero-copy', type: 'copy', rubric_version: 1, round: 1,
      results: [
        { id: 'always', pass: true },
        { id: 'never', pass: false },
        { id: 'mixed', pass: i % 2 === 0 },
        ...(i < 3 ? [{ id: 'new', pass: true }] : []),
      ],
    }, { runId: `r${i}` });
  }
  const rows = band(readLedger(spec.ledger_dir));
  const by = Object.fromEntries(rows.map((r) => [r.criterion, r.action]));
  assert.deepEqual(by, { always: 'tighten', never: 'loosen-or-split', mixed: 'keep', new: 'wait' });
});

test('ledger reader on an empty or missing dir returns nothing, not an error', () => {
  assert.deepEqual(readLedger(join(tmpdir(), 'lf-does-not-exist-' + Date.now())), []);
});

test('plan: missing knowledge, skill and criteria become acquire tasks', () => {
  const { dir, spec } = exampleCopy();
  spec.nodes.persona.requires.skills = ['definitely-not-a-skill-xyz'];
  spec.nodes.cta.type = 'no-such-type';
  const p = plan(spec, { env: { LOOPFORGE_SKILL_DIRS: join(dir, 'skills') } });
  assert.equal(p.ready, false);
  const kinds = p.steps.flatMap((s) => s.acquire.map((a) => a.kind)).sort();
  assert.deepEqual(kinds, ['criteria', 'knowledge', 'skill']);

  mkdirSync(join(dir, 'skills', 'definitely-not-a-skill-xyz'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'definitely-not-a-skill-xyz', 'SKILL.md'), '---\nname: x\n---\n');
  writeFileSync(join(dir, 'knowledge', 'window-repair-customer.md'), '# notes');
  spec.nodes.cta.type = 'cta';
  assert.equal(plan(spec, { env: { LOOPFORGE_SKILL_DIRS: join(dir, 'skills') } }).ready, true);
});

test('CLI exit codes: plan 2 when not ready, gate 1 on fail, 65 on a bad spec', () => {
  const { dir } = exampleCopy();
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' });
  assert.equal(run('plan', join(dir, 'task.yaml')).status, 2);
  assert.equal(run('validate', join(dir, 'task.yaml')).status, 0);

  const out = join(dir, 'cta.md');
  writeFileSync(out, 'Tap for a quote.');
  const judge = join(dir, 'judge.json');
  writeFileSync(judge, JSON.stringify({ criteria: [] }));
  assert.equal(run('gate', join(dir, 'task.yaml'), 'cta', out, '--judge', judge).status, 1);

  writeFileSync(join(dir, 'bad.yaml'), 'task: t\ngoal: g\nnodes:\n  a: {type: x, brief: b, needs: [zz]}\n');
  const bad = run('validate', join(dir, 'bad.yaml'));
  assert.equal(bad.status, 65);
  assert.match(bad.stderr, /unknown node "zz"/);
});

// ---- judge flips ---------------------------------------------------------------

// Run 4's persona step, as it happened: round 2's judge failed two rules on lines
// that were word for word the same in round 1, where it passed them.
const RUN4 = join(EXAMPLE, 'runs-sample', 'run-4', 'persona');
const run4 = (r, f) => readFileSync(join(RUN4, `round-${r}`, f), 'utf8');

test('quotes pulls verbatim spans out of a judge evidence line', () => {
  assert.deepEqual(quotes('B is described as "A \'fix soon\' problem." and “short”'), ["A 'fix soon' problem."]);
  assert.deepEqual(quotes('no quotes here'), []);
});

test('run 4 round 2: a fail on text unchanged since a passing round is kept as a pass and logged', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'r2.md');
  writeFileSync(out, run4(2, 'output.md'));
  const v = gate(spec, 'persona', {
    outputFile: out, judge: JSON.parse(run4(2, 'judge.json')), round: 2,
    prev: { verdict: JSON.parse(run4(1, 'verdict.json')), text: run4(1, 'output.md') },
  });
  assert.deepEqual(v.flips.map((f) => f.criterion).sort(), ['belief-to-act', 'thin-evidence-stays-labelled']);
  for (const id of ['belief-to-act', 'thin-evidence-stays-labelled']) {
    const r = v.results.find((x) => x.id === id);
    assert.equal(r.pass, true);
    assert.equal(r.kept_from_round, 1);
  }
  assert.match(v.flips[0].judge_said, /\S/, 'the judge\'s reason is kept with the flip');
  assert.equal(v.pass, true);
});

test('a fail on text that did change is not a flip: the fail stands', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'r2.md');
  const before = run4(1, 'output.md').replace('Asking costs nothing and commits me to nothing.', 'Asking is free.');
  writeFileSync(out, run4(2, 'output.md'));
  const v = gate(spec, 'persona', {
    outputFile: out, judge: JSON.parse(run4(2, 'judge.json')), round: 2,
    prev: { verdict: JSON.parse(run4(1, 'verdict.json')), text: before },
  });
  assert.equal(v.results.find((x) => x.id === 'belief-to-act').pass, false);
  assert.deepEqual(v.flips.map((f) => f.criterion), ['thin-evidence-stays-labelled']);
});

test('a fail with no quote from the output is never treated as a flip', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'r2.md');
  writeFileSync(out, run4(2, 'output.md'));
  const judge = JSON.parse(run4(2, 'judge.json'));
  for (const c of judge.criteria) if (!c.pass) c.evidence = 'B overreaches on what the facts support.';
  const v = gate(spec, 'persona', { outputFile: out, judge, round: 2, prev: { verdict: JSON.parse(run4(1, 'verdict.json')), text: run4(1, 'output.md') } });
  assert.equal(v.flips.length, 0);
  assert.equal(v.pass, false);
});

test('flips are logged apart from pass rates, and two flips on a rule propose reword', () => {
  const { spec } = exampleCopy();
  const base = { task: 't', node: 'persona', type: 'persona-map', rubric_version: 4, round: 2, results: [{ id: 'grounded', kind: 'rubric', pass: true }] };
  record(spec, { ...base, flips: [{ criterion: 'grounded', round: 2 }] }, { runId: 'a' });
  let row = band(readLedger(spec.ledger_dir)).find((r) => r.criterion === 'grounded');
  assert.equal(row.runs, 1, 'a flip row is not a run');
  assert.equal(row.flips, 1);
  assert.equal(row.action, 'wait');
  record(spec, { ...base, flips: [{ criterion: 'grounded', round: 3 }] }, { runId: 'b' });
  row = band(readLedger(spec.ledger_dir)).find((r) => r.criterion === 'grounded');
  assert.equal(row.action, 'reword');
});

// ---- integration ---------------------------------------------------------------

test('the example plans an integration step after every node', () => {
  const { spec } = exampleCopy();
  const p = plan(spec);
  const last = p.steps.at(-1);
  assert.equal(last.id, 'integration');
  assert.ok(last.ready, 'its criteria file ships with the example');
  assert.deepEqual(last.needs, ['persona', 'narrative', 'hero-copy', 'cta']);
});

test('integration is a reserved node name and its block needs a type', () => {
  assert.throws(() => validateSpec(tiny({ integration: { type: 'x', brief: '.' } })), /reserved/);
  assert.throws(() => validateSpec({ ...tiny({ a: { type: 'x', brief: '.' } }), integration: { max_rounds: 2 } }), /integration.type/);
});

test('an integration failure reopens its owner and reruns everything built on it', () => {
  const { spec } = exampleCopy();
  assert.deepEqual([...descendants(spec, ['hero-copy'])].sort(), ['cta', 'hero-copy']);
  const r = routeIntegration(spec, [
    { id: 'asks-match-actions', kind: 'rubric', pass: false, owner: 'hero-copy' },
    { id: 'facts-agree', kind: 'rubric', pass: true },
  ]);
  assert.deepEqual(r.reopen, ['hero-copy']);
  assert.deepEqual(r.rerun, ['hero-copy', 'cta']);
  assert.deepEqual(r.unrouted, []);
});

test('an integration failure with no valid owner is reported, never guessed', () => {
  const { spec } = exampleCopy();
  const r = routeIntegration(spec, [
    { id: 'facts-agree', kind: 'rubric', pass: false, owner: 'footer' },
    { id: 'no-gap-notes', kind: 'check', pass: false },
  ]);
  assert.deepEqual(r.reopen, []);
  assert.deepEqual(r.unrouted.sort(), ['facts-agree', 'no-gap-notes']);
});

test('assemble joins finals in plan order and gate routes an integration verdict', () => {
  const { dir, spec } = exampleCopy();
  const runDir = join(dir, 'run');
  for (const id of ['persona', 'narrative', 'hero-copy', 'cta']) {
    mkdirSync(join(runDir, id), { recursive: true });
    writeFileSync(join(runDir, id, 'final.md'), `# ${id}\n\nText for ${id}.`);
  }
  const page = execFileSync('node', [CLI, 'assemble', join(dir, 'task.yaml'), runDir], { encoding: 'utf8' });
  assert.ok(page.indexOf('<!-- node: persona -->') < page.indexOf('<!-- node: cta -->'));
  const pageFile = join(dir, 'page.md');
  writeFileSync(pageFile, page);
  const judge = { criteria: [
    { id: 'asks-match-actions', pass: false, evidence: '"Call before noon" beside a text button', owner: 'hero-copy' },
    { id: 'conditions-travel-with-promises', pass: true, evidence: 'ok' },
    { id: 'unknowns-stay-unknown', pass: true, evidence: 'ok' },
    { id: 'facts-agree', pass: true, evidence: 'ok' },
  ] };
  const v = gate(spec, 'integration', { outputFile: pageFile, judge, round: 1 });
  assert.equal(v.pass, false);
  assert.deepEqual(v.rerun, ['hero-copy', 'cta']);
  assert.equal(v.output_name, 'page.md');
});

test('assemble refuses until every node has a final', () => {
  const { dir } = exampleCopy();
  const r = spawnSync('node', [CLI, 'assemble', join(dir, 'task.yaml'), join(dir, 'nowhere')], { encoding: 'utf8' });
  assert.equal(r.status, 65);
  assert.match(r.stderr, /no final\.md yet for: persona, narrative, hero-copy, cta/);
});

test('a node that passed against older task facts is reported stale', () => {
  const { dir, spec } = exampleCopy();
  const out = join(dir, 'o.md');
  writeFileSync(out, 'x');
  const v = gate(spec, 'cta', { outputFile: out, judge: { criteria: [] }, round: 1 });
  assert.match(v.context_hash, /^[0-9a-f]{12}$/);
  assert.deepEqual(staleNodes(spec, { persona: v, cta: v }), []);
  const changed = { ...spec, context: { ...spec.context, offer: 'something else' } };
  assert.deepEqual(staleNodes(changed, { persona: v, narrative: null, cta: v }), ['persona', 'cta']);
  assert.deepEqual(staleNodes(spec, { persona: { round: 1 } }), ['persona'], 'a verdict with no fingerprint counts as stale');
});

test('questions merge GAP lines across steps and rank by how many steps they block', async () => {
  const { questions, parseGaps, questionsMarkdown } = await import('../src/questions.mjs');
  assert.deepEqual(parseGaps('GAP: Business hours. With it, X can plan.\nnot a gap\nGAP: Prices'), [
    { ask: 'Business hours', unlocks: 'X can plan.', answers: [] }, { ask: 'Prices', unlocks: '', answers: [] }]);
  const { dir, spec } = exampleCopy();
  const put = (id, r, text) => { mkdirSync(join(dir, 'run', id, `round-${r}`), { recursive: true }); writeFileSync(join(dir, 'run', id, `round-${r}`, 'gaps.md'), text); };
  put('persona', 1, 'GAP: Stale question. With it, nothing.');
  put('persona', 2, 'GAP: Business hours. With it, A.\nGAP: Service area. With it, B.');
  put('cta', 1, 'GAP: Business hours. With it, C.');
  const qs = questions(spec, join(dir, 'run'));
  assert.deepEqual(qs.map((q) => [q.ask, q.steps]), [['Business hours', ['persona', 'cta']], ['Service area', ['persona']]], 'only the latest round counts');
  assert.match(questionsMarkdown(qs), /1\. \*\*Business hours\*\* \(blocks persona, cta\)/);
});

test('loopforge questions --out writes the file', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'lfq-')), 'q.md');
  const r = spawnSync(process.execPath, [join(ROOT, 'bin/loopforge.mjs'), 'questions', join(ROOT, 'examples/window-repair/task.yaml'), join(ROOT, 'examples/window-repair/runs-sample/run-4'), '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(out, 'utf8'), /^# Questions for the owner/);
});

test('nothing may build on a rival step, and role only takes "rival"', () => {
  assert.throws(() => validateSpec(tiny({ r: { type: 'x', brief: '.', role: 'rival' }, a: { type: 'x', brief: '.', needs: ['r'] } })), /rival step/);
  assert.throws(() => validateSpec(tiny({ a: { type: 'x', brief: '.', role: 'helper' } })), /one of "rival", "brief"/);
  assert.ok(validateSpec(tiny({ a: { type: 'x', brief: '.' }, r: { type: 'x', brief: '.', role: 'rival', needs: ['a'] } })));
});

test("a rival's invented text never reaches the assembled page", () => {
  const { dir } = exampleCopy();
  const runDir = join(dir, 'run');
  for (const id of ['persona', 'rival', 'narrative', 'hero-copy', 'cta']) {
    mkdirSync(join(runDir, id), { recursive: true });
    writeFileSync(join(runDir, id, 'final.md'), id === 'rival' ? 'We are rated 5 stars by everyone.' : `Text for ${id}.`);
  }
  const page = execFileSync('node', [CLI, 'assemble', join(dir, 'task.yaml'), runDir], { encoding: 'utf8' });
  assert.doesNotMatch(page, /rival|5 stars/);
  assert.match(page, /<!-- node: persona -->[\s\S]*<!-- node: narrative -->/);
  rmSync(join(runDir, 'rival'), { recursive: true });
  assert.doesNotThrow(() => execFileSync('node', [CLI, 'assemble', join(dir, 'task.yaml'), runDir], { encoding: 'utf8', stdio: 'pipe' }), 'a rival with no final does not block assembly');
});

test('a brief step must pass before assembly but stays off the page', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lf-brief-'));
  writeFileSync(join(dir, 'task.yaml'), 'task: t\ngoal: g\nnodes:\n  map:\n    type: x\n    brief: working notes\n    role: brief\n  page:\n    type: y\n    brief: the page\n    needs: [map]\n');
  const runDir = join(dir, 'run');
  mkdirSync(join(runDir, 'page'), { recursive: true });
  writeFileSync(join(runDir, 'page', 'final.md'), 'Reader text.');
  assert.throws(() => execFileSync('node', [CLI, 'assemble', join(dir, 'task.yaml'), runDir], { encoding: 'utf8', stdio: 'pipe' }), /no final\.md yet for: map/);
  mkdirSync(join(runDir, 'map'), { recursive: true });
  writeFileSync(join(runDir, 'map', 'final.md'), 'Dashboards: no proof.');
  const page = execFileSync('node', [CLI, 'assemble', join(dir, 'task.yaml'), runDir], { encoding: 'utf8' });
  assert.match(page, /Reader text/);
  assert.doesNotMatch(page, /no proof|node: map/);
});

test('an integration failure owned by the rival is unrouted, never a reopen', () => {
  const { spec } = exampleCopy();
  const r = routeIntegration(spec, [{ id: 'facts-agree', kind: 'rubric', pass: false, owner: 'rival' }]);
  assert.deepEqual(r.reopen, []);
  assert.deepEqual(r.unrouted, ['facts-agree']);
});

test("the rival's questions come after the page's, unless a page step needs the same fact", async () => {
  const { questions, questionsMarkdown } = await import('../src/questions.mjs');
  const { dir, spec } = exampleCopy();
  const put = (id, text) => { mkdirSync(join(dir, 'run', id, 'round-1'), { recursive: true }); writeFileSync(join(dir, 'run', id, 'round-1', 'gaps.md'), text); };
  put('rival', 'GAP: Will Northpane show its license before starting? With it, the page could say "We show you our license first."\nGAP: Business hours. With it, the page could say "Open 7 to 7."');
  put('persona', 'GAP: Business hours. With it, A.');
  const qs = questions(spec, join(dir, 'run'));
  assert.deepEqual(qs.map((q) => [q.ask, q.rival_only]), [['Business hours', false], ['Will Northpane show its license before starting?', true]]);
  const md = questionsMarkdown(qs);
  assert.match(md, /1\. \*\*Business hours\*\* \(blocks persona, rival\)/);
  assert.match(md, /## Lines a competitor would use[\s\S]*2\. \*\*Will Northpane show its license/);
});

test("a step's own questions never merge with each other, only across steps", async () => {
  const { questions, parseGaps } = await import('../src/questions.mjs');
  assert.deepEqual(parseGaps('GAP: How many days does it take? With a number, the page could say "3 days."'), [{ ask: 'How many days does it take?', unlocks: 'the page could say "3 days."', answers: [] }]);
  const { dir, spec } = exampleCopy();
  mkdirSync(join(dir, 'run', 'rival', 'round-1'), { recursive: true });
  writeFileSync(join(dir, 'run', 'rival', 'round-1', 'gaps.md'), 'GAP: Does Northpane take payment only after the work is done? With it, A.\nGAP: Does Northpane take payment by card? With it, B.');
  const qs = questions(spec, join(dir, 'run'));
  assert.equal(qs.length, 2, 'the rival split these on purpose');
});

test('rival questions rank by fears answered, and only the top N show in full', async () => {
  const { questions, questionsMarkdown, parseGaps } = await import('../src/questions.mjs');
  assert.deepEqual(parseGaps('GAP: Do you vacuum? With it, X. [answers: mess, None]')[0], { ask: 'Do you vacuum?', unlocks: 'X.', answers: ['mess'] });
  const { dir, spec } = exampleCopy();
  mkdirSync(join(dir, 'run', 'rival', 'round-1'), { recursive: true });
  writeFileSync(join(dir, 'run', 'rival', 'round-1', 'gaps.md'), [
    'GAP: Do you offer pet mesh? With it, A. [answers: none]',
    'GAP: Do you never ask for a deposit? With it, B. [answers: pressure, overcharged]',
    'GAP: Do you text when the van leaves? With it, C. [answers: no-show]',
  ].join('\n'));
  const qs = questions(spec, join(dir, 'run'));
  assert.deepEqual(qs.map((q) => q.ask), ['Do you never ask for a deposit?', 'Do you text when the van leaves?', 'Do you offer pet mesh?']);
  const md = questionsMarkdown(qs, { top: 2 });
  assert.match(md, /1\. \*\*Do you never ask for a deposit\?\*\* \(answers: pressure, overcharged\)\n   - B\./);
  assert.match(md, /1 more, lower ranked[\s\S]*3\. Do you offer pet mesh\?\n$/);
  assert.doesNotMatch(md, /- A\./);
  assert.match(questionsMarkdown(qs, { top: Infinity }), /- A\./);
});

test('rival questions rank to cover different fears before repeating one', async () => {
  const { coverFirst } = await import('../src/questions.mjs');
  const q = (ask, ...answers) => ({ ask, answers });
  const order = coverFirst([q('scam 1', 'scam'), q('scam 2', 'scam'), q('mess', 'mess'), q('scam+price', 'scam', 'price'), q('none')]).map((x) => x.ask);
  assert.deepEqual(order, ['scam+price', 'mess', 'scam 1', 'scam 2', 'none']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import * as YAML from '../vendor/yaml.mjs';
import { loadSpec, validateSpec, topoOrder, loadCriteria, SpecError } from '../src/spec.mjs';
import { runCheck, readingGrade } from '../src/checks.mjs';
import { gate, addCandidates, promote } from '../src/gate.mjs';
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

test('the shipped example validates and orders persona -> narrative -> hero-copy -> cta', () => {
  const { spec } = exampleCopy();
  assert.deepEqual(topoOrder(spec), ['persona', 'narrative', 'hero-copy', 'cta']);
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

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
import { plan } from '../src/readiness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE = join(ROOT, 'examples', 'window-repair');
const CLI = join(ROOT, 'bin', 'loopforge.mjs');

// Each test gets its own copy of the real example, so fixtures come from the shipped
// spec rather than from a toy one written next to the code it tests.
function exampleCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'lf-'));
  // Copy the spec and the shipped criteria only: never a run's outputs, old ledgers
  // or candidates, or acquired knowledge, so tests start from the same state every time.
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

test('CLI exit codes: plan 2 when not ready, check 1 on a failed limit, 65 on a bad spec', () => {
  const { dir } = exampleCopy();
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: 'utf8' });
  assert.equal(run('plan', join(dir, 'task.yaml')).status, 2);
  assert.equal(run('validate', join(dir, 'task.yaml')).status, 0);

  const out = join(dir, 'cta.md');
  writeFileSync(out, 'word '.repeat(500));
  assert.equal(run('check', join(dir, 'task.yaml'), 'cta', out).status, 1);

  writeFileSync(join(dir, 'bad.yaml'), 'task: t\ngoal: g\nnodes:\n  a: {type: x, brief: b, needs: [zz]}\n');
  const bad = run('validate', join(dir, 'bad.yaml'));
  assert.equal(bad.status, 65);
  assert.match(bad.stderr, /unknown node "zz"/);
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
  assert.throws(() => validateSpec({ ...tiny({ a: { type: 'x', brief: '.' } }), integration: { brief: 'x' } }), /integration.type/);
});

test('assemble joins the page steps in plan order', () => {
  const { dir } = exampleCopy();
  const runDir = join(dir, 'run');
  for (const id of ['persona', 'narrative', 'hero-copy', 'cta']) {
    mkdirSync(join(runDir, id), { recursive: true });
    writeFileSync(join(runDir, id, 'final.md'), `# ${id}\n\nText for ${id}.`);
  }
  const page = execFileSync('node', [CLI, 'assemble', join(dir, 'task.yaml'), runDir], { encoding: 'utf8' });
  assert.ok(page.indexOf('<!-- node: narrative -->') < page.indexOf('<!-- node: cta -->'));
});

test('assemble warns when the task facts changed after the run started', () => {
  const { dir } = exampleCopy();
  const task = join(dir, 'task.yaml');
  const runDir = execFileSync('node', [CLI, 'new-run', task], { encoding: 'utf8' }).trim();
  assert.match(JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')).context_hash, /^[0-9a-f]{12}$/);
  for (const id of ['persona', 'narrative', 'hero-copy', 'cta']) {
    mkdirSync(join(runDir, id), { recursive: true });
    writeFileSync(join(runDir, id, 'final.md'), 'x');
  }
  const same = spawnSync('node', [CLI, 'assemble', task, runDir], { encoding: 'utf8' });
  assert.doesNotMatch(same.stderr, /changed/);
  writeFileSync(task, readFileSync(task, 'utf8').replace('goal: >\n', 'goal: >\n  Changed. '));
  const changed = spawnSync('node', [CLI, 'assemble', task, runDir], { encoding: 'utf8' });
  assert.equal(changed.status, 0);
  assert.match(changed.stderr, /changed since this run started/);
});

test('assemble refuses until every node has a final', () => {
  const { dir } = exampleCopy();
  const r = spawnSync('node', [CLI, 'assemble', join(dir, 'task.yaml'), join(dir, 'nowhere')], { encoding: 'utf8' });
  assert.equal(r.status, 65);
  assert.match(r.stderr, /no final\.md yet for: persona, narrative, hero-copy, cta/);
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
  // A step's gaps beside its final output win over any round folder.
  writeFileSync(join(dir, 'run', 'cta', 'gaps.md'), 'GAP: Payment methods. With it, D.');
  assert.deepEqual(questions(spec, join(dir, 'run')).map((q) => q.ask), ['Business hours', 'Service area', 'Payment methods']);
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

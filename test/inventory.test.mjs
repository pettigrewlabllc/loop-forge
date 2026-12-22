import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { usageKeys, summarizeUsage, loadConfig, buildCatalog, writeCatalog, catalogMarkdown } from '../src/inventory.mjs';

const tools = [{ name: 'gv', match: 'gv.mjs' }];

test('usage keys: skill, agent, and bash tool matches', () => {
  assert.deepEqual(usageKeys({ name: 'Skill', input: { skill: 'seo' } }, tools), ['skill:seo']);
  assert.deepEqual(usageKeys({ name: 'Agent', input: { subagent_type: 'check-runner' } }, tools), ['agent:check-runner']);
  assert.deepEqual(usageKeys({ name: 'Agent', input: { prompt: 'x' } }, tools), ['agent:general-purpose']);
  assert.deepEqual(usageKeys({ name: 'Bash', input: { command: 'node lab/gv.mjs run' } }, tools), ['tool:gv']);
  assert.deepEqual(usageKeys({ name: 'Bash', input: { command: 'ls' } }, tools), []);
  // Reading or searching a tool's file is not using it.
  for (const c of ['cat lab/gv.mjs', 'grep -n run lab/gv.mjs', 'sed -n 1,5p lab/gv.mjs']) assert.deepEqual(usageKeys({ name: 'Bash', input: { command: c } }, tools), [], c);
  assert.deepEqual(usageKeys({ name: 'Bash', input: { command: 'cd x && node --inspect "lab/gv.mjs" run' } }, tools), ['tool:gv']);
  assert.deepEqual(usageKeys({ name: 'Bash', input: { command: 'ls; ./bin/gv.mjs go' } }, tools), ['tool:gv']);
  assert.deepEqual(usageKeys({ name: 'Read', input: {} }, tools), []);
});

test('usage summary windows', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const s = summarizeUsage({ '2026-12-19': 2, '2026-12-01': 3, '2026-10-01': 5 }, now);
  assert.deepEqual(s, { total: 10, d30: 5, d7: 2, last_used: '2026-12-19' });
  assert.deepEqual(summarizeUsage(undefined, now), { total: 0, d30: 0, d7: 0, last_used: null });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'lf-inv-'));
  const sk = join(root, 'skills', 'alpha'); mkdirSync(sk, { recursive: true });
  writeFileSync(join(sk, 'SKILL.md'), '---\nname: alpha\ndescription: Does alpha things. More words.\n---\nbody');
  mkdirSync(join(root, 'skills', 'beta'), { recursive: true });
  writeFileSync(join(root, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Never used: has a colon\n---\n');
  mkdirSync(join(root, 'agents')); writeFileSync(join(root, 'agents', 'runner.md'), '---\nname: runner\nmodel: haiku\n---\n');
  const tr = join(root, 'projects', 'p'); mkdirSync(tr, { recursive: true });
  const line = (day, content) => JSON.stringify({ type: 'assistant', timestamp: `${day}T10:00:00Z`, message: { content } });
  writeFileSync(join(tr, 's.jsonl'), [
    line('2026-12-19', [{ type: 'tool_use', id: 'a', name: 'Skill', input: { skill: 'alpha' } }]),
    line('2026-12-18', [{ type: 'tool_use', id: 'b', name: 'Agent', input: { subagent_type: 'runner' } }]),
    line('2026-12-18', [{ type: 'tool_use', id: 'c', name: 'Skill', input: { skill: 'ghost' } }]),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: '"tool_use" "name":"Skill"' }] } }),
    'not json "tool_use" "name":"Skill"',
  ].join('\n'));
  writeFileSync(join(root, 'inventory.yaml'), [
    'skill_dirs: [skills]', 'agent_dirs: [agents]', 'transcripts: projects', 'out_dir: out',
    'tools: [{ name: gv, match: gv.mjs }]',
    'coverage:', '  alpha-area: [alpha, runner]', '  empty-area: []', '  idle-area: [beta, missing-thing]',
  ].join('\n'));
  return root;
}

test('catalog: items, usage, unknown, coverage, and what changed', async () => {
  const root = fixture();
  const cfg = loadConfig(join(root, 'inventory.yaml'));
  const now = new Date('2026-12-20T12:00:00Z');
  const cat = await buildCatalog(cfg, { now });
  const by = Object.fromEntries(cat.items.map((i) => [i.id, i]));
  assert.equal(by['skill:alpha'].d30, 1);
  assert.equal(by['skill:alpha'].description, 'Does alpha things.');
  assert.equal(by['skill:beta'].total, 0);
  assert.equal(by['agent:runner'].model, 'haiku');
  assert.equal(by['agent:runner'].d7, 1);
  assert.equal(by['tool:gv'].total, 0);
  assert.deepEqual(cat.unknown.map((u) => u.key), ['skill:ghost']);
  const cov = Object.fromEntries(cat.coverage.map((c) => [c.area, c]));
  assert.equal(cov['alpha-area'].status, 'used');
  assert.equal(cov['empty-area'].status, 'none');
  assert.equal(cov['idle-area'].status, 'idle');
  assert.ok(cov['idle-area'].items.find((i) => i.name === 'missing-thing').missing);
  writeCatalog(cfg, cat);
  assert.ok(existsSync(join(root, 'out', 'usage-cache.json')));
  assert.equal(cat.changes, null);
  // A later day with one new skill reports it as added.
  mkdirSync(join(root, 'skills', 'gamma')); writeFileSync(join(root, 'skills', 'gamma', 'SKILL.md'), '---\nname: gamma\n---\n');
  const cat2 = await buildCatalog(cfg, { now: new Date('2026-12-21T12:00:00Z') });
  writeCatalog(cfg, cat2);
  assert.deepEqual(cat2.changes.added, ['skill:gamma']);
  assert.match(catalogMarkdown(cat2), /\| skill \| gamma \| 0 \|/);
});

test('trust: only an exam makes something proven', async () => {
  const root = fixture();
  const mk = (name, extra, ledger) => {
    const d = join(root, 'loops', name); mkdirSync(join(d, 'exam'), { recursive: true });
    writeFileSync(join(d, 'contract.yaml'), `loop: ${name}\nkind: judgment\npurpose: Examines a skill.\n${extra}`);
    writeFileSync(join(d, 'exam', 'train.yaml'), 'cases: {}\n');
    if (ledger) writeFileSync(join(d, 'ledger.jsonl'), ledger + '\n');
  };
  mk('alpha-exam', 'status: candidate\nexamines: alpha\n');
  mk('beta-exam', 'status: active\nexamines: skill:beta\n', JSON.stringify({ at: '2026-12-19T00:00:00Z', event: 'admit' }));
  mk('old-loop', '');
  writeFileSync(join(root, 'inventory.yaml'), [
    'skill_dirs: [skills]', 'agent_dirs: [agents]', 'transcripts: projects', 'out_dir: out', 'loop_roots: [loops]',
    'coverage:', '  area: [alpha, beta, runner]',
  ].join('\n'));
  const cat = await buildCatalog(loadConfig(join(root, 'inventory.yaml')), { now: new Date('2026-12-20T12:00:00Z') });
  const t = Object.fromEntries(cat.items.map((i) => [i.id, i.trust]));
  assert.equal(t['skill:alpha'], 'examining');
  assert.equal(t['skill:beta'], 'proven');
  assert.equal(t['agent:runner'], 'used');
  assert.equal(t['loop:alpha-exam'], 'examining');
  assert.equal(t['loop:beta-exam'], 'proven');
  assert.equal(t['loop:old-loop'], 'idle');
  assert.equal(cat.coverage[0].proven, 1);
});

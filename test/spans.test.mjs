import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as S from '../src/spans.mjs';
import * as L from '../src/loops.mjs';

const root = () => { const d = mkdtempSync(join(tmpdir(), 'lf-spans-')); const r = join(d, 'loops'); mkdirSync(r); return r; };

test('spans: plan, begin, end and point fold into a run with roll-up and predecessors', () => {
  const r = root();
  S.spanEvent(r, { ev: 'plan', span: 't1', kind: 'task', subject: 'task:page', title: 'PalmCue page' });
  S.spanEvent(r, { ev: 'plan', span: 't1:copy', parent: 't1', kind: 'loop', subject: 'loop:cta-copy', title: 'copy' });
  S.spanEvent(r, { ev: 'plan', span: 't1:check', parent: 't1', kind: 'loop', subject: 'loop:cta-first-screen', title: 'check', after: ['t1:copy'] });
  let run = S.runsFor(r).spans;
  assert.equal(run.get('t1').rolled, 'planned');
  assert.deepEqual(run.get('t1:check').waits_on, ['t1:copy']);
  S.spanEvent(r, { ev: 'begin', span: 't1:copy' });
  S.spanEvent(r, { ev: 'point', span: 't1:copy:skill', parent: 't1:copy', kind: 'skill', subject: 'skill:joel-voice' });
  S.spanEvent(r, { ev: 'end', span: 't1:copy', verdict: 'pass' });
  run = S.runsFor(r).spans;
  assert.equal(run.get('t1:copy').kind, 'loop', 'an end row never overwrites the kind');
  assert.deepEqual(run.get('t1:check').waits_on, []);
  assert.equal(run.get('t1').rolled, 'planned');
  S.spanEvent(r, { ev: 'begin', span: 't1:check' });
  assert.equal(S.runsFor(r).spans.get('t1').rolled, 'running');
  S.spanEvent(r, { ev: 'end', span: 't1:check', verdict: 'fail', detail: 'CTA bottom at 912px' });
  const all = S.runsFor(r);
  assert.equal(all.spans.get('t1').rolled, 'fail');
  assert.ok(all.spans.get('t1').end);
  const text = S.runsText(all);
  assert.match(text, /- PalmCue page \[task:page\].*: fail\n  - copy \[loop:cta-copy\].*: pass\n    used: skill:joel-voice\n  - check/);
  // Span rows stay out of the brief's per-session activity list, and get their own section.
  const b = L.brief(r);
  assert.match(b, /## Task runs/);
  assert.match(b, /fail: check/);
});

test('spans: bad rows are refused with a reason', () => {
  const r = root();
  assert.throws(() => S.spanEvent(r, { ev: 'start', span: 'x', kind: 'step', subject: 's' }), /ev: one of/);
  assert.throws(() => S.spanEvent(r, { ev: 'begin', span: 'x', kind: 'nope', subject: 's' }), /kind: one of/);
  assert.throws(() => S.spanEvent(r, { ev: 'end', span: 'x', verdict: 'great' }), /verdict: one of/);
  assert.throws(() => S.spanEvent(r, { ev: 'point', span: 'x', kind: 'step' }), /subject/);
});

test('spans: planTask lays out every task.yaml node, naming the loop it engages', () => {
  const r = root();
  const spec = { task: 'page', goal: 'A page\nmore', nodes: { persona: { type: 'p', brief: 'b' }, cta: { type: 'c', brief: 'b', loop: 'cta-first-screen', needs: ['persona'] } } };
  const rows = S.planTask(r, spec, 'run1');
  assert.equal(rows.length, 3);
  const s = S.runsFor(r).spans;
  assert.equal(s.get('page@run1').title, 'A page');
  assert.equal(s.get('page@run1:cta').subject, 'loop:cta-first-screen');
  assert.deepEqual(s.get('page@run1:cta').after, ['page@run1:persona']);
  assert.equal(s.get('page@run1').children.length, 2);
});

test('history: a session file becomes a run with agent bars and used marks', async () => {
  const { sessionRun } = await import('../src/inventory.mjs');
  const d = mkdtempSync(join(tmpdir(), 'lf-hist-'));
  const f = join(d, 'abc.jsonl');
  const rows = [
    { type: 'user', timestamp: '2026-12-21T10:00:00Z', message: { content: 'Build the palmcue page' } },
    { type: 'assistant', timestamp: '2026-12-21T10:01:00Z', message: { content: [{ type: 'tool_use', id: 'a1', name: 'Skill', input: { skill: 'joel-voice' } }] } },
    { type: 'assistant', timestamp: '2026-12-21T10:02:00Z', message: { content: [{ type: 'tool_use', id: 'a2', name: 'Agent', input: { subagent_type: 'plan-reviewer', description: 'Review the plan' } }] } },
    { type: 'user', timestamp: '2026-12-21T10:09:00Z', message: { content: [{ type: 'tool_result', tool_use_id: 'a2', content: 'ok' }] } },
  ];
  writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const r = await sessionRun(f, []);
  assert.equal(r.title, 'Build the palmcue page');
  assert.equal(r.start, '2026-12-21T10:00:00Z');
  assert.equal(r.end, '2026-12-21T10:09:00Z');
  const agent = r.children.find((c) => c.kind === 'agent');
  assert.equal(agent.title, 'Review the plan');
  assert.equal(agent.end, '2026-12-21T10:09:00Z');
  assert.ok(r.children.some((c) => c.subject === 'skill:joel-voice' && c.state === 'point'));
});

test('workbench: /api/runs carries live task runs', async () => {
  const W = await import('../src/workbench.mjs');
  const r = root();
  S.spanEvent(r, { ev: 'plan', span: 't', kind: 'task', subject: 'task:x', title: 'X' });
  S.spanEvent(r, { ev: 'plan', span: 't:a', parent: 't', kind: 'step', subject: 'step:a' });
  const st = W.runsState(r, null);
  assert.equal(st.live[0].title, 'X');
  assert.equal(st.live[0].children[0].id, 't:a');
  assert.deepEqual(st.history, []);
});

test('run-log hook: sessions, skills and agents become spans, and anything else adds nothing', async () => {
  const H = await import('../hooks/run-log.mjs');
  const base = { session_id: 'abcdef12-3456', cwd: '/x/palmcue', tool_use_id: 'tu1' };
  const first = H.rowsFor({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Skill', tool_input: { skill: 'joel-voice' } }, { seen: false, now: '2026-12-21T10:00:00Z' });
  assert.deepEqual(first.map((r) => [r.ev, r.span, r.subject]), [['begin', 'session:abcdef12-3456', 'session'], ['point', 'session:abcdef12-3456:tu1', 'skill:joel-voice']]);
  assert.equal(first[0].title, 'palmcue');
  const pre = H.rowsFor({ ...base, tool_use_id: 'tu2', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'plan-reviewer', description: 'Review' } }, { seen: true, now: '2026-12-21T10:01:00Z' });
  const post = H.rowsFor({ ...base, tool_use_id: 'tu2', hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'plan-reviewer' } }, { seen: true, now: '2026-12-21T10:05:00Z' });
  assert.deepEqual([pre.length, post.length], [1, 1]);
  assert.deepEqual(H.rowsFor({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'x' } }, { seen: true }), []);
  assert.deepEqual(H.rowsFor({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {} }, { seen: false }), []);
  // The rows build into one run with a finished agent bar and a used skill.
  const runs = S.buildRuns([...first, ...pre, ...post]);
  const r = runs.spans.get('session:abcdef12-3456');
  assert.equal(r.children.length, 2);
  const agent = runs.spans.get('session:abcdef12-3456:tu2');
  assert.deepEqual([agent.kind, agent.state, agent.start, agent.end], ['agent', 'done', '2026-12-21T10:01:00Z', '2026-12-21T10:05:00Z']);
  assert.equal(H.eventsFile({ LOOPFORGE_EVENTS: '/tmp/e.jsonl' }), '/tmp/e.jsonl');
  assert.equal(H.eventsFile({}, '/nonexistent-home'), null);
});

test('run-log hook: a real call exits 0 and appends the rows', async () => {
  const { spawnSync } = await import('node:child_process');
  const d = mkdtempSync(join(tmpdir(), 'lf-hook-'));
  const file = join(d, 'events.jsonl');
  // The test runner's own variable would make the child node act as a test file.
  const { NODE_TEST_CONTEXT, ...clean } = process.env;
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../hooks/run-log.mjs', import.meta.url))], { input: JSON.stringify({ session_id: 'zz-1', cwd: '/x', tool_use_id: 't', hook_event_name: 'PostToolUse', tool_name: 'Skill', tool_input: { skill: 'k' } }), env: { ...clean, LOOPFORGE_EVENTS: file, HOME: d } });
  assert.equal(r.status, 0, String(r.stderr));
  assert.equal(r.stdout.length, 0);
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 2);
  const bad = spawnSync(process.execPath, [fileURLToPath(new URL('../hooks/run-log.mjs', import.meta.url))], { input: 'not json', env: { ...clean, LOOPFORGE_EVENTS: file, HOME: d } });
  assert.equal(bad.status, 0);
});

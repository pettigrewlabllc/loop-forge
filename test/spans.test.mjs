import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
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

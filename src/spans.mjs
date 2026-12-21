// The run log: what ran, inside what, after what, using which loop or skill, and
// what it found. One row per moment, in the same events.jsonl as everything else:
//   plan   a step that will run (so the chart shows what is coming)
//   begin  a step started
//   end    a step finished, with its verdict
//   point  something that happened inside a step (a skill was loaded, an agent ran)
// A span is one step: parent gives the roll-up, after gives predecessors, begin and
// end give the bar. A begin with no end is a visible stall.
import { SpecError } from './spec.mjs';
import { recordEvent, readEvents } from './loops.mjs';

export const SPAN_EVS = ['plan', 'begin', 'end', 'point'];
export const SPAN_KINDS = ['task', 'step', 'loop', 'skill', 'agent', 'tool', 'research', 'decision'];
// A step's verdict is about the step as work toward its task: done when it did
// its job, fail when its job failed. What a check found about pages goes in detail.
export const VERDICTS = ['done', 'pass', 'fail', 'error', 'skipped'];

const ID = /^[A-Za-z0-9][A-Za-z0-9@:._/-]*$/;

export function spanEvent(root, e) {
  if (!SPAN_EVS.includes(e.ev)) throw new SpecError(`ev: one of ${SPAN_EVS.join(', ')}`);
  if (!e.span || !ID.test(e.span)) throw new SpecError('span: an id (letters, digits and @:._/-)');
  // A plan or point row says what the span is. A begin may lean on its plan row,
  // and an end always does.
  if (e.ev === 'begin' && e.kind === undefined && e.subject === undefined) { /* named by its plan */ }
  else if (e.ev !== 'end') {
    if (!SPAN_KINDS.includes(e.kind)) throw new SpecError(`kind: one of ${SPAN_KINDS.join(', ')}`);
    if (!e.subject) throw new SpecError('subject: what this step engages, like loop:<name>, skill:<name> or step:<name>');
  }
  if (e.parent !== undefined && e.parent !== null && !ID.test(e.parent)) throw new SpecError('parent: a span id');
  if (e.after !== undefined && !(Array.isArray(e.after) && e.after.every((a) => ID.test(a)))) throw new SpecError('after: a list of span ids');
  if (e.verdict !== undefined && e.verdict !== null && !VERDICTS.includes(e.verdict)) throw new SpecError(`verdict: one of ${VERDICTS.join(', ')}`);
  const row = { ...e };
  for (const k of Object.keys(row)) if (row[k] === undefined) delete row[k];
  // An end row carries no kind of its own, so it never overwrites what the span is.
  if (e.ev !== 'end') row.span_kind = e.kind;
  return recordEvent(root, { ...row, kind: e.kind ?? 'span', internal: true });
}

// Folds rows into spans. Later rows fill in what earlier ones left out, so a plan
// row can name the parent and predecessors and the begin and end rows need not.
export function buildRuns(events) {
  const spans = new Map();
  const get = (id) => {
    if (!spans.has(id)) spans.set(id, { id, children: [], points: [], after: [] });
    return spans.get(id);
  };
  for (const e of events) {
    if (!e.ev || !e.span) continue;
    const s = get(e.span);
    for (const k of ['task', 'parent', 'subject', 'version', 'executor', 'session', 'title', 'artifact']) if (e[k] !== undefined && e[k] !== null) s[k] = e[k];
    if (e.span_kind) s.kind = e.span_kind;
    if (Array.isArray(e.after) && e.after.length) s.after = e.after;
    if (e.ev === 'plan') s.planned = s.planned ?? e.ts;
    if (e.ev === 'begin') s.start = s.start ?? e.ts;
    if (e.ev === 'end') { s.end = e.ts; s.verdict = e.verdict ?? s.verdict; if (e.detail) s.detail = e.detail; }
    if (e.ev === 'point') { s.start = s.start ?? e.ts; s.end = e.ts; s.point = true; if (e.detail) s.detail = e.detail; }
  }
  for (const s of spans.values()) {
    s.state = s.point ? 'point' : s.end ? (s.verdict ?? 'done') : s.start ? 'running' : 'planned';
    if (s.parent && spans.has(s.parent)) spans.get(s.parent).children.push(s);
  }
  // A step is blocked while any step it comes after hasn't passed.
  for (const s of spans.values()) {
    s.waits_on = s.after.filter((a) => { const p = spans.get(a); return !p || !(p.state === 'pass' || p.state === 'done'); });
    s.children.sort((a, b) => String(a.start ?? a.planned ?? '').localeCompare(String(b.start ?? b.planned ?? '')));
  }
  // Roll-up: a parent with children finished when they all are; failed if any failed.
  const roll = (s) => {
    for (const c of s.children) roll(c);
    const kids = s.children.filter((c) => c.state !== 'point');
    if (!kids.length) return;
    const starts = s.children.map((c) => c.start).filter(Boolean).sort();
    const ends = s.children.map((c) => c.end).filter(Boolean).sort();
    s.start = s.start ?? starts[0];
    if (!s.end && kids.every((c) => c.end)) s.end = ends.at(-1);
    s.rolled = kids.some((c) => c.state === 'fail' || c.state === 'error') ? 'fail' : kids.every((c) => ['pass', 'done', 'skipped'].includes(c.state)) ? (kids.some((c) => c.state === 'pass') ? 'pass' : 'done') : kids.some((c) => c.state === 'running') ? 'running' : 'planned';
  };
  const roots = [...spans.values()].filter((s) => !s.parent || !spans.has(s.parent));
  for (const r of roots) roll(r);
  roots.sort((a, b) => String(b.start ?? b.planned ?? '').localeCompare(String(a.start ?? a.planned ?? '')));
  return { roots, spans };
}

export function runsFor(root) {
  return buildRuns(readEvents(root).events);
}

// Writes plan rows for every step of a task.yaml run, so the chart shows the whole
// task before anything starts. Span ids are <task>@<run>:<node>, so the worker
// running a node can begin and end it by name.
export function planTask(root, spec, runId, { session } = {}) {
  const top = `${spec.task}@${runId}`;
  const rows = [spanEvent(root, { ev: 'plan', span: top, kind: 'task', subject: `task:${spec.task}`, task: top, title: spec.goal ? String(spec.goal).trim().split('\n')[0].slice(0, 120) : spec.task, ...(session ? { session } : {}) })];
  for (const [id, node] of Object.entries(spec.nodes)) {
    rows.push(spanEvent(root, {
      ev: 'plan', span: `${top}:${id}`, parent: top, task: top, kind: node.loop ? 'loop' : 'step',
      subject: node.loop ? `loop:${node.loop}` : `step:${id}`, title: id,
      after: (node.needs ?? []).map((d) => `${top}:${d}`),
      ...(session ? { session } : {}),
    }));
  }
  return rows;
}

// Gantt as text: one line per span, indented by parent, with its window and state.
export function runsText(runs, { limit = 10 } = {}) {
  const L = [];
  const t = (x) => (x ? x.slice(5, 16).replace('T', ' ') : '…');
  const line = (s, d) => {
    if (s.state === 'point') return;
    const st = s.rolled ?? s.state;
    L.push(`${'  '.repeat(d)}- ${s.title ?? s.subject ?? s.id} [${s.subject ?? ''}] ${t(s.start ?? s.planned)} → ${s.end ? t(s.end) : st === 'running' ? 'running' : '…'}: ${st}${s.waits_on.length ? `, waits on ${s.waits_on.map((w) => w.split(':').pop()).join(', ')}` : ''}`);
    for (const c of s.children) line(c, d + 1);
    const used = s.children.filter((c) => c.state === 'point').map((c) => c.subject);
    if (used.length) L.push(`${'  '.repeat(d + 1)}used: ${[...new Set(used)].join(', ')}`);
  };
  for (const r of runs.roots.slice(0, limit)) line(r, 0);
  return L.join('\n');
}

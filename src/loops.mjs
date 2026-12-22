// A loop is a folder: a contract, an exam with a held-out half, the current champion,
// challengers, runs, and three files the owner steers with (steer.md, decisions.md,
// pair picks). Everything here is deterministic. Model work happens in the
// controller's subagents; this module only scores, records and reports.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, statSync, appendFileSync, cpSync, renameSync } from 'node:fs';
import { join, resolve, basename, extname, dirname } from 'node:path';
import { createHash, randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as YAML from '../vendor/yaml.mjs';
import { LOOKS, stamp } from './pages.mjs';
import { SpecError } from './spec.mjs';

export const KINDS = ['script', 'checked', 'judgment', 'outcome'];
// A loop enters as a candidate, is admitted once it beats having no skill on an
// exam it didn't write, and leaves as retired (or merged into another).
export const STATUSES = ['candidate', 'active', 'retired'];
// What a parent does with its children's verdicts for one case.
export const ROLLUPS = ['all', 'any'];
export const SPLITS = ['train', 'holdout'];
// After this many challengers have been scored on one holdout version, a better
// score no longer means what it says: the exam has been looked at too often.
export const MAX_HOLDOUT_LOOKS = 3;

const readYaml = (p) => {
  try { return YAML.parse(readFileSync(p, 'utf8')) ?? {}; } catch (e) {
    if (e.name === 'YAMLParseError') throw new SpecError(`${p}: not valid YAML: ${e.message.split('\n')[0]}`);
    throw e;
  }
};
const readJsonl = (p) => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const dirs = (p) => (existsSync(p) ? readdirSync(p).filter((d) => !d.startsWith('.') && statSync(join(p, d)).isDirectory()).sort() : []);

// ---------- loading ----------

export function loadLoop(dir) {
  const root = resolve(dir);
  const cpath = join(root, 'contract.yaml');
  if (!existsSync(cpath)) throw new SpecError(`${root}: no contract.yaml (is this a loop folder?)`);
  const c = readYaml(cpath);
  const errors = [];
  if (!c.loop || !/^[a-z0-9][a-z0-9-]*$/.test(c.loop)) errors.push('loop: required kebab-case name');
  if (!KINDS.includes(c.kind)) errors.push(`kind: one of ${KINDS.join(', ')}`);
  if (!c.purpose) errors.push('purpose: required (one line: what this loop promises)');
  if (c.rubric !== undefined && !(typeof c.rubric === 'string' && c.rubric.trim())) errors.push('rubric: path to the grading rubric, relative to the loop folder');
  if (c.examines !== undefined && !(typeof c.examines === 'string' && c.examines.trim())) errors.push('examines: the catalog name of an existing skill, agent or tool this loop puts through an exam, like skill:joel-voice or joel-voice');
  if (c.question !== undefined && !(typeof c.question === 'string' && c.question.trim())) errors.push('question: the yes-or-no question the owner answers when labelling a case, where yes means pass');
  if (c.looks_at !== undefined && !LOOKS.includes(c.looks_at)) errors.push(`looks_at: what the question is about, one of ${LOOKS.join(', ')}`);
  if (c.local_vote !== undefined && !(c.local_vote && ['describe', 'ask'].every((k) => typeof c.local_vote[k] === 'string' && c.local_vote[k].trim()))) errors.push('local_vote: { describe: what to write down first, ask: one yes-or-no question where yes means pass }');
  if (c.calls_per_case !== undefined && !(Number.isInteger(c.calls_per_case) && c.calls_per_case >= 0)) errors.push('calls_per_case: a whole number');
  if (c.verify !== undefined && typeof c.verify !== 'string') errors.push('verify: a shell command string');
  for (const k of ['consumes', 'produces']) if (c[k] !== undefined && !(Array.isArray(c[k]) && c[k].every((x) => typeof x === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(x)))) errors.push(`${k}: a list of named things, like [page-url, cta-box]`);
  if (c.pick_plan !== undefined && !(Number.isInteger(c.pick_plan) && c.pick_plan >= 5)) errors.push('pick_plan: how many blind picks decide a judgment challenger, a whole number of 5 or more, fixed before the first pick');
  if (c.auto_promote !== undefined && typeof c.auto_promote !== 'boolean') errors.push('auto_promote: true or false');
  if (c.status !== undefined && !STATUSES.includes(c.status)) errors.push(`status: one of ${STATUSES.join(', ')}`);
  if (c.exam_author !== undefined && !['owner', 'tool', 'system'].includes(c.exam_author)) errors.push('exam_author: owner, tool or system');
  if (c.uses !== undefined && !(Array.isArray(c.uses) && c.uses.every((x) => typeof x === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(x)))) errors.push('uses: a list of loop names this outcome rolls up');
  if (c.uses !== undefined && c.kind !== 'outcome') errors.push('uses: only an outcome node lists the loops it uses');
  if (c.parent !== undefined && c.parent !== null && !(typeof c.parent === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(c.parent))) errors.push('parent: the name of another loop in this root, or none');
  if (c.applies_to !== undefined && !(Array.isArray(c.applies_to) && c.applies_to.every((a) => typeof a === 'string'))) errors.push('applies_to: a list of archetypes, empty for all');
  if (c.kind === 'outcome') {
    const r = c.rollup ?? 'all';
    if (!(ROLLUPS.includes(r) || (r && Number.isInteger(r.at_least) && r.at_least > 0))) errors.push(`rollup: one of ${ROLLUPS.join(', ')}, or { at_least: <n> }`);
  }
  if (c.needs !== undefined && !(Array.isArray(c.needs) && c.needs.every((x) => typeof x === 'string'))) errors.push('needs: a list of loop names that must pass first (predecessors)');
  if (c.holdout_cases !== undefined && !Array.isArray(c.holdout_cases)) errors.push('holdout_cases: a list of case ids');
  if (errors.length) throw new SpecError(`${cpath}:\n  ${errors.join('\n  ')}`);
  const parent = c.parent && c.parent !== 'none' ? c.parent : null;
  return { ...c, root, name: c.loop, status: c.status ?? 'active', calls_per_case: c.calls_per_case ?? 0, parent, uses: c.uses ?? [], needs: c.needs ?? [], consumes: c.consumes ?? [], produces: c.produces ?? [], applies_to: c.applies_to ?? [], rollup: c.rollup ?? 'all' };
}

export function listLoops(root) {
  const r = resolve(root);
  if (existsSync(join(r, 'contract.yaml'))) return [loadLoop(r)];
  return dirs(r).filter((d) => existsSync(join(r, d, 'contract.yaml'))).map((d) => loadLoop(join(r, d)));
}

// ---------- exam ----------
// exam/cases/<case>/ holds the input. Labels live in two files so the split is
// physical: exam/train.yaml may be read by anyone improving the loop,
// exam/holdout.yaml is read only by `score`.

export function examCases(loop) {
  return dirs(join(loop.root, 'exam', 'cases'));
}

export function loadLabels(loop, split) {
  if (!SPLITS.includes(split)) throw new SpecError(`split: one of ${SPLITS.join(', ')}`);
  const p = join(loop.root, 'exam', `${split}.yaml`);
  if (!existsSync(p)) return {};
  const raw = readYaml(p).cases ?? {};
  for (const [id, lab] of Object.entries(raw)) {
    if (!lab || lab.expect === undefined) throw new SpecError(`${p}: case ${id} needs an expect value`);
  }
  return raw;
}

// The exam version changes whenever any label or case changes, so scores taken
// against different exams are never compared.
export function examVersion(loop) {
  const h = createHash('sha256');
  for (const s of SPLITS) {
    const p = join(loop.root, 'exam', `${s}.yaml`);
    h.update(s + ':' + (existsSync(p) ? readFileSync(p, 'utf8') : '') + '\n');
  }
  for (const c of examCases(loop)) h.update('case:' + c + '\n');
  return h.digest('hex').slice(0, 12);
}

export function examProblems(loop) {
  const probs = [];
  const cases = new Set(examCases(loop));
  const train = loadLabels(loop, 'train');
  const hold = loadLabels(loop, 'holdout');
  for (const id of Object.keys(train)) if (id in hold) probs.push(`case ${id} is in both train and holdout`);
  for (const id of [...Object.keys(train), ...Object.keys(hold)]) if (!cases.has(id)) probs.push(`case ${id} is labelled but exam/cases/${id}/ is missing`);
  for (const id of cases) if (!(id in train) && !(id in hold)) probs.push(`case ${id} has no label in train.yaml or holdout.yaml`);
  return probs;
}

// Writes one label. The split comes from the contract's holdout_cases list when it
// has one (the owner chose it), else train, unless given.
export function labelCase(loop, id, expect, split) {
  if (!examCases(loop).includes(id)) throw new SpecError(`no exam case ${id} in ${loop.name}`);
  const sp = split ?? ((loop.holdout_cases ?? []).includes(id) ? 'holdout' : 'train');
  if (!SPLITS.includes(sp)) throw new SpecError(`split: one of ${SPLITS.join(', ')}`);
  const other = SPLITS.find((x) => x !== sp);
  const seen = stamp(loop, id);   // which version of the page this answer is about
  for (const s of [sp, other]) {
    const p = join(loop.root, 'exam', `${s}.yaml`);
    const doc = existsSync(p) ? readYaml(p) : {};
    doc.cases = doc.cases ?? {};
    if (s === sp) { const { seen: _old, ...was } = doc.cases[id] ?? {}; doc.cases[id] = { ...was, expect, ...(seen ? { seen } : {}) }; }
    else if (!(id in doc.cases)) continue;
    else delete doc.cases[id];
    writeFileSync(p, YAML.stringify(doc));
  }
  logEvent(loop, { event: 'label', case: id, expect, split: sp });
  return sp;
}

// Takes a label back, so the case asks again. The ledger keeps the old label and
// says why it was cleared (say, the question was unclear when it was given).
export function unlabelCase(loop, id, reason) {
  if (!examCases(loop).includes(id)) throw new SpecError(`no exam case ${id} in ${loop.name}`);
  let had = null;
  for (const s of SPLITS) {
    const p = join(loop.root, 'exam', `${s}.yaml`);
    if (!existsSync(p)) continue;
    const doc = readYaml(p);
    if (!doc.cases || !(id in doc.cases)) continue;
    had = doc.cases[id]?.expect ?? null;
    delete doc.cases[id];
    writeFileSync(p, YAML.stringify(doc));
  }
  if (had !== null) logEvent(loop, { event: 'unlabel', case: id, was: had, reason: reason ?? null });
  return had;
}

// ---------- versions and runs ----------
// A version is champion/ or challengers/<name>/: the files that make the loop do
// what it does (prompt, rubric, script). A run is one version answering a split.

export function versionDir(loop, version) {
  // baseline/ is "no skill": what the task gets without this loop. Admission and
  // retirement compare the champion against it.
  return version === 'champion' ? join(loop.root, 'champion') : version === 'baseline' ? join(loop.root, 'baseline') : join(loop.root, 'challengers', version);
}

// A version's identity is the hash of its files, so a score belongs to exactly the
// code that produced it. Editing champion/ in place makes its old scores stale.
export function versionHash(loop, version) {
  const vd = versionDir(loop, version);
  if (!existsSync(vd)) return null;
  const h = createHash('sha256');
  const walk = (d, rel) => {
    for (const n of readdirSync(d).sort()) {
      if (n.startsWith('.') || n === 'node_modules') continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p, rel + n + '/');
      else { h.update(rel + n + '\0'); h.update(readFileSync(p)); h.update('\0'); }
    }
  };
  walk(vd, '');
  return h.digest('hex').slice(0, 12);
}

// executor: which model or runner produced the answers (a script is "script").
// Scores are only compared within one executor, since the same version can do
// well on Claude and badly on a small local model.
export function newRun(loop, version, split, { executor = process.env.LOOPFORGE_EXECUTOR ?? (loop.kind === 'script' ? 'script' : 'unspecified') } = {}) {
  if (!SPLITS.includes(split)) throw new SpecError(`split: one of ${SPLITS.join(', ')}`);
  if (!existsSync(versionDir(loop, version))) throw new SpecError(`no version ${version} (expected ${versionDir(loop, version)})`);
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${version}-${split}`;
  const dir = join(loop.root, 'runs', id);
  mkdirSync(join(dir, 'out'), { recursive: true });
  const cases = Object.keys(loadLabels(loop, split)).sort();
  const run = { loop: loop.name, run: id, version, hash: versionHash(loop, version), split, exam: examVersion(loop), cases, executor, started: new Date().toISOString(), planned_calls: cases.length * loop.calls_per_case };
  writeFileSync(join(dir, 'run.json'), JSON.stringify(run, null, 2));
  return { dir, ...run };
}

export function loadRun(loop, runId) {
  const dir = join(loop.root, 'runs', runId);
  const p = join(dir, 'run.json');
  if (!existsSync(p)) throw new SpecError(`no run ${runId}`);
  return { dir, ...JSON.parse(readFileSync(p, 'utf8')) };
}

export function listRuns(loop) {
  return dirs(join(loop.root, 'runs')).filter((d) => existsSync(join(loop.root, 'runs', d, 'run.json'))).map((d) => loadRun(loop, d));
}

function outputFor(run, caseId) {
  const out = join(run.dir, 'out');
  if (!existsSync(out)) return null;
  const f = readdirSync(out).find((n) => n === caseId || n.slice(0, -extname(n).length) === caseId);
  return f ? join(out, f) : null;
}

// Leakage check: a challenger that names a holdout case was built while looking
// at the exam, so its holdout score measures memory, not skill.
export function holdoutLeaks(loop, version) {
  const ids = Object.keys(loadLabels(loop, 'holdout'));
  if (!ids.length) return [];
  const hits = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      const text = readFileSync(p, 'utf8');
      for (const id of ids) if (new RegExp(`\\b${id.replace(/[-]/g, '\\-')}\\b`).test(text)) hits.push(`${p.slice(loop.root.length + 1)} names holdout case ${id}`);
    }
  };
  const vd = versionDir(loop, version);
  if (existsSync(vd)) walk(vd);
  return hits;
}

// Default comparison when there is no verify command: the output's verdict (a JSON
// {"verdict": ...} or the first line) must equal the label's expect.
// What the loop said about the artifact: a JSON {"verdict": ...} or a first line
// of pass/fail. null when the output carries no verdict (written copy, say).
export function readVerdict(file) {
  let text;
  try { text = readFileSync(file, 'utf8').trim(); } catch { return null; }
  let got;
  try { const j = JSON.parse(text); got = j && typeof j === 'object' ? j.verdict : j; } catch { got = text.split('\n')[0].trim(); }
  const v = String(got ?? '').toLowerCase();
  return v === 'pass' || v === 'fail' ? v : null;
}

function defaultCompare(file, expect) {
  const text = readFileSync(file, 'utf8').trim();
  let got;
  try { const j = JSON.parse(text); got = j && typeof j === 'object' ? j.verdict : j; } catch { got = text.split('\n')[0].trim(); }
  return String(got).toLowerCase() === String(expect).toLowerCase();
}

function holdoutLooks(loop, exam) {
  return new Set(ledger(loop).filter((e) => e.event === 'score' && e.split === 'holdout' && e.exam === exam && e.version !== 'champion').map((e) => e.version)).size;
}

export function scoreRun(loop, runId, { forceLook = false } = {}) {
  const run = loadRun(loop, runId);
  const exam = examVersion(loop);
  if (run.exam !== exam) throw new SpecError(`run ${runId} answered exam ${run.exam}, the exam is now ${exam}: start a new run`);
  const hash = versionHash(loop, run.version);
  if (run.hash && run.hash !== hash) throw new SpecError(`${run.version} changed since run ${runId} started (${run.hash} → ${hash}): start a new run`);
  const probs = examProblems(loop);
  if (probs.length) throw new SpecError(`exam problems:\n  ${probs.join('\n  ')}`);
  if (run.split === 'holdout') {
    const leaks = holdoutLeaks(loop, run.version);
    if (leaks.length) throw new SpecError(`holdout leak, score refused:\n  ${leaks.join('\n  ')}`);
    const looks = holdoutLooks(loop, exam);
    const already = ledger(loop).some((e) => e.event === 'score' && e.split === 'holdout' && e.exam === exam && e.version === run.version);
    if (run.version !== 'champion' && !already && looks >= MAX_HOLDOUT_LOOKS && !forceLook) {
      throw new SpecError(`${looks} challengers already scored on this holdout. Refresh exam/holdout.yaml, or pass --force-look and accept the result is weaker`);
    }
  }
  const labels = loadLabels(loop, run.split);
  const cases = [];
  for (const id of run.cases) {
    const lab = labels[id];
    const file = outputFor(run, id);
    if (!lab) { cases.push({ case: id, status: 'unlabelled' }); continue; }
    if (!file) { cases.push({ case: id, status: 'missing' }); continue; }
    let status;
    if (loop.verify) {
      const cmd = loop.verify
        .replaceAll('{output}', JSON.stringify(file))
        .replaceAll('{input}', JSON.stringify(join(loop.root, 'exam', 'cases', id)))
        .replaceAll('{expect}', JSON.stringify(String(lab.expect)));
      // Exit 0 is a pass and exit 1 a fail. Anything else (a missing tool, a crash,
      // a timeout) is an error: the case was not judged, so the run is incomplete.
      const r = spawnSync('sh', ['-c', cmd], { cwd: loop.root, stdio: ['ignore', 'ignore', 'pipe'], timeout: 120000 });
      status = r.status === 0 ? 'pass' : r.status === 1 ? 'fail' : 'error';
      if (status === 'error') { cases.push({ case: id, status, why: r.error ? String(r.error.code ?? r.error.message) : `exit ${r.status ?? r.signal}: ${String(r.stderr ?? '').trim().split('\n').pop()}` }); continue; }
    } else status = defaultCompare(file, lab.expect) ? 'pass' : 'fail';
    // status says whether the loop was right (matched the label); verdict says what
    // it found about the artifact. The tree rolls up verdicts, never status.
    cases.push({ case: id, status, verdict: readVerdict(file) });
  }
  const scored = cases.filter((c) => c.status === 'pass' || c.status === 'fail');
  const correct = cases.filter((c) => c.status === 'pass').length;
  const errors = cases.filter((c) => c.status === 'error').length;
  const result = { run: runId, version: run.version, hash, split: run.split, exam, correct, total: run.cases.length, errors, complete: scored.length === run.cases.length, cases };
  writeFileSync(join(run.dir, 'score.json'), JSON.stringify(result, null, 2));
  if (result.complete) logEvent(loop, { event: 'score', version: run.version, hash, split: run.split, exam, run: runId, correct, total: result.total, calls: run.planned_calls, executor: run.executor ?? 'unspecified' });
  else if (errors) logEvent(loop, { event: 'score-error', version: run.version, hash, split: run.split, run: runId, errors });
  return result;
}

// ---------- ledger ----------

export function ledger(loop) {
  return readJsonl(join(loop.root, 'ledger.jsonl'));
}

export function logEvent(loop, e) {
  const at = new Date().toISOString();
  appendFileSync(join(loop.root, 'ledger.jsonl'), JSON.stringify({ at, ...e }) + '\n');
  const kind = { score: 'scored', 'score-error': 'error', promote: 'promoted', decision: 'decided', steer: 'steered', label: 'labelled', admit: 'admitted', retire: 'retired' }[e.event] ?? e.event;
  const detail = e.event === 'score' ? `${e.version} ${e.split} ${e.correct}/${e.total}`
    : e.event === 'score-error' ? `${e.version} ${e.split}: ${e.errors} case(s) errored, run incomplete`
    : e.event === 'promote' ? `${e.version} replaced the champion (won ${e.wins}, lost ${e.losses})`
    : e.event === 'decision' ? `${e.id} answered: ${e.answer}`
    : e.event === 'label' ? `${e.case} → ${e.expect} (${e.split})`
    : e.event === 'steer' ? 'steer.md edited'
    : e.event === 'exam-approved' ? `exam ${e.exam} approved by ${e.by}`
    : e.event === 'admit' ? `admitted: ${e.why}`
    : e.event === 'retire' ? `retired${e.merged_into ? ` into ${e.merged_into}` : ''}: ${e.reason}` : '';
  recordEvent(dirname(loop.root), { ts: at, kind, subject: `loop:${loop.name}`, detail, internal: true });
}

// ---------- the system event log ----------
// One append-only file for everything that happens across loops and sessions:
// used, researched, created, changed, scored, promoted, decided, needs-joel,
// resolved. It lives in <root>/../system/events.jsonl when that folder exists
// (loops/ and system/ side by side), else in <root>/events.jsonl.

export const EVENT_KINDS = ['used', 'researched', 'created', 'changed', 'scored', 'error', 'promoted', 'decided', 'steered', 'labelled', 'needs-joel', 'resolved', 'exam-approved', 'admitted', 'retired'];

export function eventsPath(root) {
  const r = resolve(root);
  const sys = join(dirname(r), 'system');
  return existsSync(sys) ? join(sys, 'events.jsonl') : join(r, 'events.jsonl');
}

export function recordEvent(root, e) {
  if (!e.internal && !EVENT_KINDS.includes(e.kind)) throw new SpecError(`kind: one of ${EVENT_KINDS.join(', ')}`);
  if (!e.internal && !e.subject) throw new SpecError('subject: required, like loop:<name> or skill:<name>');
  const { internal, ...rest } = e;
  const row = { ts: new Date().toISOString(), session: process.env.LOOPFORGE_SESSION ?? 'cli', ...rest };
  const p = eventsPath(root);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(row) + '\n');
  return row;
}

// Rows that don't parse are skipped and counted, so one bad line from a session
// can't hide the rest.
export function readEvents(root) {
  const p = eventsPath(root);
  if (!existsSync(p)) return { events: [], bad: 0 };
  let bad = 0;
  const events = [];
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const o = JSON.parse(l); if (o && o.ts && o.kind) events.push(o); else bad++; } catch { bad++; }
  }
  return { events, bad };
}

// needs-joel rows stay open until a later resolved row names the same id (or,
// without an id, the same subject).
export function openNeeds(events) {
  const open = new Map();
  for (const e of events) {
    const key = e.id ?? e.subject;
    if (e.kind === 'needs-joel') open.set(key, e);
    else if (e.kind === 'resolved') open.delete(key);
  }
  return [...open.values()];
}

// Latest complete score per version and split on the current exam.
export function standings(loop) {
  const exam = examVersion(loop);
  const best = {};
  const hashes = {};
  for (const e of ledger(loop)) {
    if (e.event !== 'score' || e.exam !== exam) continue;
    hashes[e.version] ??= versionHash(loop, e.version);
    best[e.version] ??= {};
    best[e.version][e.split] = { ...e, stale: e.hash !== hashes[e.version] };
  }
  return { exam, versions: best, looks: holdoutLooks(loop, exam) };
}

// ---------- promotion ----------
// One-sided sign test over the cases where the two versions disagree.
export function signTestP(wins, losses) {
  const n = wins + losses;
  if (n === 0) return 1;
  let p = 0;
  for (let k = wins; k <= n; k++) p += choose(n, k);
  return p / 2 ** n;
}
function choose(n, k) { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; }

export function compareOnHoldout(loop, challenger, base = 'champion') {
  const exam = examVersion(loop);
  const find = (v, ex) => {
    const h = versionHash(loop, v);
    return [...ledger(loop)].reverse().find((x) => x.event === 'score' && x.split === 'holdout' && x.exam === exam && x.version === v && x.hash === h && (ex === undefined || (x.executor ?? 'unspecified') === ex));
  };
  const read = (e) => JSON.parse(readFileSync(join(loop.root, 'runs', e.run, 'score.json'), 'utf8'));
  const eb = find(challenger);
  const executor = eb ? eb.executor ?? 'unspecified' : undefined;
  const ea = eb ? find(base, executor) : find(base);
  if (!ea || !eb) {
    const other = eb && find(base);
    return { ready: false, why: other ? `${base} has no holdout score on executor ${executor} to compare with (it was scored on ${other.executor ?? 'unspecified'})` : `${!eb ? challenger : base} has no complete holdout score on exam ${exam} for its current files` };
  }
  const a = read(ea), b = read(eb);
  const pa = Object.fromEntries(a.cases.map((c) => [c.case, c.status === 'pass']));
  let wins = 0, losses = 0;
  for (const c of b.cases) { const bp = c.status === 'pass'; if (bp && !pa[c.case]) wins++; if (!bp && pa[c.case]) losses++; }
  const p = signTestP(wins, losses);
  // A script is judged case by case against labels, so it may replace the
  // champion when it fixes at least one case and breaks none. Everything else
  // needs the sign test, which with n disagreements needs about log2(20) ≈ 5
  // straight wins before it can pass.
  const rule = loop.kind === 'script' ? 'dominance' : 'sign-test';
  const better = rule === 'dominance' ? wins >= 1 && losses === 0 : wins > losses && p < 0.05;
  return { ready: true, exam, executor, rule, champion: a.correct, challenger: b.correct, total: b.total, wins, losses, p, better };
}

// Smallest number of further straight wins that would take a sign test below 0.05.
export function winsNeeded(wins, losses) {
  for (let k = 0; k < 200; k++) if (wins + k > losses && signTestP(wins + k, losses) < 0.05) return k;
  return null;
}

// For judgment loops the owner's blind picks are the verdict: every completed
// pick between the champion and the challenger, across batches, counts.
export function picksVerdict(loop, challenger) {
  const champHash = versionHash(loop, 'champion');
  const chalHash = versionHash(loop, challenger);
  // The number of picks is fixed before the first one (pick_plan, default 10), and
  // the verdict reads only those: testing after every batch until it happens to
  // pass would let weak versions through.
  const plan = loop.pick_plan ?? 10;
  let wins = 0, losses = 0, ties = 0, counted = 0;
  for (const b of listBatches(loop).sort((x, y) => String(x.batch).localeCompare(String(y.batch)))) {
    const owner = Object.fromEntries(b.picks.map((r) => [r.pair, r.pick]));
    for (const pr of b.pairs) {
      const o = owner[pr.pair];
      if (!o) continue;
      const sides = { left: pr.left, right: pr.right };
      const vs = [sides.left, sides.right].map((x) => x.version);
      if (!(vs.includes('champion') && vs.includes(challenger))) continue;
      // Pairs made from an older champion or challenger don't count for the current ones.
      const hashOf = (side) => side.hash ?? null;
      if ((hashOf(sides.left) && ![champHash, chalHash].includes(hashOf(sides.left))) || (hashOf(sides.right) && ![champHash, chalHash].includes(hashOf(sides.right)))) continue;
      if (counted >= plan) continue;
      counted++;
      if (o === 'tie') { ties++; continue; }
      if (sides[o].version === challenger) wins++; else losses++;
    }
  }
  const p = signTestP(wins, losses);
  const left = plan - counted;
  return { wins, losses, ties, p, plan, left, better: !left && wins > losses && p < 0.05, needed: left };
}

export function promote(loop, challenger, { yes = false } = {}) {
  let cmp;
  if (loop.kind === 'judgment') {
    // Taste is the owner's: his blind picks decide. Hard limits, when scored on
    // holdout, may not get worse.
    const pv = picksVerdict(loop, challenger);
    const hold = compareOnHoldout(loop, challenger);
    if (hold.ready && hold.losses > 0) throw new SpecError(`not promoted: ${challenger} breaks ${hold.losses} holdout case(s) the champion passes`);
    if (pv.left) throw new SpecError(`not decided yet: ${pv.left} of ${pv.plan} planned picks left (so far ${challenger} won ${pv.wins}, lost ${pv.losses}, ${pv.ties} the same)`);
    if (!pv.better) throw new SpecError(`not promoted: in ${pv.plan} blind picks ${challenger} won ${pv.wins}, lost ${pv.losses} (p = ${pv.p.toFixed(3)})`);
    cmp = { ...pv, exam: examVersion(loop), rule: 'owner-picks' };
  } else {
    cmp = compareOnHoldout(loop, challenger);
    if (!cmp.ready) throw new SpecError(cmp.why);
    if (!cmp.better) throw new SpecError(cmp.rule === 'dominance'
      ? `not promoted: ${challenger} fixed ${cmp.wins} and broke ${cmp.losses} holdout cases (a script needs at least one fix and no breaks)`
      : `not promoted: ${challenger} won ${cmp.wins} and lost ${cmp.losses} holdout cases (p = ${cmp.p.toFixed(3)}; ${winsNeeded(cmp.wins, cmp.losses) ?? 'too many'} more straight wins needed)`);
  }
  // A script is checked against the owner's labels case by case, so his judgment
  // is already in the result: it promotes itself unless the contract says
  // auto_promote: false.
  const auto = loop.kind === 'script' && loop.auto_promote !== false;
  if (!yes && !auto) return { promoted: false, cmp, why: 'passes; re-run with --yes after the owner agrees' };
  const hist = join(loop.root, 'history');
  mkdirSync(hist, { recursive: true });
  const n = dirs(hist).length + 1;
  renameSync(join(loop.root, 'champion'), join(hist, `v${n}`));
  cpSync(versionDir(loop, challenger), join(loop.root, 'champion'), { recursive: true });
  logEvent(loop, { event: 'promote', version: challenger, retired: `history/v${n}`, exam: cmp.exam, wins: cmp.wins, losses: cmp.losses, p: cmp.p, rule: cmp.rule, auto: auto && !yes });
  return { promoted: true, cmp };
}

// ---------- getting in and out ----------

function setContractField(loop, key, value) {
  const p = join(loop.root, 'contract.yaml');
  let t = readFileSync(p, 'utf8');
  const line = `${key}: ${value}`;
  const re = new RegExp(`^${key}:.*$`, 'm');
  t = re.test(t) ? t.replace(re, line) : t.replace(/\n?$/, '\n') + line + '\n';
  writeFileSync(p, t);
}

// The exam has to come from someone other than the agent that wrote the skill.
// An owner- or tool-written exam counts as is; a system-written one needs the
// owner's approval of this exact exam version.
export function examApproved(loop) {
  if (loop.exam_author === 'owner' || loop.exam_author === 'tool') return true;
  const exam = examVersion(loop);
  return ledger(loop).some((e) => e.event === 'exam-approved' && e.exam === exam);
}

export function approveExam(loop, { by = 'owner' } = {}) {
  const exam = examVersion(loop);
  logEvent(loop, { event: 'exam-approved', exam, by });
  return exam;
}

// Champion vs no skill on holdout. With a baseline/ folder, the champion must pass
// more holdout cases than the baseline and break none it passes. Without one, the
// baseline is "nothing", which passes no case, so the champion must pass them all.
export function vsBaseline(loop) {
  if (existsSync(versionDir(loop, 'baseline'))) {
    const c = compareOnHoldout(loop, 'champion', 'baseline');
    if (!c.ready) return { ready: false, why: c.why };
    return { ready: true, better: c.wins >= 1 && c.losses === 0, line: `champion ${c.challenger}/${c.total} vs no skill ${c.champion}/${c.total} on holdout (fixes ${c.wins}, breaks ${c.losses})` };
  }
  const exam = examVersion(loop);
  const h = versionHash(loop, 'champion');
  const e = [...ledger(loop)].reverse().find((x) => x.event === 'score' && x.split === 'holdout' && x.exam === exam && x.version === 'champion' && x.hash === h);
  if (!e) return { ready: false, why: `champion has no complete holdout score on exam ${exam} for its current files` };
  return { ready: true, better: e.total > 0 && e.correct === e.total, line: `champion ${e.correct}/${e.total} on holdout, no baseline folder` };
}

export function admissionVerdict(loop) {
  const blockers = [];
  if (loop.status !== 'candidate') blockers.push(`status is ${loop.status}, not candidate`);
  if (!examApproved(loop)) blockers.push('the exam was written by the system and is not approved yet (loopforge loop-approve-exam)');
  const holdout = readYaml(join(loop.root, 'exam', 'holdout.yaml'))?.cases ?? {};
  if (Object.keys(holdout).length < 5) blockers.push(`holdout has ${Object.keys(holdout).length} labelled cases, at least 5 needed`);
  const b = vsBaseline(loop);
  if (!b.ready) blockers.push(b.why);
  else if (!b.better) blockers.push(`does not beat no skill: ${b.line}`);
  return { ok: !blockers.length, blockers, line: b.line ?? null };
}

export function admit(loop) {
  const v = admissionVerdict(loop);
  if (!v.ok) throw new SpecError(`not admitted: ${v.blockers.join('; ')}`);
  setContractField(loop, 'status', 'active');
  logEvent(loop, { event: 'admit', why: v.line });
  return v;
}

export function retire(loop, { reason, mergedInto = null } = {}) {
  if (!reason) throw new SpecError('retire: say why (--reason)');
  setContractField(loop, 'status', 'retired');
  if (mergedInto) setContractField(loop, 'merged_into', mergedInto);
  logEvent(loop, { event: 'retire', reason, merged_into: mergedInto });
}

// Words that carry meaning in a name or purpose line.
const STOP = new Set('a an and the of to for on in is it its this that with from by or as at be are whether says say each one page pages loop skill'.split(' '));
const words = (t) => new Set(String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2 && !STOP.has(w)));

// Before making something new, what already does nearly the same job: loops in
// this root and, given a catalog.json, every skill, agent and tool.
export function similar(root, text, { catalog = null, min = 0.3 } = {}) {
  const want = words(text);
  const pool = listLoops(root).filter((l) => l.status !== 'retired').map((l) => ({ name: `loop:${l.name}`, text: `${l.name} ${l.purpose ?? ''}` }));
  if (catalog && existsSync(catalog)) for (const i of JSON.parse(readFileSync(catalog, 'utf8')).items ?? []) if (!pool.some((p) => p.name === `${i.kind}:${i.name}`)) pool.push({ name: `${i.kind}:${i.name}`, text: `${i.name} ${i.description ?? ''}` });
  return pool.map((p) => {
    const have = words(p.text);
    const both = [...want].filter((w) => have.has(w)).length;
    const score = both / Math.max(1, Math.min(want.size, have.size));
    return { name: p.name, score: Math.round(score * 100) / 100 };
  }).filter((x) => x.score >= min).sort((a, b) => b.score - a.score).slice(0, 5);
}

// ---------- decisions ----------
// decisions.md: one "## <id>: <question>" block per decision, with "- options:",
// "- default:" and "- answer:" lines. The loop runs on the default until answered.

export function parseDecisions(text) {
  const out = [];
  const blocks = text.split(/^## /m).slice(1);
  for (const b of blocks) {
    const [head, ...lines] = b.split('\n');
    const m = head.match(/^([A-Za-z0-9-]+):\s*(.+)$/);
    if (!m) continue;
    const field = (k) => { const l = lines.find((x) => x.trim().toLowerCase().startsWith(`- ${k}:`)); return l ? l.slice(l.indexOf(':') + 1).trim() : ''; };
    const notes = lines.filter((l) => l.trim() && !/^- (options|default|answer|answered):/i.test(l.trim())).join('\n').trim();
    out.push({ id: m[1], question: m[2].trim(), options: field('options').split('|').map((s) => s.trim()).filter(Boolean), default: field('default'), answer: field('answer'), answered: field('answered'), notes });
  }
  return out;
}

export function loadDecisions(loop) {
  const p = join(loop.root, 'decisions.md');
  return existsSync(p) ? parseDecisions(readFileSync(p, 'utf8')) : [];
}

export function answerDecision(loop, id, answer) {
  const p = join(loop.root, 'decisions.md');
  if (!existsSync(p)) throw new SpecError(`${loop.name} has no decisions.md`);
  const text = readFileSync(p, 'utf8');
  const parts = text.split(/^(?=## )/m);
  let found = false;
  const clean = String(answer).replace(/\s*\n\s*/g, ' ').trim();
  const next = parts.map((part) => {
    if (!part.startsWith(`## ${id}:`)) return part;
    found = true;
    const stamp = new Date().toISOString().slice(0, 10);
    let lines = part.replace(/\n+$/, '').split('\n').filter((l) => !/^- (answer|answered):/i.test(l.trim()));
    return lines.join('\n') + `\n- answer: ${clean}\n- answered: ${stamp}\n\n`;
  });
  if (!found) throw new SpecError(`no decision ${id} in ${loop.name}`);
  writeFileSync(p, next.join(''));
  logEvent(loop, { event: 'decision', id, answer: clean });
}

// ---------- steer ----------

export function readSteer(loop) {
  const p = join(loop.root, 'steer.md');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

export function writeSteer(loop, text) {
  const p = join(loop.root, 'steer.md');
  const old = readSteer(loop);
  if (old === text) return false;
  const hist = join(loop.root, 'steer-history');
  mkdirSync(hist, { recursive: true });
  if (old) writeFileSync(join(hist, `${new Date().toISOString().replace(/[:.]/g, '-')}.md`), old);
  writeFileSync(p, text);
  logEvent(loop, { event: 'steer', chars: text.length });
  return true;
}

// ---------- blind pairs ----------
// pairs/<batch>/pairs.json maps each pair to two runs with the sides shuffled.
// The page only ever sees "left" and "right". tally unblinds.

export function makePairs(loop, runA, runB, { n = 10, batch } = {}) {
  const a = loadRun(loop, runA);
  const b = loadRun(loop, runB);
  const shared = a.cases.filter((c) => b.cases.includes(c) && outputFor(a, c) && outputFor(b, c));
  if (!shared.length) throw new SpecError(`runs ${runA} and ${runB} have no case with output in both`);
  for (let i = shared.length - 1; i > 0; i--) { const j = randomInt(i + 1); [shared[i], shared[j]] = [shared[j], shared[i]]; }
  const pick = shared.slice(0, n);
  const id = batch ?? new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(loop.root, 'pairs', id);
  mkdirSync(dir, { recursive: true });
  const pairs = pick.map((c, i) => {
    const flip = randomInt(2) === 1;
    const [L, R] = flip ? [b, a] : [a, b];
    return { pair: `p${i + 1}`, case: c, left: { run: L.run, version: L.version, hash: L.hash ?? null, file: outputFor(L, c) }, right: { run: R.run, version: R.version, hash: R.hash ?? null, file: outputFor(R, c) } };
  });
  writeFileSync(join(dir, 'pairs.json'), JSON.stringify({ loop: loop.name, batch: id, runs: [runA, runB], pairs }, null, 2));
  return { dir, batch: id, count: pairs.length };
}

export function listBatches(loop) {
  return dirs(join(loop.root, 'pairs')).filter((d) => existsSync(join(loop.root, 'pairs', d, 'pairs.json'))).map((d) => {
    const dir = join(loop.root, 'pairs', d);
    const data = JSON.parse(readFileSync(join(dir, 'pairs.json'), 'utf8'));
    const picks = readJsonl(join(dir, 'picks.jsonl'));
    const done = new Set(picks.map((p) => p.pair));
    return { ...data, dir, picks, pending: data.pairs.filter((p) => !done.has(p.pair)) };
  });
}

export function recordPick(loop, batch, pair, pick) {
  if (!['left', 'right', 'tie'].includes(pick)) throw new SpecError('pick: left, right or tie');
  const b = listBatches(loop).find((x) => x.batch === batch);
  if (!b || !b.pairs.some((p) => p.pair === pair)) throw new SpecError(`no pair ${pair} in ${batch}`);
  appendFileSync(join(b.dir, 'picks.jsonl'), JSON.stringify({ pair, pick, at: new Date().toISOString() }) + '\n');
}

// Owner picks are the ground truth. A judge (a model doing the same blind pairs,
// written to judge.jsonl by the controller) is checked against them.
export function tally(loop, batch) {
  const b = listBatches(loop).find((x) => x.batch === batch);
  if (!b) throw new SpecError(`no batch ${batch}`);
  const last = (rows) => Object.fromEntries(rows.map((r) => [r.pair, r.pick]));
  const owner = last(b.picks);
  const judge = last(readJsonl(join(b.dir, 'judge.jsonl')));
  const wins = {}; let ties = 0; let agree = 0; let compared = 0;
  const preferred = [];
  for (const p of b.pairs) {
    const o = owner[p.pair];
    if (!o) continue;
    if (o === 'tie') ties++;
    else { const w = p[o]; wins[w.version] = (wins[w.version] ?? 0) + 1; preferred.push({ case: p.case, version: w.version, run: w.run, file: w.file }); }
    if (judge[p.pair]) { compared++; if (judge[p.pair] === o) agree++; }
  }
  const res = { batch, picked: Object.keys(owner).length, of: b.pairs.length, wins, ties, judge_agreement: compared ? agree / compared : null, judge_compared: compared, preferred };
  writeFileSync(join(b.dir, 'tally.json'), JSON.stringify(res, null, 2));
  return res;
}

// ---------- the tree ----------
// Loops form a tree through an outcome's `uses:` (or a child's older `parent:`),
// so one check can sit under several outcomes, and a dependency graph through `needs:`
// (predecessors that must be done first, as in a Gantt chart). An outcome node
// has no champion of its own: per case, it rolls up its children's champion
// verdicts by its rule. A case's archetype comes from exam/cases/<id>/case.yaml
// or page.yaml (`archetype:`), and a child only counts for cases it applies_to.

function caseArchetype(loop, id) {
  for (const f of ['case.yaml', 'page.yaml']) {
    const p = join(loop.root, 'exam', 'cases', id, f);
    if (existsSync(p)) { try { return readYaml(p).archetype ?? null; } catch { return null; } }
  }
  return null;
}

// Per case, what the champion found about the artifact, from its latest score on its
// current files (either split), plus how often it agreed with the owner's labels.
// When the output has no pass/fail verdict (written copy), the verdict is whether it
// met the label, which for a "must obey these limits" label is the same thing.
export function championVerdicts(loop) {
  const exam = examVersion(loop);
  const h = versionHash(loop, 'champion');
  const out = {};
  const right = {};
  let stale = false, scored = false;
  for (const e of ledger(loop)) {
    if (e.event !== 'score' || e.version !== 'champion' || e.exam !== exam) continue;
    if (e.hash !== h) { stale = true; continue; }
    const p = join(loop.root, 'runs', e.run, 'score.json');
    if (!existsSync(p)) continue;
    scored = true; stale = false;
    for (const c of JSON.parse(readFileSync(p, 'utf8')).cases) {
      if (c.status !== 'pass' && c.status !== 'fail') continue;
      // Only a check that states its own verdict can be right or wrong about a page.
      // A loop that makes the thing (copy, constants) is simply meeting its
      // requirements or not.
      if (c.verdict) right[c.case] = c.status === 'pass';
      out[c.case] = c.verdict ?? c.status;
    }
  }
  const r = Object.values(right);
  return { verdicts: out, correct: r.filter(Boolean).length, judged: r.length, scored, stale: stale && !scored };
}

function rollupCase(rule, statuses) {
  if (!statuses.length) return 'n/a';
  if (statuses.some((s) => s === 'missing')) {
    const passes = statuses.filter((s) => s === 'pass').length;
    if (rule === 'any' && passes) return 'pass';
    if (rule?.at_least && passes >= rule.at_least) return 'pass';
    return 'incomplete';
  }
  const passes = statuses.filter((s) => s === 'pass').length;
  if (rule === 'all') return passes === statuses.length ? 'pass' : 'fail';
  if (rule === 'any') return passes ? 'pass' : 'fail';
  return passes >= rule.at_least ? 'pass' : 'fail';
}

export function tree(root) {
  // Retired loops leave the tree; their history stays in their folder and ledger.
  const loops = listLoops(root).filter((l) => l.status !== 'retired');
  const by = Object.fromEntries(loops.map((l) => [l.name, l]));
  const problems = [];
  for (const l of loops) {
    if (l.parent && !by[l.parent]) problems.push(`${l.name}: parent ${l.parent} is not a loop here`);
    if (l.parent && by[l.parent] && by[l.parent].kind !== 'outcome') problems.push(`${l.name}: parent ${l.parent} is not an outcome node`);
    for (const x of l.needs) if (!by[x]) problems.push(`${l.name}: needs ${x}, which is not a loop here`);
    for (const x of l.uses) if (!by[x]) problems.push(`${l.name}: uses ${x}, which is not a loop here`);
  }
  // Every outcome that rolls a loop up, whichever side declared the edge.
  const parentsOf = (name) => [...new Set([...(by[name].parent && by[by[name].parent] ? [by[name].parent] : []), ...loops.filter((o) => o.uses.includes(name)).map((o) => o.name)])];
  // Cycles through parent or needs edges.
  const seen = {};
  const visit = (name, path) => {
    if (seen[name] === 'done') return;
    if (seen[name] === 'open') { problems.push(`cycle: ${[...path, name].join(' → ')}`); return; }
    seen[name] = 'open';
    const l = by[name];
    for (const x of [...parentsOf(name), ...l.needs.filter((x) => by[x])]) visit(x, [...path, name]);
    seen[name] = 'done';
  };
  for (const l of loops) visit(l.name, []);
  const children = (name) => loops.filter((l) => l.parent === name || by[name].uses.includes(l.name));
  const memo = {};
  const node = (l) => {
    if (memo[l.name]) return memo[l.name];
    if (memo[l.name] === null) return { name: l.name, kind: l.kind, purpose: l.purpose, applies_to: [], needs: [], children: [], cases: {}, archetypes: {}, state: 'cycle', pass: 0, total: 0 };
    memo[l.name] = null;
    let n;
    if (l.kind === 'outcome') {
      const kids = children(l.name).map(node);
      const caseIds = new Set(examCases(l));
      if (!caseIds.size) for (const k of kids) for (const c of Object.keys(k.cases)) caseIds.add(c);
      const cases = {};
      for (const id of [...caseIds].sort()) {
        const arch = caseArchetype(l, id) ?? kids.map((k) => k.archetypes[id]).find(Boolean) ?? null;
        const applicable = kids.filter((k) => !k.applies_to.length || !arch || k.applies_to.includes(arch));
        cases[id] = rollupCase(l.rollup, applicable.map((k) => k.cases[id] ?? 'missing'));
      }
      // The owner's own verdict on the whole page, from the outcome's train labels.
      // Where the roll-up and he disagree, a child check is missing or wrong.
      // Holdout labels stay with score, as everywhere.
      let owner = {};
      try { owner = loadLabels(l, 'train'); } catch { owner = {}; }
      const disagree = [];
      let agree = 0;
      for (const [id, lab] of Object.entries(owner)) {
        const want = String(lab?.expect ?? '').split(':')[0];
        const got = cases[id];
        if (!['pass', 'fail'].includes(want) || !['pass', 'fail'].includes(got)) continue;
        if (want === got) agree++; else disagree.push({ case: id, rollup: got, owner: want });
      }
      const judged = agree + disagree.length;
      n = { name: l.name, kind: l.kind, status: l.status, purpose: l.purpose, rollup: l.rollup, applies_to: l.applies_to, needs: l.needs, children: kids, cases, archetypes: {}, trust: judged ? { correct: agree, of: judged } : null, disagree };
    } else {
      const v = championVerdicts(l);
      const archetypes = Object.fromEntries(examCases(l).map((id) => [id, caseArchetype(l, id)]));
      n = { name: l.name, kind: l.kind, status: l.status, purpose: l.purpose, applies_to: l.applies_to, needs: l.needs, children: [], cases: v.verdicts, trust: v.judged ? { correct: v.correct, of: v.judged } : null, scored: v.scored, stale: v.stale, archetypes };
    }
    const vals = Object.values(n.cases);
    n.pass = vals.filter((x) => x === 'pass').length;
    n.total = vals.length;
    n.state = l.kind === 'outcome'
      ? (!n.children.length ? 'empty' : !vals.length ? 'incomplete' : n.disagree?.length ? 'wrong on some' : vals.includes('incomplete') ? 'incomplete' : n.pass === n.total ? 'done' : 'failing')
      : n.stale ? 'stale' : !n.scored ? 'not started'
      : n.trust ? (n.trust.correct < n.trust.of ? 'wrong on some' : 'trusted')
      : n.pass === n.total ? 'done' : 'failing';
    memo[l.name] = n;
    return n;
  };
  const all = loops.map(node);
  // A predecessor is finished when every page it checked passed, on its current files.
  const finished = (n) => (n.kind === 'outcome' ? n.state === 'done' : n.scored && !n.stale && n.total > 0 && n.pass === n.total);
  // Predecessors also come from data flow: a loop that consumes what another
  // produces comes after it (GraSP, Graph of Skills). needs: is only for order
  // that data flow doesn't say.
  for (const n of all) {
    const l = by[n.name];
    const derived = loops.filter((o) => o.name !== l.name && o.produces.some((x) => l.consumes.includes(x))).map((o) => o.name);
    n.after = [...new Set([...l.needs, ...derived])];
    n.waits_on = n.after.filter((x) => memo[x] && !finished(memo[x]));
  }
  for (const n of all) n.used_by = parentsOf(n.name);
  return { roots: all.filter((n) => !n.used_by.length), all, problems };
}

export function treeText(t) {
  const L = [];
  const label = { done: 'all pages pass', failing: 'some pages fail', trusted: 'agrees with your labels', 'wrong on some': 'disagrees with some labels', 'not started': 'not started', stale: 'changed since last score', incomplete: 'children not all scored', empty: 'no children yet' };
  const line = (n, depth) => {
    const score = (n.total ? ` (pages ${n.pass}/${n.total} pass` : '') + (n.trust ? `${n.total ? ', ' : ' ('}right ${n.trust.correct}/${n.trust.of}` : '') + (n.total || n.trust ? ')' : '');
    const waits = n.waits_on.length ? `, waits on ${n.waits_on.join(', ')}` : '';
    const scope = n.applies_to.length ? ` [${n.applies_to.join(', ')}]` : '';
    const cand = n.status === 'candidate' ? ' (candidate, not admitted)' : '';
    L.push(`${'  '.repeat(depth)}- ${n.kind === 'outcome' ? '**' + n.name + '**' : n.name}${cand}${scope}: ${label[n.state]}${score}${waits}`);
    for (const k of n.children) line(k, depth + 1);
  };
  for (const r of t.roots) line(r, 0);
  for (const p of t.problems) L.push(`- Tree problem: ${p}`);
  return L.join('\n');
}

// ---------- brief ----------

const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;

export function brief(root, { sinceHours = 24, now = new Date() } = {}) {
  const loops = listLoops(root).filter((l) => l.status !== 'retired');
  const since = new Date(now.getTime() - sinceHours * 3600e3);
  const { events, bad } = readEvents(root);
  const recent = events.filter((e) => new Date(e.ts) >= since && new Date(e.ts) <= now);
  const t = tree(root);
  const L = [`# Loop brief, ${now.toISOString().slice(0, 10)}`, ''];

  // 1. What needs Joel. Everything, never truncated: this is the part he acts on.
  const needs = [];
  for (const l of loops) {
    for (const d of loadDecisions(l).filter((d) => !d.answer)) needs.push(`**${l.name} ${d.id}:** ${d.question} Options: ${d.options.join(' / ') || 'open'}. Running on: ${d.default || 'nothing yet'}.`);
    if (l.status === 'candidate') {
      if (!examApproved(l)) needs.push(`**${l.name}:** new skill, exam written by the system. Approve the exam before it counts? (\`loopforge loop-approve-exam ${l.name}\`)`);
      else if (admissionVerdict(l).ok) needs.push(`**${l.name}:** new skill beats having no skill (${admissionVerdict(l).line}). Admit it? (\`loopforge loop-admit ${l.name}\`)`);
    }
    if (l.status === 'active' && existsSync(versionDir(l, 'baseline'))) {
      const b = vsBaseline(l);
      if (b.ready && !b.better) needs.push(`**${l.name}:** no longer beats having no skill (${b.line}). Retire it? (\`loopforge loop-retire ${l.name} --reason ...\`)`);
    }
    const unlabelled = examProblems(l).filter((p) => / has no label /.test(p)).length;
    if (unlabelled) needs.push(`**${l.name}:** ${n(unlabelled, 'exam case needs', 'exam cases need')} a label before anything can be scored.`);
    const pending = listBatches(l).reduce((s, b) => s + b.pending.length, 0);
    if (pending) needs.push(`**${l.name}:** ${n(pending, 'blind pair', 'blind pairs')} to pick.`);
    for (const v of dirs(join(l.root, 'challengers'))) {
      const ready = l.kind === 'judgment' ? picksVerdict(l, v).better : compareOnHoldout(l, v).better;
      if (ready && l.kind === 'script' && l.auto_promote !== false) continue; // promotes itself on its next score
      if (ready) needs.push(`**${l.name}:** ${v} beat the champion. Promote it? (\`loopforge loop-promote ${l.name} ${v} --yes\`)`);
    }
  }
  for (const o of t.all.filter((x) => x.kind === 'outcome' && x.disagree?.length)) {
    for (const d of o.disagree) needs.push(`**${o.name}:** the checks say ${d.case} ${d.rollup === 'pass' ? 'passes' : 'fails'}, you said it ${d.owner === 'pass' ? 'passes' : 'fails'}. ${d.owner === 'fail' ? 'A check is missing or too loose.' : 'A check is too strict.'} Which one?`);
  }
  for (const e of openNeeds(events)) needs.push(`**${e.subject}**${e.session ? ` (${e.session})` : ''}: ${e.detail ?? ''}`);
  L.push(`## Needs you (${needs.length})`, '');
  L.push(...(needs.length ? needs.map((x) => `- ${x}`) : ['- Nothing. Everything is running on defaults.']), '');

  // 2. What happened, by session, from the event log.
  L.push(`## Last ${sinceHours}h`, '');
  const shown = recent.filter((e) => e.kind !== 'needs-joel' && !e.ev);
  if (!shown.length) L.push('- Nothing recorded.');
  const bySession = {};
  for (const e of shown) (bySession[e.session ?? 'unknown'] ??= []).push(e);
  for (const [sess, rows] of Object.entries(bySession)) {
    const counts = {};
    for (const e of rows) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    L.push(`- **${sess}:** ${Object.entries(counts).map(([k, c]) => `${c} ${k}`).join(', ')}`);
    for (const e of rows.filter((e) => ['created', 'researched', 'promoted', 'error', 'changed'].includes(e.kind)).slice(-8)) L.push(`  - ${e.kind} ${e.subject}: ${e.detail ?? ''}${e.source ? ` (source: ${e.source})` : ''}`);
  }
  if (bad) L.push(`- ${n(bad, 'event line', 'event lines')} in the log could not be read.`);
  L.push('');

  // 2b. Task runs: anything running, stalled or failed in the window.
  const spans = new Map();
  for (const e of events) if (e.ev && e.span) { const x = spans.get(e.span) ?? { id: e.span }; Object.assign(x, { [e.ev]: e.ts }, e.title ? { title: e.title } : {}, e.verdict ? { verdict: e.verdict } : {}, e.parent ? { parent: e.parent } : {}); spans.set(e.span, x); }
  const steps = [...spans.values()].filter((x) => x.parent);
  const stalled = steps.filter((x) => x.begin && !x.end && now - new Date(x.begin) > 2 * 3600e3);
  const failed = steps.filter((x) => x.end && new Date(x.end) >= since && (x.verdict === 'fail' || x.verdict === 'error'));
  const finished = steps.filter((x) => x.end && new Date(x.end) >= since);
  if (steps.length) {
    L.push('## Task runs', '', `- ${n(finished.length, 'step', 'steps')} finished in the last ${sinceHours}h, ${failed.length} failed, ${n(stalled.length, 'step', 'steps')} started over 2h ago with no end.`);
    for (const x of [...failed, ...stalled].slice(0, 10)) L.push(`  - ${x.end ? x.verdict : 'stalled'}: ${x.title ?? x.id}`);
    L.push('');
  }

  // 3. The tree: outcomes over their children, and what waits on what.
  L.push('## The tree', '', treeText(t) || '- No loops yet.', '');

  // 4. Per-loop detail, short.
  L.push('## Loops', '');
  for (const l of loops.filter((l) => l.kind !== 'outcome')) {
    const st = standings(l);
    const fmt = (v) => { const s = st.versions[v] ?? {}; return SPLITS.map((sp) => (s[sp] ? `${sp} ${s[sp].correct}/${s[sp].total}${s[sp].stale ? ' (stale)' : ''}` : `${sp} n/a`)).join(', '); };
    const parts = [`champion ${fmt('champion')}`];
    for (const v of Object.keys(st.versions).filter((v) => v !== 'champion')) {
      if (l.kind === 'judgment') { const pv = picksVerdict(l, v); parts.push(`${v}: your picks ${pv.wins}–${pv.losses}${pv.better ? ', ready' : pv.left ? `, ${pv.left} of ${pv.plan} planned picks left` : ', not better'}`); }
      else { const c = compareOnHoldout(l, v); parts.push(`${v}: ${fmt(v)}${c.ready ? `, fixed ${c.wins} broke ${c.losses}${c.better ? ', ready' : ''}` : ''}`); }
    }
    parts.push(`holdout looks ${st.looks}/${MAX_HOLDOUT_LOOKS}`);
    for (const b of listBatches(l).filter((x) => !x.pending.length)) {
      const tl = tally(l, b.batch);
      if (tl.judge_agreement !== null) parts.push(`judge agreed with you ${Math.round(tl.judge_agreement * 100)}% of ${tl.judge_compared}${tl.judge_agreement < 0.8 ? ' (below 80%, not trusted)' : ''}`);
    }
    L.push(`- **${l.name}** (${l.kind}): ${l.purpose}`, `  - ${parts.join('; ')}`);
    for (const p of examProblems(l).filter((p) => !/ has no label /.test(p))) L.push(`  - Exam problem: ${p}`);
  }
  L.push('');
  return L.join('\n');
}

// ---------- scaffold ----------

export function scaffold(dir, { name, kind = 'checked', purpose = 'One line: what this loop promises.' }) {
  const root = resolve(dir);
  if (existsSync(join(root, 'contract.yaml'))) throw new SpecError(`${root} already has a contract.yaml`);
  for (const d of ['exam/cases', 'champion', 'challengers', 'runs', 'pairs', 'profile']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'contract.yaml'), YAML.stringify({ loop: name ?? basename(root), version: 1, kind, status: 'candidate', exam_author: 'system', purpose, input: 'what one exam case gives the loop', output: 'what the loop hands back for one case', calls_per_case: kind === 'script' ? 0 : 3 }));
  writeFileSync(join(root, 'exam', 'train.yaml'), 'cases: {}\n');
  writeFileSync(join(root, 'exam', 'holdout.yaml'), 'cases: {}\n');
  writeFileSync(join(root, 'steer.md'), '# Steer\n\nStanding instructions from the owner. Every round reads this first.\n');
  writeFileSync(join(root, 'decisions.md'), '# Decisions\n\n');
  writeFileSync(join(root, 'champion', 'README.md'), 'The current best version of this loop: its prompt, rubric or script.\n');
  return root;
}

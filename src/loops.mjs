// A loop is a folder: a contract, an exam with a held-out half, the current champion,
// challengers, runs, and three files the owner steers with (steer.md, decisions.md,
// pair picks). Everything here is deterministic. Model work happens in the
// controller's subagents; this module only scores, records and reports.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, statSync, appendFileSync, cpSync, renameSync } from 'node:fs';
import { join, resolve, basename, extname } from 'node:path';
import { createHash, randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as YAML from '../vendor/yaml.mjs';
import { SpecError } from './spec.mjs';

export const KINDS = ['script', 'checked', 'judgment'];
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
  if (c.calls_per_case !== undefined && !(Number.isInteger(c.calls_per_case) && c.calls_per_case >= 0)) errors.push('calls_per_case: a whole number');
  if (c.verify !== undefined && typeof c.verify !== 'string') errors.push('verify: a shell command string');
  if (errors.length) throw new SpecError(`${cpath}:\n  ${errors.join('\n  ')}`);
  return { ...c, root, name: c.loop, calls_per_case: c.calls_per_case ?? 0 };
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

// ---------- versions and runs ----------
// A version is champion/ or challengers/<name>/: the files that make the loop do
// what it does (prompt, rubric, script). A run is one version answering a split.

export function versionDir(loop, version) {
  return version === 'champion' ? join(loop.root, 'champion') : join(loop.root, 'challengers', version);
}

export function newRun(loop, version, split) {
  if (!SPLITS.includes(split)) throw new SpecError(`split: one of ${SPLITS.join(', ')}`);
  if (!existsSync(versionDir(loop, version))) throw new SpecError(`no version ${version} (expected ${versionDir(loop, version)})`);
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${version}-${split}`;
  const dir = join(loop.root, 'runs', id);
  mkdirSync(join(dir, 'out'), { recursive: true });
  const cases = Object.keys(loadLabels(loop, split)).sort();
  const run = { loop: loop.name, run: id, version, split, exam: examVersion(loop), cases, started: new Date().toISOString(), planned_calls: cases.length * loop.calls_per_case };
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
    let pass;
    if (loop.verify) {
      const cmd = loop.verify
        .replaceAll('{output}', JSON.stringify(file))
        .replaceAll('{input}', JSON.stringify(join(loop.root, 'exam', 'cases', id)))
        .replaceAll('{expect}', JSON.stringify(String(lab.expect)));
      pass = spawnSync('sh', ['-c', cmd], { cwd: loop.root, stdio: 'ignore', timeout: 120000 }).status === 0;
    } else pass = defaultCompare(file, lab.expect);
    cases.push({ case: id, status: pass ? 'pass' : 'fail' });
  }
  const scored = cases.filter((c) => c.status === 'pass' || c.status === 'fail');
  const correct = cases.filter((c) => c.status === 'pass').length;
  const result = { run: runId, version: run.version, split: run.split, exam, correct, total: run.cases.length, complete: scored.length === run.cases.length, cases };
  writeFileSync(join(run.dir, 'score.json'), JSON.stringify(result, null, 2));
  if (result.complete) logEvent(loop, { event: 'score', version: run.version, split: run.split, exam, run: runId, correct, total: result.total, calls: run.planned_calls });
  return result;
}

// ---------- ledger ----------

export function ledger(loop) {
  return readJsonl(join(loop.root, 'ledger.jsonl'));
}

export function logEvent(loop, e) {
  appendFileSync(join(loop.root, 'ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...e }) + '\n');
}

// Latest complete score per version and split on the current exam.
export function standings(loop) {
  const exam = examVersion(loop);
  const best = {};
  for (const e of ledger(loop)) {
    if (e.event !== 'score' || e.exam !== exam) continue;
    best[e.version] ??= {};
    best[e.version][e.split] = e;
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

export function compareOnHoldout(loop, challenger) {
  const exam = examVersion(loop);
  const latest = (v) => {
    const e = [...ledger(loop)].reverse().find((x) => x.event === 'score' && x.split === 'holdout' && x.exam === exam && x.version === v);
    return e ? JSON.parse(readFileSync(join(loop.root, 'runs', e.run, 'score.json'), 'utf8')) : null;
  };
  const a = latest('champion');
  const b = latest(challenger);
  if (!a || !b) return { ready: false, why: `${!a ? 'champion' : challenger} has no complete holdout score on exam ${exam}` };
  const pa = Object.fromEntries(a.cases.map((c) => [c.case, c.status === 'pass']));
  let wins = 0, losses = 0;
  for (const c of b.cases) { const bp = c.status === 'pass'; if (bp && !pa[c.case]) wins++; if (!bp && pa[c.case]) losses++; }
  const p = signTestP(wins, losses);
  return { ready: true, exam, champion: a.correct, challenger: b.correct, total: b.total, wins, losses, p, better: wins > losses && p < 0.05 };
}

export function promote(loop, challenger, { yes = false } = {}) {
  const cmp = compareOnHoldout(loop, challenger);
  if (!cmp.ready) throw new SpecError(cmp.why);
  if (!cmp.better) throw new SpecError(`not promoted: ${challenger} won ${cmp.wins} and lost ${cmp.losses} holdout cases against the champion (p = ${cmp.p.toFixed(3)}, needs more wins than losses and p < 0.05)`);
  if (!yes) return { promoted: false, cmp, why: 'passes; re-run with --yes after the owner agrees' };
  const hist = join(loop.root, 'history');
  mkdirSync(hist, { recursive: true });
  const n = dirs(hist).length + 1;
  renameSync(join(loop.root, 'champion'), join(hist, `v${n}`));
  cpSync(versionDir(loop, challenger), join(loop.root, 'champion'), { recursive: true });
  logEvent(loop, { event: 'promote', version: challenger, retired: `history/v${n}`, exam: cmp.exam, wins: cmp.wins, losses: cmp.losses, p: cmp.p });
  return { promoted: true, cmp };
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
    return { pair: `p${i + 1}`, case: c, left: { run: L.run, version: L.version, file: outputFor(L, c) }, right: { run: R.run, version: R.version, file: outputFor(R, c) } };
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

// ---------- brief ----------

const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;

export function brief(root, { sinceHours = 24, now = new Date() } = {}) {
  const loops = listLoops(root);
  const since = new Date(now.getTime() - sinceHours * 3600e3);
  const lines = [`# Loop brief, ${now.toISOString().slice(0, 10)}`, ''];
  const open = [];
  let calls = 0;
  for (const l of loops) {
    const st = standings(l);
    const recent = ledger(l).filter((e) => new Date(e.at) >= since);
    const spent = recent.filter((e) => e.event === 'score').reduce((s, e) => s + (e.calls ?? 0), 0);
    calls += spent;
    const fmt = (v) => { const s = st.versions[v] ?? {}; return SPLITS.map((sp) => (s[sp] ? `${sp} ${s[sp].correct}/${s[sp].total}` : `${sp} n/a`)).join(', '); };
    lines.push(`## ${l.name} (${l.kind})`, '', l.purpose, '');
    lines.push(`- Champion: ${fmt('champion')}`);
    for (const v of Object.keys(st.versions).filter((v) => v !== 'champion')) {
      const cmp = compareOnHoldout(l, v);
      const verdict = cmp.ready ? `, holdout won ${cmp.wins} lost ${cmp.losses}, p = ${cmp.p.toFixed(3)}${cmp.better ? ', ready to promote' : ''}` : '';
      lines.push(`- ${v}: ${fmt(v)}${verdict}`);
    }
    lines.push(`- Holdout looks on this exam: ${st.looks} of ${MAX_HOLDOUT_LOOKS}`);
    const count = (ev) => recent.filter((e) => e.event === ev).length;
    lines.push(`- Last ${sinceHours}h: ${n(count('score'), 'scored run', 'scored runs')}, about ${n(spent, 'agent call', 'agent calls')}, ${n(count('promote'), 'promotion', 'promotions')}, ${n(count('steer'), 'steer edit', 'steer edits')}`);
    const probs = examProblems(l);
    const unlabelled = probs.filter((p) => / has no label /.test(p)).length;
    if (unlabelled) lines.push(`- ${n(unlabelled, 'exam case needs', 'exam cases need')} a label before anything can be scored`);
    for (const p of probs.filter((p) => !/ has no label /.test(p))) lines.push(`- Exam problem: ${p}`);
    const batches = listBatches(l);
    const pending = batches.reduce((s, b) => s + b.pending.length, 0);
    if (pending) lines.push(`- Blind pairs waiting: ${pending}`);
    for (const b of batches.filter((x) => !x.pending.length)) {
      const t = tally(l, b.batch);
      if (t.judge_agreement !== null) lines.push(`- Judge agreed with you on ${Math.round(t.judge_agreement * 100)}% of ${t.judge_compared} pairs in ${b.batch}${t.judge_agreement < 0.8 ? ' (below 80%: fix the judge before trusting it)' : ''}`);
    }
    for (const d of loadDecisions(l).filter((d) => !d.answer)) open.push({ loop: l.name, ...d });
    lines.push('');
  }
  lines.splice(2, 0, `${n(loops.length, 'loop', 'loops')}, about ${n(calls, 'agent call', 'agent calls')} in the last ${sinceHours}h, ${n(open.length, 'open decision', 'open decisions')}.`, '');
  if (open.length) {
    lines.push('## Decisions waiting on you', '');
    for (const d of open.slice(0, 3)) lines.push(`- **${d.loop} ${d.id}:** ${d.question} Options: ${d.options.join(' / ') || 'open'}. Running on: ${d.default || 'nothing yet'}.`);
    if (open.length > 3) lines.push(`- and ${open.length - 3} more in the decisions.md files`);
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- scaffold ----------

export function scaffold(dir, { name, kind = 'checked', purpose = 'One line: what this loop promises.' }) {
  const root = resolve(dir);
  if (existsSync(join(root, 'contract.yaml'))) throw new SpecError(`${root} already has a contract.yaml`);
  for (const d of ['exam/cases', 'champion', 'challengers', 'runs', 'pairs', 'profile']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'contract.yaml'), YAML.stringify({ loop: name ?? basename(root), version: 1, kind, purpose, input: 'what one exam case gives the loop', output: 'what the loop hands back for one case', calls_per_case: kind === 'script' ? 0 : 3 }));
  writeFileSync(join(root, 'exam', 'train.yaml'), 'cases: {}\n');
  writeFileSync(join(root, 'exam', 'holdout.yaml'), 'cases: {}\n');
  writeFileSync(join(root, 'steer.md'), '# Steer\n\nStanding instructions from the owner. Every round reads this first.\n');
  writeFileSync(join(root, 'decisions.md'), '# Decisions\n\n');
  writeFileSync(join(root, 'champion', 'README.md'), 'The current best version of this loop: its prompt, rubric or script.\n');
  return root;
}

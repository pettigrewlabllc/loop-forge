// The grader: a model that does the owner's blind pairs against a written rubric,
// shows its reasons per rubric line, and gets corrected by the owner.
//
// Shape of the flow, so the owner's judgment stays the ground truth:
//   1. The controller runs a grader agent with gradePrompt(); it writes one row
//      per pair to the batch's judge.jsonl: { pair, pick, notes: [...] }.
//   2. The owner picks blind, as before. Only after his pick does the workbench
//      show the grader's read for that pair (judgeFor refuses earlier), so the
//      grader can't anchor him and agreement means something.
//   3. Where a note is wrong he writes the right opinion: corrections.jsonl.
//   4. gradeReport() counts agreement and which rubric lines the grader keeps
//      getting wrong. A grader that agrees under 80% is not trusted.
//
// A rubric is YAML with a domain and a list of lines, each a yes/no question
// (yes = good), marked error (a mistake anyone sees once pointed out) or taste
// (craft a trained eye sees), and citing where it came from.
import { readFileSync, existsSync, appendFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import * as YAML from '../vendor/yaml.mjs';
import { SpecError } from './spec.mjs';
import { listBatches, loadLabels, examCases, logEvent } from './loops.mjs';
import { matcher } from './pages.mjs';
import { askedOf } from './local-voter.mjs';

export const RUBRIC_KINDS = ['error', 'taste'];

export function loadRubric(path) {
  if (!existsSync(path)) throw new SpecError(`no rubric at ${path}`);
  const r = YAML.parse(readFileSync(path, 'utf8'));
  const errors = [];
  if (!r || typeof r !== 'object') throw new SpecError(`${path}: empty`);
  if (!r.domain || typeof r.domain !== 'string') errors.push('domain: required, like copy or page');
  if (!Array.isArray(r.criteria) || !r.criteria.length) errors.push('criteria: a non-empty list');
  const seen = new Set();
  for (const [i, c] of (r.criteria ?? []).entries()) {
    const at = `criteria[${i}]`;
    if (!c.id || !/^[a-z0-9][a-z0-9-]*$/.test(c.id)) errors.push(`${at}.id: kebab-case`);
    else if (seen.has(c.id)) errors.push(`${at}.id: duplicate ${c.id}`);
    seen.add(c.id);
    if (!c.says || typeof c.says !== 'string') errors.push(`${at}.says: the yes/no question, yes = good`);
    if (!RUBRIC_KINDS.includes(c.kind)) errors.push(`${at}.kind: error or taste`);
    if (!Array.isArray(c.sources) || !c.sources.length) errors.push(`${at}.sources: where it came from; a line nobody can trace doesn't belong`);
  }
  if (errors.length) throw new SpecError(`${path}:\n  ${errors.join('\n  ')}`);
  return r;
}

const NOTE_VERDICTS = ['yes', 'no', 'n/a'];

// Checks one grader row before it is trusted to be shown.
export function validateJudgeRow(row, rubric, pairs) {
  const errors = [];
  if (!pairs.some((p) => p.pair === row.pair)) errors.push(`no pair ${row.pair}`);
  if (!['left', 'right', 'tie'].includes(row.pick)) errors.push('pick: left, right or tie');
  const ids = new Set(rubric.criteria.map((c) => c.id));
  for (const n of row.notes ?? []) {
    if (!['left', 'right'].includes(n.side)) errors.push(`note side: left or right`);
    if (!ids.has(n.criterion)) errors.push(`note criterion ${n.criterion}: not in the rubric`);
    if (!NOTE_VERDICTS.includes(n.verdict)) errors.push(`note verdict: ${NOTE_VERDICTS.join(', ')}`);
  }
  return errors;
}

const rows = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
const batchOf = (loop, batch) => {
  const b = listBatches(loop).find((x) => x.batch === batch);
  if (!b) throw new SpecError(`no batch ${batch}`);
  return b;
};

// ---------- votes ----------
// Every grade is a vote with a voter: 'claude' (the main grader, sides as
// shown), 'claude-swapped' (same model, sides swapped, so position bias shows
// as a split), 'ollama:<model>' (a different model family, against
// self-preference), or the loop's own script check. A swapped row is written in
// the terms the voter saw and flipped back here. Model votes that disagree make
// the result unsure, which always goes to the owner. (LLM-as-judge: GPT-4 kept
// its verdict on a swap 65% of the time, an older Claude 24%.)
const FLIP = { left: 'right', right: 'left', tie: 'tie' };
const voterOf = (r) => r.voter ?? 'claude';
const isPrimary = (r) => voterOf(r) === 'claude' && !r.swapped;
const normPick = (r) => (r.swapped ? FLIP[r.pick] : r.pick);

// Latest vote per voter+order for one item.
function votesOf(list) {
  const by = {};
  for (const r of list) by[`${voterOf(r)}|${r.swapped ? 1 : 0}`] = r;
  const rank = (r) => (voterOf(r) === 'claude' ? 0 : 1);
  return Object.values(by).sort((a, b) => rank(a) - rank(b) || voterOf(a).localeCompare(voterOf(b)) || (a.swapped ? 1 : 0) - (b.swapped ? 1 : 0));
}
function consensusOf(values) {
  const set = [...new Set(values.filter(Boolean))];
  return set.length === 0 ? null : set.length === 1 ? set[0] : 'unsure';
}

// The loop's own script verdict on a page, from its newest run that has one. A
// run that measured a different version of the page says nothing about this one.
export function scriptVerdict(loop, id, m = matcher(loop, id)) {
  const runs = join(loop.root, 'runs');
  if (!existsSync(runs)) return null;
  for (const r of readdirSync(runs).filter((d) => !d.startsWith('.')).sort().reverse()) {
    const f = join(runs, r, 'out', `${id}.json`);
    if (existsSync(f)) { try { const v = JSON.parse(readFileSync(f, 'utf8')).verdict; if (v === 'pass' || v === 'fail') return m.run(join(runs, r)) ? v : null; } catch { /* not JSON */ } }
  }
  return null;
}
// For a pair: the side the hard checks prefer, when exactly one side failed them.
function scriptSideOf(loop, p) {
  const status = (side) => {
    const f = join(loop.root, 'runs', side.run, 'score.json');
    if (!existsSync(f)) return null;
    try { return JSON.parse(readFileSync(f, 'utf8')).cases?.find((c) => c.case === p.case)?.status ?? null; } catch { return null; }
  };
  const l = status(p.left), r = status(p.right);
  if (!l || !r || l === r) return null;
  return l === 'pass' ? 'left' : r === 'pass' ? 'right' : null;
}
const lengthOf = (side) => { try { return readFileSync(side.file, 'utf8').trim().length; } catch { return null; } };
function longerOf(p) {
  const l = lengthOf(p.left), r = lengthOf(p.right);
  if (!l || !r) return null;
  return l / r >= 1.3 ? 'left' : r / l >= 1.3 ? 'right' : null;
}

// A voter that gives the same answer on every item (10 or more) while the
// main grader's answers vary is a rubber stamp: it adds no information, and it
// would split every item it disagrees on. It is set aside, out of the consensus.
// (Observed: a 7B vision model passed all 50 pages, including clear fails.)
export const STAMP_MIN = 10;
function stampedOf(lists) {
  const per = {};
  for (const list of lists) for (const v of list) { const t = (per[v.voter] ??= new Set()); t.add(v.value); t.n = (t.n ?? 0) + 1; }
  const mainVaries = (per.claude?.size ?? 0) > 1;
  return new Set(Object.entries(per).filter(([k, t]) => k !== 'claude' && mainVaries && t.size === 1 && t.n >= STAMP_MIN).map(([k]) => k));
}
function pairStamped(loop) {
  const lists = [];
  for (const b of listBatches(loop)) for (const p of b.pairs) lists.push(votesOf(rows(join(b.dir, 'judge.jsonl')).filter((r) => r.pair === p.pair && !r.candidate)).map((r) => ({ voter: voterOf(r), value: r.pick })));
  return stampedOf(lists);
}
// A local model's page vote counts only while the loop still asks it that
// question (local_vote in the contract): change the question and old votes go.
function pageRows(loop) {
  const asked = askedOf(loop);
  return rows(join(gdir(loop), 'judge.jsonl')).filter((r) => !r.candidate && (!voterOf(r).startsWith('ollama:') || (asked && r.asked === asked)));
}
// Does the main grader still owe this page a read, as the page is now?
export const needsGrade = (loop, id) => !pageState(loop, id).primary;
function pageStamped(loop) {
  const all = pageRows(loop);
  return stampedOf(examCases(loop).map((id) => votesOf(all.filter((r) => r.case === id)).map((r) => ({ voter: voterOf(r), value: r.verdict }))));
}

// Everything known about one pair's grading, before or after the owner picks.
function pairState(loop, b, p, stamped = pairStamped(loop)) {
  const all = rows(join(b.dir, 'judge.jsonl')).filter((r) => r.pair === p.pair);
  const votes = votesOf(all.filter((r) => !r.candidate));
  const primary = votes.find(isPrimary) ?? null;
  const model = votes.map((r) => ({ voter: voterOf(r), swapped: !!r.swapped, pick: normPick(r), set_aside: stamped.has(voterOf(r)) }));
  const consensus = consensusOf(model.filter((v) => !v.set_aside).map((v) => v.pick));
  const script = scriptSideOf(loop, p);
  return { primary, votes: model, consensus, script, vsScript: !!(script && consensus && consensus !== 'unsure' && consensus !== script), longer: longerOf(p) };
}
// ref: the version of the page to judge by (a label's "seen"); otherwise the
// page as it is now. Votes about any other version are left out and counted.
function pageState(loop, id, stamped = pageStamped(loop), ref = null) {
  const m = matcher(loop, id, ref);
  const mine = pageRows(loop).filter((r) => r.case === id);
  const votes = votesOf(mine.filter((r) => m.seen(r.seen)));
  const stale = votesOf(mine).length - votes.length;
  const primary = votes.find(isPrimary) ?? null;
  const model = votes.map((r) => ({ voter: voterOf(r), verdict: r.verdict, set_aside: stamped.has(voterOf(r)) }));
  const consensus = consensusOf(model.filter((v) => !v.set_aside).map((v) => v.verdict));
  const script = scriptVerdict(loop, id, m);
  return { stale, primary, votes: model, consensus, script, vsScript: !!(script && consensus && consensus !== 'unsure' && consensus !== script) };
}

const notesOf = (row, rubric, corrected) => {
  const lines = rubric ? Object.fromEntries(rubric.criteria.map((c) => [c.id, c])) : {};
  return (row?.notes ?? []).map((n, i) => ({ ...n, i, says: lines[n.criterion]?.says ?? n.criterion, kind: lines[n.criterion]?.kind ?? null, corrected: corrected.find((c) => c.note === i)?.right ?? null }));
};

// The grader's read of one pair, only once the owner has picked it.
export function judgeFor(loop, batch, pair, rubric = null) {
  const b = batchOf(loop, batch);
  if (!b.picks.some((p) => p.pair === pair)) throw new SpecError('pick first: the grader stays hidden until you have chosen');
  const p = b.pairs.find((x) => x.pair === pair);
  const st = pairState(loop, b, p);
  if (!st.primary && !st.votes.length) return null;
  const owner = b.picks.filter((x) => x.pair === pair).at(-1).pick;
  const corrected = rows(join(b.dir, 'corrections.jsonl')).filter((c) => c.pair === pair);
  const pick = st.primary ? st.primary.pick : st.consensus;
  return {
    pair, pick, owner, agrees: pick === owner, why: st.primary?.why ?? null,
    votes: st.votes, consensus: st.consensus, script: st.script, longer: st.longer,
    notes: notesOf(st.primary, rubric, corrected),
    missed: corrected.filter((c) => c.note === null).map((c) => c.right),
  };
}

// The owner's right opinion: on one of the grader's notes (note = its index),
// or something it missed altogether (note = null).
export function recordCorrection(loop, batch, pair, { note = null, right }) {
  const b = batchOf(loop, batch);
  if (!b.pairs.some((p) => p.pair === pair)) throw new SpecError(`no pair ${pair} in ${batch}`);
  if (!right || !String(right).trim()) throw new SpecError('say what is right');
  if (note !== null && !Number.isInteger(note)) throw new SpecError('note: the index of the grader note, or null for something it missed');
  appendFileSync(join(b.dir, 'corrections.jsonl'), JSON.stringify({ pair, note, right: String(right).trim(), at: new Date().toISOString() }) + '\n');
}

// ---------- page mode ----------
// Loops whose exam is pages answered yes/no (labels, not pairs). The grader
// answers the loop's question per page, citing rubric lines, into
// grader/judge.jsonl; the owner's label is the answer key, and the grader's read
// stays hidden until he has labelled that page.
const gdir = (loop) => join(loop.root, 'grader');
const labelOf = (loop, id) => {
  for (const sp of ['train', 'holdout']) { const l = loadLabels(loop, sp)[id]; if (l) return l; }
  return null;
};

export function validateCaseRow(row, rubric, loop) {
  const errors = [];
  if (!examCases(loop).includes(row.case)) errors.push(`no case ${row.case}`);
  if (!['pass', 'fail'].includes(row.verdict)) errors.push('verdict: pass or fail');
  const ids = new Set(rubric.criteria.map((c) => c.id));
  for (const n of row.notes ?? []) {
    if (!ids.has(n.criterion)) errors.push(`note criterion ${n.criterion}: not in the rubric`);
    if (!NOTE_VERDICTS.includes(n.verdict)) errors.push(`note verdict: ${NOTE_VERDICTS.join(', ')}`);
  }
  return errors;
}

export function judgeForCase(loop, id, rubric = null) {
  const lab = labelOf(loop, id);
  if (!lab) throw new SpecError('answer first: the grader stays hidden until you have');
  const owner = lab.expect;
  const st = pageState(loop, id, undefined, lab.seen);
  if (!st.primary && !st.votes.length) return null;
  const corrected = rows(join(gdir(loop), 'corrections.jsonl')).filter((c) => c.case === id);
  const verdict = st.primary ? st.primary.verdict : st.consensus;
  return {
    case: id, verdict, owner, agrees: verdict === owner, why: st.primary?.why ?? null,
    votes: st.votes, consensus: st.consensus, script: st.script,
    notes: notesOf(st.primary, rubric, corrected),
    missed: corrected.filter((c) => c.note === null).map((c) => c.right),
  };
}

export function recordCaseCorrection(loop, id, { note = null, right }) {
  if (!examCases(loop).includes(id)) throw new SpecError(`no case ${id} in ${loop.name}`);
  if (!right || !String(right).trim()) throw new SpecError('say what is right');
  if (note !== null && !Number.isInteger(note)) throw new SpecError('note: the index of the grader note, or null for something it missed');
  mkdirSync(gdir(loop), { recursive: true });
  appendFileSync(join(gdir(loop), 'corrections.jsonl'), JSON.stringify({ case: id, note, right: String(right).trim(), at: new Date().toISOString() }) + '\n');
}

// One brief for several page loops at once, so the grader looks at each page
// once and answers every question about it. pages: [{ id, url, shot, full, tiles, seen }];
// seen is the version stamp each answer must carry.
// candidate: write to grader/candidates/<name>.jsonl instead (for the gate).
export function gradePagesPrompt(loops, rubric, pages, { candidate = null } = {}) {
  const out = (l) => (candidate ? join(gdir(l), 'candidates', `${candidate}.jsonl`) : join(gdir(l), 'judge.jsonl'));
  const L = [
    'You are grading web pages. For each page, look at its screenshots (Read the image files), then answer each question below with pass (yes) or fail (no).',
    'Judge only what the screenshots show. Do not open the live site or any other file.',
    'For each answer, note the rubric lines that decided it: yes (good), no (a problem) or n/a, with where on the page. Errors outweigh taste: a real error is a fail.',
    '',
    `## Rubric (${rubric.domain})`,
    ...rubric.criteria.map((c) => `- ${c.id} [${c.kind}]: ${c.says}`),
    '',
    '## Questions',
    ...loops.map((l) => `- ${l.name}: ${l.question ?? l.purpose}`),
    '',
    '## Pages',
    ...pages.map((p) => `- ${p.id}${p.url ? ` (${p.url})` : ''}${p.seen ? ` [seen ${p.seen}]` : ''}: first phone screen ${p.shot ?? 'missing'}`
      + (p.tiles?.length ? `; whole page top to bottom in ${p.tiles.length} phone-height slices (each overlaps the next by about 80px): ${p.tiles.join(', ')}` : p.full ? `; whole page ${p.full} (one tall image; it will shrink when read, so judge fine spacing with care)` : '')),
    '',
    '## Output',
    'For each question, append one JSON line per page to that question\'s file (create the folder if missing):',
    ...loops.map((l) => `- ${l.name}: ${out(l)}`),
    `{"case":"<page id>","seen":"<the code after 'seen' for that page, copied exactly>","verdict":"pass|fail","why":"one sentence","notes":[{"criterion":"<rubric id>","verdict":"yes|no|n/a","evidence":"<where on the page>"}]${candidate ? `,"candidate":"${candidate}"` : ''}}`,
    'Use only rubric ids from the list. Do not edit any other file.',
  ];
  return L.join('\n');
}

// ---------- agreement ----------
// Agreement is measured on the main grader (primary) and on the consensus of
// all model votes; trust uses the consensus, leaving out the unsure ones, since
// those always go to the owner anyway. longer_pick shows whether the grader
// leans to the longer side (verbosity bias): near 1.0 on many pairs is a warning.
export function gradeReport(loop) {
  let compared = 0, agree = 0, cCompared = 0, cAgree = 0, unsure = 0, longerN = 0, longerPicked = 0, missed = 0, stale = 0;
  const wrong = {}, byVoter = {};
  const tallyVoters = (votes, ownerVal, key) => { for (const v of votes) { if (v.set_aside) continue; const t = (byVoter[v.voter + (v.swapped ? ' swapped' : '')] ??= { compared: 0, agree: 0 }); t.compared++; if (v[key] === ownerVal) t.agree++; } };
  const ps = pairStamped(loop), gs = pageStamped(loop);
  for (const b of listBatches(loop)) {
    const owner = Object.fromEntries(b.picks.map((p) => [p.pair, p.pick]));
    const prim = {};
    for (const p of b.pairs) {
      const st = pairState(loop, b, p, ps);
      if (st.primary) prim[p.pair] = st.primary;
      if (st.longer && st.primary && st.primary.pick !== 'tie') { longerN++; if (st.primary.pick === st.longer) longerPicked++; }
      const o = owner[p.pair];
      if (!o) continue;
      if (st.primary) { compared++; if (st.primary.pick === o) agree++; }
      if (st.consensus === 'unsure') unsure++;
      else if (st.consensus) { cCompared++; if (st.consensus === o) cAgree++; }
      tallyVoters(st.votes, o, 'pick');
    }
    for (const c of rows(join(b.dir, 'corrections.jsonl'))) {
      if (c.note === null) { missed++; continue; }
      const n = prim[c.pair]?.notes?.[c.note];
      if (n) wrong[n.criterion] = (wrong[n.criterion] ?? 0) + 1;
    }
  }
  const prim = {};
  for (const id of examCases(loop)) {
    const lab = labelOf(loop, id), o = lab?.expect;
    stale += pageState(loop, id, gs).stale;
    const st = pageState(loop, id, gs, lab?.seen);
    if (st.primary) prim[id] = st.primary;
    if (!o) continue;
    if (st.primary) { compared++; if (st.primary.verdict === o) agree++; }
    if (st.consensus === 'unsure') unsure++;
    else if (st.consensus) { cCompared++; if (st.consensus === o) cAgree++; }
    tallyVoters(st.votes, o, 'verdict');
  }
  for (const c of rows(join(gdir(loop), 'corrections.jsonl'))) {
    if (c.note === null) { missed++; continue; }
    const n = prim[c.case]?.notes?.[c.note];
    if (n) wrong[n.criterion] = (wrong[n.criterion] ?? 0) + 1;
  }
  return {
    compared, agree, agreement: compared ? agree / compared : null,
    consensus: { compared: cCompared, agree: cAgree, agreement: cCompared ? cAgree / cCompared : null, unsure },
    trusted: cCompared >= 10 && cAgree / cCompared >= 0.8,
    voters: byVoter,
    set_aside: [...new Set([...ps, ...gs])],
    stale,   // votes on a page that has changed since
    longer_pick: longerN ? { picked_longer: longerPicked, of: longerN } : null,
    wrong: Object.entries(wrong).sort((a, b) => b[1] - a[1]).map(([criterion, n]) => ({ criterion, n })), missed,
  };
}

// ---------- the review queue ----------
// What the owner should look at next, most informative first. Until the grader
// is trusted on this loop he sees everything (that is how trust gets measured).
// Once trusted, items where every vote agrees and the script check doesn't
// object are left to the grader, except a fixed 1 in 10 audit, chosen by hash
// so it can't be gamed by what the grader said.
const REASONS = ['votes split', 'grader vs check', 'no grader read', 'spot check'];
export const isAudit = (loop, id) => parseInt(createHash('sha256').update(`${loop.name}:${id}`).digest('hex').slice(0, 8), 16) % 10 === 0;
export function reviewQueue(loop) {
  const trusted = gradeReport(loop).trusted;
  const items = [];
  const reasonOf = (st, id) => (st.consensus === 'unsure' ? 'votes split' : st.vsScript ? 'grader vs check' : !st.consensus ? 'no grader read' : isAudit(loop, id) ? 'spot check' : null);
  const ps = pairStamped(loop), gs = pageStamped(loop);
  for (const b of listBatches(loop)) for (const p of b.pending) { const st = pairState(loop, b, p, ps); const reason = reasonOf(st, `${b.batch}/${p.pair}`); items.push({ kind: 'pair', batch: b.batch, pair: p.pair, case: p.case, reason, consensus: st.consensus }); }
  const labelled = new Set([...Object.keys(loadLabels(loop, 'train')), ...Object.keys(loadLabels(loop, 'holdout'))]);
  for (const id of examCases(loop).filter((x) => !labelled.has(x))) { const st = pageState(loop, id, gs); items.push({ kind: 'case', case: id, reason: reasonOf(st, id), consensus: st.consensus }); }
  for (const it of items) it.show = !trusted || it.reason !== null;
  items.sort((a, b) => (REASONS.indexOf(a.reason) + 1 || 9) - (REASONS.indexOf(b.reason) + 1 || 9));
  return { trusted, items, shown: items.filter((i) => i.show).length, left_to_grader: items.filter((i) => !i.show).length };
}

// ---------- the evidence gate ----------
// A change to the grader (its prompt, a rubric line, worked examples) is a
// candidate: it re-grades everything the owner has already answered, into
// candidates/<name>.jsonl. It is accepted only if, on that evidence, it agrees
// with the owner at least as often as the current grader, and it gets no item
// wrong that the owner corrected and the current grader now gets right.
// Nothing is changed on the model's own say-so: without owner evidence there
// is nothing to gate on (cannot-self-correct; Skill-V's gate: 95.3 vs 75.0).
export const GATE_MIN = 5;
export function gate(loop, name, { apply = false, note = null } = {}) {
  const items = [];
  for (const b of listBatches(loop)) {
    const owner = Object.fromEntries(b.picks.map((p) => [p.pair, p.pick]));
    const cand = Object.fromEntries(rows(join(b.dir, 'candidates', `${name}.jsonl`)).map((r) => [r.pair, r]));
    const corrected = new Set(rows(join(b.dir, 'corrections.jsonl')).map((c) => c.pair));
    for (const p of b.pairs) {
      if (!owner[p.pair]) continue;
      const cur = pairState(loop, b, p).primary;
      items.push({ id: `${b.batch}/${p.pair}`, owner: owner[p.pair], cur: cur ? normPick(cur) : null, cand: cand[p.pair] ? normPick(cand[p.pair]) : null, corrected: corrected.has(p.pair), row: cand[p.pair], file: join(b.dir, 'judge.jsonl') });
    }
  }
  const pcand = Object.fromEntries(rows(join(gdir(loop), 'candidates', `${name}.jsonl`)).map((r) => [r.case, r]));
  const pcorr = new Set(rows(join(gdir(loop), 'corrections.jsonl')).map((c) => c.case));
  for (const id of examCases(loop)) {
    const lab = labelOf(loop, id), o = lab?.expect;
    if (!o) continue;
    // An answer about an older version of the page can't test a grader that
    // only gets to see the page as it is now.
    const m = matcher(loop, id);
    if (lab.seen && !m.seen(lab.seen)) continue;
    if (pcand[id] && !m.seen(pcand[id].seen)) delete pcand[id];
    const cur = pageState(loop, id).primary;
    items.push({ id, owner: o, cur: cur?.verdict ?? null, cand: pcand[id]?.verdict ?? null, corrected: pcorr.has(id), row: pcand[id], file: join(gdir(loop), 'judge.jsonl') });
  }
  const missing = items.filter((i) => !i.cand).map((i) => i.id);
  const curAgree = items.filter((i) => i.cur === i.owner).length;
  const candAgree = items.filter((i) => i.cand === i.owner).length;
  const regressed = items.filter((i) => i.cur === i.owner && i.cand !== i.owner).map((i) => i.id);
  const fixed = items.filter((i) => i.cur !== i.owner && i.cand === i.owner).map((i) => i.id);
  const regressedCorrected = items.filter((i) => i.corrected && i.cur === i.owner && i.cand !== i.owner).map((i) => i.id);
  let verdict, why;
  if (items.length < GATE_MIN) { verdict = 'not enough evidence'; why = `${items.length} answered by the owner; the gate needs ${GATE_MIN}`; }
  else if (missing.length) { verdict = 'rejected'; why = `the candidate skipped ${missing.length} answered item(s): it must re-grade all of them`; }
  else if (candAgree < curAgree) { verdict = 'rejected'; why = `agrees with the owner on ${candAgree} of ${items.length}, the current grader on ${curAgree}`; }
  else if (regressedCorrected.length) { verdict = 'rejected'; why = `gets wrong ${regressedCorrected.length} item(s) the owner corrected that the current grader gets right`; }
  else { verdict = 'accepted'; why = `agrees on ${candAgree} of ${items.length} (current ${curAgree}); fixes ${fixed.length}, regresses ${regressed.length}`; }
  const res = { candidate: name, verdict, why, items: items.length, current: curAgree, candidate_agree: candAgree, fixed, regressed, missing };
  if (verdict !== 'not enough evidence') logEvent(loop, { event: verdict === 'accepted' ? 'grader-revised' : 'gate-rejected', candidate: name, current: curAgree, candidate_agree: candAgree, of: items.length, applied: apply && verdict === 'accepted', note });
  if (apply && verdict === 'accepted') {
    // The accepted candidate becomes the main grader's latest read on every item it covered.
    for (const i of items) { const { candidate: _c, ...r } = i.row; appendFileSync(i.file, JSON.stringify({ ...r, revised: name }) + '\n'); }
    const others = [];
    for (const b of listBatches(loop)) for (const r of rows(join(b.dir, 'candidates', `${name}.jsonl`))) if (!items.some((i) => i.id === `${b.batch}/${r.pair}`)) others.push([join(b.dir, 'judge.jsonl'), r]);
    for (const r of Object.values(pcand)) if (!items.some((i) => i.id === r.case)) others.push([join(gdir(loop), 'judge.jsonl'), r]);
    for (const [f, r0] of others) { const { candidate: _c, ...r } = r0; appendFileSync(f, JSON.stringify({ ...r, revised: name }) + '\n'); }
  }
  return res;
}

// The brief a grader agent works from: the rubric, then every pair, then the
// exact output it must append. Texts are read from the batch's own files.
// swap: present every pair with its sides exchanged (the second-order vote).
// candidate: write to candidates/<name>.jsonl instead (for the gate).
export function gradePrompt(loop, batch, rubric, { brief = null, swap = false, candidate = null, extra = null } = {}) {
  if (swap && candidate) throw new SpecError('a gate candidate is graded with sides as shown; run the swapped vote separately');
  const b = batchOf(loop, batch);
  const text = (side) => readFileSync(side.file, 'utf8');
  const L = [
    `You are grading blind pairs for "${loop.name}". For each pair, read both sides, check each against the rubric, and pick the better one: left, right, or tie.`,
    'Neither side is labelled; do not guess which made which. Judge only what is on the page. Do not prefer a side for being longer.',
    'For every rubric line that applies to a pair, note yes (good), no (a problem) or n/a for each side, with the exact words or spot as evidence. Skip lines that clearly do not apply.',
    'Errors outweigh taste: a side with a real error loses to one without, unless both have one.',
    ...(extra ? ['', extra.trim()] : []),
    '',
    `## Rubric (${rubric.domain})`,
    ...rubric.criteria.map((c) => `- ${c.id} [${c.kind}]: ${c.says}`),
    '',
    '## Pairs',
  ];
  for (const p of b.pairs) {
    const caseBrief = brief ? brief(p.case) : null;
    const [a, z] = swap ? [p.right, p.left] : [p.left, p.right];
    L.push('', `### ${p.pair} (case ${p.case})`, ...(caseBrief ? ['Brief:', caseBrief.trim()] : []), 'LEFT:', text(a).trim(), 'RIGHT:', text(z).trim());
  }
  const fixed = [swap ? '"voter":"claude","swapped":true' : null, candidate ? `"candidate":"${candidate}"` : null].filter(Boolean).join(',');
  L.push('', '## Output',
    `Append one JSON line per pair to ${candidate ? join(b.dir, 'candidates', `${candidate}.jsonl`) + ' (create the folder if missing)' : join(b.dir, 'judge.jsonl')}, exactly:`,
    `{"pair":"<id>","pick":"left|right|tie","why":"one sentence","notes":[{"side":"left|right","criterion":"<rubric id>","verdict":"yes|no|n/a","evidence":"<quote or spot>"}]${fixed ? ',' + fixed : ''}}`,
    'left and right mean the sides as shown above. Use only rubric ids from the list. Do not edit any other file.');
  return L.join('\n');
}

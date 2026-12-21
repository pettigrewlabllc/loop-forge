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
import { readFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as YAML from '../vendor/yaml.mjs';
import { SpecError } from './spec.mjs';
import { listBatches, loadLabels, examCases } from './loops.mjs';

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

// The grader's read of one pair, only once the owner has picked it.
export function judgeFor(loop, batch, pair, rubric = null) {
  const b = batchOf(loop, batch);
  if (!b.picks.some((p) => p.pair === pair)) throw new SpecError('pick first: the grader stays hidden until you have chosen');
  const row = rows(join(b.dir, 'judge.jsonl')).filter((r) => r.pair === pair).at(-1) ?? null;
  if (!row) return null;
  const owner = b.picks.filter((p) => p.pair === pair).at(-1).pick;
  const lines = rubric ? Object.fromEntries(rubric.criteria.map((c) => [c.id, c])) : {};
  const corrected = rows(join(b.dir, 'corrections.jsonl')).filter((c) => c.pair === pair);
  return {
    pair, pick: row.pick, owner, agrees: row.pick === owner, why: row.why ?? null,
    notes: (row.notes ?? []).map((n, i) => ({ ...n, i, says: lines[n.criterion]?.says ?? n.criterion, kind: lines[n.criterion]?.kind ?? null, corrected: corrected.find((c) => c.note === i)?.right ?? null })),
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
  for (const sp of ['train', 'holdout']) { const l = loadLabels(loop, sp)[id]; if (l) return l.expect; }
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
  const owner = labelOf(loop, id);
  if (!owner) throw new SpecError('answer first: the grader stays hidden until you have');
  const row = rows(join(gdir(loop), 'judge.jsonl')).filter((r) => r.case === id).at(-1) ?? null;
  if (!row) return null;
  const lines = rubric ? Object.fromEntries(rubric.criteria.map((c) => [c.id, c])) : {};
  const corrected = rows(join(gdir(loop), 'corrections.jsonl')).filter((c) => c.case === id);
  return {
    case: id, verdict: row.verdict, owner, agrees: row.verdict === owner, why: row.why ?? null,
    notes: (row.notes ?? []).map((n, i) => ({ ...n, i, says: lines[n.criterion]?.says ?? n.criterion, kind: lines[n.criterion]?.kind ?? null, corrected: corrected.find((c) => c.note === i)?.right ?? null })),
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
// once and answers every question about it. pages: [{ id, url, shot, full }].
export function gradePagesPrompt(loops, rubric, pages) {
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
    ...pages.map((p) => `- ${p.id}${p.url ? ` (${p.url})` : ''}: first phone screen ${p.shot ?? 'missing'}`
      + (p.tiles?.length ? `; whole page top to bottom in ${p.tiles.length} phone-height slices (each overlaps the next by about 80px): ${p.tiles.join(', ')}` : p.full ? `; whole page ${p.full} (one tall image; it will shrink when read, so judge fine spacing with care)` : '')),
    '',
    '## Output',
    'For each question, append one JSON line per page to that question\'s file:',
    ...loops.map((l) => `- ${l.name}: ${join(gdir(l), 'judge.jsonl')}`),
    '{"case":"<page id>","verdict":"pass|fail","why":"one sentence","notes":[{"criterion":"<rubric id>","verdict":"yes|no|n/a","evidence":"<where on the page>"}]}',
    'Use only rubric ids from the list. Create the folder if missing. Do not edit any other file.',
  ];
  return L.join('\n');
}

// Agreement on picks, and the rubric lines the owner corrected most.
export function gradeReport(loop) {
  let compared = 0, agree = 0;
  const wrong = {};
  let missed = 0;
  for (const b of listBatches(loop)) {
    const owner = Object.fromEntries(b.picks.map((p) => [p.pair, p.pick]));
    const judge = rows(join(b.dir, 'judge.jsonl'));
    const last = Object.fromEntries(judge.map((r) => [r.pair, r]));
    for (const [pair, r] of Object.entries(last)) if (owner[pair]) { compared++; if (owner[pair] === r.pick) agree++; }
    for (const c of rows(join(b.dir, 'corrections.jsonl'))) {
      if (c.note === null) { missed++; continue; }
      const n = last[c.pair]?.notes?.[c.note];
      if (n) wrong[n.criterion] = (wrong[n.criterion] ?? 0) + 1;
    }
  }
  // Page mode: the grader's verdict against the owner's label for each page.
  const pageRows = Object.fromEntries(rows(join(gdir(loop), 'judge.jsonl')).map((r) => [r.case, r]));
  for (const [id, r] of Object.entries(pageRows)) { const o = labelOf(loop, id); if (o) { compared++; if (o === r.verdict) agree++; } }
  for (const c of rows(join(gdir(loop), 'corrections.jsonl'))) {
    if (c.note === null) { missed++; continue; }
    const n = pageRows[c.case]?.notes?.[c.note];
    if (n) wrong[n.criterion] = (wrong[n.criterion] ?? 0) + 1;
  }
  return { compared, agree, agreement: compared ? agree / compared : null, trusted: compared >= 10 && agree / compared >= 0.8, wrong: Object.entries(wrong).sort((a, b) => b[1] - a[1]).map(([criterion, n]) => ({ criterion, n })), missed };
}

// The brief a grader agent works from: the rubric, then every pair, then the
// exact output it must append. Texts are read from the batch's own files.
export function gradePrompt(loop, batch, rubric, { brief = null } = {}) {
  const b = batchOf(loop, batch);
  const text = (side) => readFileSync(side.file, 'utf8');
  const L = [
    `You are grading blind pairs for "${loop.name}". For each pair, read both sides, check each against the rubric, and pick the better one: left, right, or tie.`,
    'Neither side is labelled; do not guess which made which. Judge only what is on the page.',
    'For every rubric line that applies to a pair, note yes (good), no (a problem) or n/a for each side, with the exact words or spot as evidence. Skip lines that clearly do not apply.',
    'Errors outweigh taste: a side with a real error loses to one without, unless both have one.',
    '',
    `## Rubric (${rubric.domain})`,
    ...rubric.criteria.map((c) => `- ${c.id} [${c.kind}]: ${c.says}`),
    '',
    '## Pairs',
  ];
  for (const p of b.pairs) {
    const caseBrief = brief ? brief(p.case) : null;
    L.push('', `### ${p.pair} (case ${p.case})`, ...(caseBrief ? ['Brief:', caseBrief.trim()] : []), 'LEFT:', text(p.left).trim(), 'RIGHT:', text(p.right).trim());
  }
  L.push('', '## Output',
    `Append one JSON line per pair to ${join(b.dir, 'judge.jsonl')}, exactly:`,
    '{"pair":"<id>","pick":"left|right|tie","why":"one sentence","notes":[{"side":"left|right","criterion":"<rubric id>","verdict":"yes|no|n/a","evidence":"<quote or spot>"}]}',
    'Use only rubric ids from the list. Do not edit any other file.');
  return L.join('\n');
}

// The exit gate: merges executable checks with the judge's rubric rulings.
// A rubric criterion the judge did not rule on is a failure, never a silent pass.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, basename } from 'node:path';
import * as YAML from '../vendor/yaml.mjs';
import { loadCriteria, candidatesPath, topoOrder, INTEGRATION, contextHash, isRival } from './spec.mjs';
import { runChecks } from './checks.mjs';

// Quoted spans in a judge's evidence line: "..." or “...”, at least 8 characters.
export function quotes(evidence = '') {
  return [...String(evidence).matchAll(/["\u201c]([^"\u201c\u201d]{8,}?)["\u201d]/g)].map((m) => m[1]);
}

// Compare text with quote marks and whitespace flattened, so a judge quoting
// 'fix soon' still matches "fix soon" in the output.
function flat(s) {
  return String(s).replace(/["'\u2018\u2019\u201c\u201d]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

// A judge flip: this round's judge fails a rule the previous round passed, and every
// part of this output the judge quotes was already in the previous output. Nothing the
// ruling points at changed, so the earlier pass stands. The flip is logged with the
// judge's reason, and a rule that keeps flipping is flagged for rewording.
function flipOf(c, ruling, version, prev) {
  if (!prev?.verdict || ruling.pass !== false) return null;
  if (prev.verdict.rubric_version !== version) return null;
  const before = prev.verdict.results?.find((r) => r.id === c.id && r.kind === 'rubric' && !r.skipped);
  if (!before?.pass) return null;
  const now = flat(prev.currentText);
  const then = flat(prev.text);
  const inOutput = quotes(ruling.evidence).map(flat).filter((q) => now.includes(q));
  if (inOutput.length === 0 || !inOutput.every((q) => then.includes(q))) return null;
  return { criterion: c.id, round: prev.round, kept_from_round: prev.verdict.round, judge_said: ruling.evidence ?? '' };
}

// judge === null means a checks-only verdict (the round never reached the judge).
// prev = { verdict, text }: the previous round's verdict and output, for flip detection.
export function gate(spec, nodeId, { outputFile, judge, round = 1, carry = null, prev = null }) {
  const node = nodeId === INTEGRATION ? spec.integration : spec.nodes[nodeId];
  if (!node) throw new Error(`unknown node ${nodeId}`);
  const criteria = loadCriteria(spec, node.type);
  const text = readFileSync(outputFile, 'utf8');
  const checks = runChecks(criteria, text, { file: outputFile });

  const rulings = new Map((judge?.criteria ?? []).map((r) => [r.id, r]));
  const flips = [];
  const prevCtx = prev ? { ...prev, round, currentText: text } : null;
  const rubric = criteria.criteria
    .filter((c) => c.kind === 'rubric')
    .map((c) => {
      if (judge === null) {
        // Script checks failed first, so nobody judged this round. If an earlier round was
        // judged, carry its ruling so the ledger still learns from it; otherwise skip.
        const prev = carry?.results?.find((r) => r.id === c.id && r.kind === 'rubric' && !r.skipped);
        if (prev) return { id: c.id, kind: 'rubric', pass: prev.pass, carried_from_round: carry.round, evidence: prev.evidence };
        return { id: c.id, kind: 'rubric', pass: false, skipped: true, evidence: 'not judged: script checks failed first' };
      }
      const r = rulings.get(c.id);
      if (!r || typeof r.pass !== 'boolean') {
        return { id: c.id, kind: 'rubric', pass: false, evidence: 'judge gave no ruling on this criterion' };
      }
      const flip = flipOf(c, r, criteria.version, prevCtx);
      if (flip) {
        flips.push(flip);
        return { id: c.id, kind: 'rubric', pass: true, kept_from_round: flip.kept_from_round, evidence: `kept: unchanged text the judge passed in round ${flip.kept_from_round}`, ...(r.owner ? { owner: r.owner } : {}) };
      }
      return { id: c.id, kind: 'rubric', pass: r.pass, evidence: r.evidence ?? '', ...(r.owner ? { owner: r.owner } : {}) };
    });

  const unknown = [...rulings.keys()].filter((id) => !criteria.criteria.some((c) => c.id === id));
  // A confirmed finding the judge marked blocking fails this round even though no
  // written criterion covers it yet: the adversary can stop a node, not just comment.
  const blocking = (judge?.confirmed_findings ?? [])
    .filter((f) => f.block === true)
    .map((f) => ({ id: `finding:${f.proposed_criterion?.id ?? 'unnamed'}`, kind: 'adversary', pass: false, evidence: f.evidence ?? f.title ?? '', ...(f.owner ? { owner: f.owner } : {}) }));
  const results = [...checks, ...rubric, ...blocking];
  const verdict = {
    task: spec.task,
    node: nodeId,
    type: node.type,
    rubric_version: criteria.version,
    round,
    output_name: basename(outputFile),
    context_hash: contextHash(spec),
    pass: results.every((r) => r.pass),
    results,
    flips: [...(prev?.verdict?.flips ?? []), ...flips],
    ignored_rulings: unknown,
    confirmed_findings: judge?.confirmed_findings ?? [],
  };
  if (nodeId === INTEGRATION) Object.assign(verdict, routeIntegration(spec, results));
  return verdict;
}

// Every step that builds on any of `ids`, directly or through another step.
export function descendants(spec, ids) {
  const out = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, n] of Object.entries(spec.nodes)) {
      if (!out.has(id) && (n.needs ?? []).some((d) => out.has(d))) { out.add(id); grew = true; }
    }
  }
  return out;
}

// An integration failure names the step whose text is wrong (its owner). That step
// reruns with the finding, and every step built on it reruns because its input changed.
// A failure with no valid owner can't be routed: say so rather than guess.
export function routeIntegration(spec, results) {
  const failed = results.filter((r) => !r.pass);
  const owners = new Set();
  const unrouted = [];
  for (const r of failed) {
    if (r.kind === 'check') { unrouted.push(r.id); continue; }
    if (r.owner && spec.nodes[r.owner] && !isRival(spec, r.owner)) owners.add(r.owner);
    else unrouted.push(r.id);
  }
  const order = topoOrder(spec);
  const rerun = descendants(spec, [...owners]);
  return {
    reopen: order.filter((id) => owners.has(id)),
    rerun: order.filter((id) => rerun.has(id)),
    unrouted,
  };
}

// Adversary findings the judge confirmed become candidate criteria for the node type.
// They are not enforced until a human promotes them.
export function addCandidates(spec, type, findings, { source }) {
  const p = candidatesPath(spec, type);
  const doc = existsSync(p) ? YAML.parse(readFileSync(p, 'utf8')) ?? {} : {};
  doc.type = type;
  doc.candidates = doc.candidates ?? [];
  const added = [];
  for (const f of findings) {
    const c = f.proposed_criterion;
    if (!c?.id || !c?.text) continue;
    const existing = doc.candidates.find((x) => x.id === c.id);
    if (existing) {
      existing.seen = (existing.seen ?? 1) + 1;
      existing.sources = [...new Set([...(existing.sources ?? []), source])];
      continue;
    }
    doc.candidates.push({ id: c.id, kind: 'rubric', text: c.text, why: f.evidence ?? f.title ?? '', seen: 1, sources: [source] });
    added.push(c.id);
  }
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, YAML.stringify(doc));
  return added;
}

// Promote one or more candidates in a single decision: one version bump, one changelog line.
export function promote(spec, type, candidateIds, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const ids = Array.isArray(candidateIds) ? candidateIds : [candidateIds];
  const cp = candidatesPath(spec, type);
  if (!existsSync(cp)) throw new Error(`no candidates for ${type}`);
  const cdoc = YAML.parse(readFileSync(cp, 'utf8'));
  const crit = loadCriteria(spec, type);
  const moved = [];
  for (const id of ids) {
    const idx = (cdoc.candidates ?? []).findIndex((c) => c.id === id);
    if (idx < 0) throw new Error(`no candidate ${id} for ${type}`);
    if (crit.criteria.some((c) => c.id === id)) throw new Error(`criterion ${id} already exists`);
    const [cand] = cdoc.candidates.splice(idx, 1);
    crit.criteria.push({ id: cand.id, kind: 'rubric', text: cand.text, added: today, origin: 'adversary', why: cand.why });
    moved.push(`${cand.id} (seen ${cand.seen ?? 1}x)`);
  }
  crit.version += 1;
  crit.changelog = [...(crit.changelog ?? []), `v${crit.version} ${today}: added ${moved.join(', ')} from adversary findings`];
  writeFileSync(`${spec.criteria_dir}/${type}.yaml`, YAML.stringify(crit));
  writeFileSync(cp, YAML.stringify(cdoc));
  return crit.version;
}

// Nodes whose latest verdict was made against different task facts than the spec has
// now (or that predate the fingerprint). verdicts: { nodeId: latest verdict | null }.
export function staleNodes(spec, verdicts) {
  const now = contextHash(spec);
  return topoOrder(spec).filter((id) => verdicts[id] && verdicts[id].context_hash !== now);
}

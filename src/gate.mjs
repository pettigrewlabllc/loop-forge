// The exit gate: merges executable checks with the judge's rubric rulings.
// A rubric criterion the judge did not rule on is a failure, never a silent pass.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import * as YAML from '../vendor/yaml.mjs';
import { loadCriteria, candidatesPath } from './spec.mjs';
import { runChecks } from './checks.mjs';

// judge === null means a checks-only verdict (the round never reached the judge).
export function gate(spec, nodeId, { outputFile, judge, round = 1, carry = null }) {
  const node = spec.nodes[nodeId];
  if (!node) throw new Error(`unknown node ${nodeId}`);
  const criteria = loadCriteria(spec, node.type);
  const text = readFileSync(outputFile, 'utf8');
  const checks = runChecks(criteria, text, { file: outputFile });

  const rulings = new Map((judge?.criteria ?? []).map((r) => [r.id, r]));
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
      return { id: c.id, kind: 'rubric', pass: r.pass, evidence: r.evidence ?? '' };
    });

  const unknown = [...rulings.keys()].filter((id) => !criteria.criteria.some((c) => c.id === id));
  // A confirmed finding the judge marked blocking fails this round even though no
  // written criterion covers it yet: the adversary can stop a node, not just comment.
  const blocking = (judge?.confirmed_findings ?? [])
    .filter((f) => f.block === true)
    .map((f) => ({ id: `finding:${f.proposed_criterion?.id ?? 'unnamed'}`, kind: 'adversary', pass: false, evidence: f.evidence ?? f.title ?? '' }));
  const results = [...checks, ...rubric, ...blocking];
  return {
    task: spec.task,
    node: nodeId,
    type: node.type,
    rubric_version: criteria.version,
    round,
    pass: results.every((r) => r.pass),
    results,
    ignored_rulings: unknown,
    confirmed_findings: judge?.confirmed_findings ?? [],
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

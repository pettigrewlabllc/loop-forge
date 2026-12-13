// The criteria ledger: one line per criterion per finished node run.
// The band rule reads it and proposes which criteria to tighten, loosen or keep.
import { appendFileSync, readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function record(spec, verdict, { runId, ts = new Date().toISOString() }) {
  mkdirSync(spec.ledger_dir, { recursive: true });
  const file = join(spec.ledger_dir, `${verdict.type}.jsonl`);
  const lines = verdict.results.filter((r) => r.kind !== 'adversary' && !r.skipped).map((r) =>
    JSON.stringify({ ts, task: verdict.task, run: runId, node: verdict.node, version: verdict.rubric_version, rounds: verdict.round, criterion: r.id, pass: r.pass }),
  );
  appendFileSync(file, lines.join('\n') + '\n');
  return { file, count: lines.length };
}

export function readLedger(ledgerDir) {
  if (!existsSync(ledgerDir)) return [];
  const rows = [];
  for (const f of readdirSync(ledgerDir).filter((f) => f.endsWith('.jsonl')).sort()) {
    const type = f.replace(/\.jsonl$/, '');
    for (const line of readFileSync(join(ledgerDir, f), 'utf8').split('\n')) {
      if (line.trim()) rows.push({ type, ...JSON.parse(line) });
    }
  }
  return rows;
}

// POET's minimal criterion, applied to exit criteria: a criterion is useful while it
// discriminates. Always passing -> tighten it. Almost never passing -> loosen or split it.
export const BAND_DEFAULTS = { window: 10, min: 5, high: 0.95, low: 0.1 };

export function band(rows, opts = {}) {
  const { window, min, high, low } = { ...BAND_DEFAULTS, ...opts };
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.type}\u0000${r.criterion}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const out = [];
  for (const [key, all] of groups) {
    const [type, criterion] = key.split('\u0000');
    const recent = all.slice(-window);
    const passes = recent.filter((r) => r.pass).length;
    const rate = recent.length ? passes / recent.length : 0;
    let action = 'keep';
    let reason = `passes ${passes}/${recent.length}: still discriminating`;
    if (recent.length < min) {
      action = 'wait';
      reason = `only ${recent.length} run${recent.length === 1 ? "" : "s"} (need ${min})`;
    } else if (rate >= high) {
      action = 'tighten';
      reason = `passes ${passes}/${recent.length}: no longer tells good from great`;
    } else if (rate <= low) {
      action = 'loosen-or-split';
      reason = `passes ${passes}/${recent.length}: blocks almost everything`;
    }
    out.push({ type, criterion, runs: recent.length, rate: +rate.toFixed(2), action, reason });
  }
  return out.sort((a, b) => a.type.localeCompare(b.type) || a.criterion.localeCompare(b.criterion));
}

export function bandMarkdown(rows) {
  const lines = ['| type | criterion | runs | pass rate | action | why |', '|---|---|---|---|---|---|'];
  for (const r of rows) lines.push(`| ${r.type} | ${r.criterion} | ${r.runs} | ${r.rate} | **${r.action}** | ${r.reason} |`);
  return lines.join('\n');
}

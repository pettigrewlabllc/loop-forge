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
  // Judge flips get their own rows: they don't count toward a rule's pass rate,
  // but a rule the judge keeps ruling both ways on is too vague to trust.
  for (const fl of verdict.flips ?? []) {
    lines.push(JSON.stringify({ ts, task: verdict.task, run: runId, node: verdict.node, version: verdict.rubric_version, round: fl.round, criterion: fl.criterion, flip: true }));
  }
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
export const BAND_DEFAULTS = { window: 10, min: 5, high: 0.95, low: 0.1, flips: 2 };

export function band(rows, opts = {}) {
  const { window, min, high, low, flips: flipLimit } = { ...BAND_DEFAULTS, ...opts };
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.type}\u0000${r.criterion}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const out = [];
  for (const [key, all] of groups) {
    const [type, criterion] = key.split('\u0000');
    const flipCount = all.filter((r) => r.flip).length;
    const recent = all.filter((r) => !r.flip).slice(-window);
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
    // A rule the judge rules both ways on can't be tightened or trusted until it's
    // reworded, so this outranks every other proposal, including wait.
    if (flipCount >= flipLimit) {
      action = 'reword';
      reason = `judge ruled both ways on unchanged text ${flipCount} times: too vague to rule on consistently`;
    } else if (flipCount > 0) {
      reason += `; judge flipped on it once`;
    }
    out.push({ type, criterion, runs: recent.length, rate: +rate.toFixed(2), flips: flipCount, action, reason });
  }
  return out.sort((a, b) => a.type.localeCompare(b.type) || a.criterion.localeCompare(b.criterion));
}

export function bandMarkdown(rows) {
  const lines = ['| type | criterion | runs | pass rate | flips | action | why |', '|---|---|---|---|---|---|---|'];
  for (const r of rows) lines.push(`| ${r.type} | ${r.criterion} | ${r.runs} | ${r.rate} | ${r.flips} | **${r.action}** | ${r.reason} |`);
  return lines.join('\n');
}

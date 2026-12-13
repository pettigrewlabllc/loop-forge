// Questions for the owner: every GAP line the steps wrote, merged across steps,
// ranked by how many steps it blocks. These are the facts no model can supply.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { topoOrder, isRival } from './spec.mjs';

const STOP = new Set('a an and are as at be by for from how if in is it its of on or the this to what when whether which who with'.split(' '));

export function latestRound(runDir, id) {
  const dir = join(runDir, id);
  if (!existsSync(dir)) return null;
  const rounds = readdirSync(dir).map((d) => /^round-(\d+)$/.exec(d)).filter(Boolean).map((m) => Number(m[1]));
  return rounds.length ? join(dir, `round-${Math.max(...rounds)}`) : null;
}

// "GAP: Business hours. With it, X." -> { ask: 'Business hours', unlocks: 'X' }
export function parseGaps(text) {
  return text.split('\n').map((l) => /^\s*GAP:\s*(.+)$/i.exec(l)).filter(Boolean).map((m) => {
    // The ask ends at the "." or "?" before "With it"; a question keeps its "?".
    const [ask, ...rest] = m[1].split(/(?<=\?)\s+(?=With (?:it|them|a number|that),?)|\.\s+(?=With (?:it|them|a number|that),?)/i);
    return { ask: ask.replace(/\.$/, '').trim(), unlocks: rest.join('. ').replace(/^With (?:it|them|a number|that),?\s*/i, '').trim() };
  });
}

const words = (s) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)));
export function similar(a, b) {
  const A = words(a), B = words(b);
  const inter = [...A].filter((w) => B.has(w)).length;
  return inter / Math.min(A.size, B.size) >= 0.6;
}

export function questions(spec, runDir) {
  const merged = [];
  for (const id of topoOrder(spec)) {
    const r = latestRound(runDir, id);
    const f = r && join(r, 'gaps.md');
    if (!f || !existsSync(f)) continue;
    for (const g of parseGaps(readFileSync(f, 'utf8'))) {
      // One step's own list was already split by its writer, so two of its lines never
      // merge with each other; a match only counts across steps.
      const hit = merged.find((q) => !q.steps.includes(id) && similar(q.ask, g.ask));
      if (hit) { if (!hit.steps.includes(id)) hit.steps.push(id); if (g.unlocks) hit.unlocks.push({ step: id, text: g.unlocks }); }
      else merged.push({ ask: g.ask, steps: [id], unlocks: g.unlocks ? [{ step: id, text: g.unlocks }] : [] });
    }
  }
  // A question only a rival raised blocks nothing on the page yet: it's a line we could
  // add if the answer is yes. Those go after the questions the page already needs.
  for (const q of merged) q.rival_only = q.steps.every((id) => isRival(spec, id));
  return merged.sort((a, b) => (a.rival_only - b.rival_only) || (b.steps.length - a.steps.length));
}

export function questionsMarkdown(qs) {
  const needed = qs.filter((q) => !q.rival_only);
  const rival = qs.filter((q) => q.rival_only);
  const out = ['# Questions for the owner', '', `${qs.length} things only the business can answer, most-blocking first.`, ''];
  let n = 0;
  for (const q of needed) {
    out.push(`${++n}. **${q.ask}** (blocks ${q.steps.join(', ')})`);
    for (const u of q.unlocks) out.push(`   - ${u.step}: ${u.text}`);
  }
  if (rival.length) {
    out.push('', '## Lines a competitor would use', '', 'A competitor would say these without checking. If the answer is yes, the page can say them too.', '');
    for (const q of rival) {
      out.push(`${++n}. **${q.ask}**`);
      for (const u of q.unlocks) out.push(`   - ${u.text}`);
    }
  }
  return out.join('\n') + '\n';
}

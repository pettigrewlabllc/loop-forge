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

// "GAP: Business hours. With it, X." -> { ask: 'Business hours', unlocks: 'X', answers: [] }
// A trailing "[answers: upsell, pressure]" names the reader's fears or beliefs the line speaks to.
export function parseGaps(text) {
  return text.split('\n').map((l) => /^\s*GAP:\s*(.+)$/i.exec(l)).filter(Boolean).map((m) => {
    const tag = /\s*\[answers:\s*([^\]]*)\]\s*$/i.exec(m[1]);
    const answers = tag ? tag[1].split(',').map((a) => a.trim().toLowerCase()).filter((a) => a && a !== 'none') : [];
    if (tag) m[1] = m[1].slice(0, tag.index);
    // The ask ends at the "." or "?" before "With it"; a question keeps its "?".
    const [ask, ...rest] = m[1].split(/(?<=\?)\s+(?=With (?:it|them|a number|that),?)|\.\s+(?=With (?:it|them|a number|that),?)/i);
    return { ask: ask.replace(/\.$/, '').trim(), unlocks: rest.join('. ').replace(/^With (?:it|them|a number|that),?\s*/i, '').trim(), answers };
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
    // A step's gaps sit beside its final output; runs from before the reshape kept
    // them in the last round's folder.
    const r = latestRound(runDir, id);
    const f = existsSync(join(runDir, id, 'gaps.md')) ? join(runDir, id, 'gaps.md') : r && join(r, 'gaps.md');
    if (!f || !existsSync(f)) continue;
    for (const g of parseGaps(readFileSync(f, 'utf8'))) {
      // One step's own list was already split by its writer, so two of its lines never
      // merge with each other; a match only counts across steps.
      const hit = merged.find((q) => !q.steps.includes(id) && similar(q.ask, g.ask));
      if (hit) { if (!hit.steps.includes(id)) hit.steps.push(id); if (g.unlocks) hit.unlocks.push({ step: id, text: g.unlocks }); for (const a of g.answers) if (!hit.answers.includes(a)) hit.answers.push(a); }
      else merged.push({ ask: g.ask, steps: [id], unlocks: g.unlocks ? [{ step: id, text: g.unlocks }] : [], answers: [...g.answers] });
    }
  }
  // A question only a rival raised blocks nothing on the page yet: it's a line we could
  // add if the answer is yes. Those go after the questions the page already needs.
  for (const q of merged) q.rival_only = q.steps.every((id) => isRival(spec, id));
  // Page questions rank by steps blocked. Rival questions rank by how many of the
  // reader's fears and beliefs they answer: that's what makes a line worth asking for.
  const needed = merged.filter((q) => !q.rival_only).sort((a, b) => b.steps.length - a.steps.length);
  return [...needed, ...coverFirst(merged.filter((q) => q.rival_only))];
}

// Order rival questions so the top few cover as many different fears as possible:
// each pick answers the most fears the picks above it haven't. Eight questions that
// all answer "scam" shouldn't fill the top five. Ties keep the order they were written.
export function coverFirst(qs) {
  const left = [...qs];
  const covered = new Set();
  const out = [];
  while (left.length) {
    let best = 0;
    const score = (q) => [q.answers.filter((a) => !covered.has(a)).length, q.answers.length];
    for (let i = 1; i < left.length; i++) {
      const [n, t] = score(left[i]); const [bn, bt] = score(left[best]);
      if (n > bn || (n === bn && t > bt)) best = i;
    }
    const [q] = left.splice(best, 1);
    q.answers.forEach((a) => covered.add(a));
    out.push(q);
  }
  return out;
}

export function questionsMarkdown(qs, { top = 5 } = {}) {
  const needed = qs.filter((q) => !q.rival_only);
  const rival = qs.filter((q) => q.rival_only);
  const out = ['# Questions for the owner', '', `${qs.length} things only the owner of the facts can answer, most-blocking first.`, ''];
  let n = 0;
  for (const q of needed) {
    out.push(`${++n}. **${q.ask}** (blocks ${q.steps.join(', ')})`);
    for (const u of q.unlocks) out.push(`   - ${u.step}: ${u.text}`);
  }
  if (rival.length) {
    const shown = top === Infinity ? rival : rival.slice(0, top);
    out.push('', '## Lines a competitor would use', '', 'A competitor would say these without checking. If the answer is yes, the page can say them too. Ranked so the first few cover as many of the reader\'s fears as they can.', '');
    for (const q of shown) {
      out.push(`${++n}. **${q.ask}**${q.answers.length ? ` (answers: ${q.answers.join(', ')})` : ''}`);
      for (const u of q.unlocks) out.push(`   - ${u.text}`);
    }
    const rest = rival.slice(shown.length);
    if (rest.length) {
      out.push('', `${rest.length} more, lower ranked (\`--top all\` shows the lines they unlock):`, '');
      for (const q of rest) out.push(`${++n}. ${q.ask}`);
    }
  }
  return out.join('\n') + '\n';
}

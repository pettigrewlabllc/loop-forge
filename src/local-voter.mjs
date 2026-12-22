// A second vote from a different model family, run locally through Ollama, so
// the grader isn't only Claude judging (judges favour their own family's
// writing: +10 to +25 points in LLM-as-judge). It casts a vote only: pick or
// verdict plus one sentence, no rubric notes. Pairs are asked in both orders.
// Works offline; nothing leaves the laptop.
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { listBatches, examCases } from './loops.mjs';

const OLLAMA = process.env.OLLAMA_HOST ?? 'http://127.0.0.1:11434';

async function ask(model, messages, schema, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`${OLLAMA}/api/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages, format: schema, stream: false, think: false, options: { temperature: 0 } }),
  });
  if (!r.ok) throw new Error(`ollama ${model}: HTTP ${r.status}`);
  const j = await r.json();
  return JSON.parse(j.message.content);
}

const rubricText = (rubric) => rubric.criteria.map((c) => `- [${c.kind}] ${c.says}`).join('\n');
const PAIR_SCHEMA = { type: 'object', properties: { pick: { type: 'string', enum: ['left', 'right', 'tie'] }, why: { type: 'string' } }, required: ['pick', 'why'] };
const PAGE_SCHEMA = { type: 'object', properties: { verdict: { type: 'string', enum: ['pass', 'fail'] }, why: { type: 'string' } }, required: ['verdict', 'why'] };

// Every pair in a batch, both orders. Rows are written in the terms the model
// saw (swapped: true when the sides were exchanged); the grader flips them back.
export async function votePairs(loop, batch, rubric, { model, brief = null, fetchImpl, log = () => {} } = {}) {
  const b = listBatches(loop).find((x) => x.batch === batch);
  if (!b) throw new Error(`no batch ${batch}`);
  const out = [];
  for (const p of b.pairs) {
    const caseBrief = brief ? brief(p.case) : null;
    for (const swapped of [false, true]) {
      const [a, z] = swapped ? [p.right, p.left] : [p.left, p.right];
      const content = [
        'Two pieces of writing for the same task. Pick the better one, or tie. Errors (made-up facts, broken limits, unclear actions) outweigh taste. Do not prefer a side for being longer.',
        caseBrief ? `Task brief:\n${caseBrief.trim()}` : '',
        `Things to check (yes is good):\n${rubricText(rubric)}`,
        `LEFT:\n${readFileSync(a.file, 'utf8').trim()}`,
        `RIGHT:\n${readFileSync(z.file, 'utf8').trim()}`,
        'Answer as JSON: {"pick": "left|right|tie", "why": "one sentence"}',
      ].filter(Boolean).join('\n\n');
      const v = await ask(model, [{ role: 'user', content }], PAIR_SCHEMA, { fetchImpl });
      const row = { pair: p.pair, pick: v.pick, why: v.why, voter: `ollama:${model}`, swapped, at: new Date().toISOString() };
      appendFileSync(join(b.dir, 'judge.jsonl'), JSON.stringify(row) + '\n');
      out.push(row); log(`${p.pair}${swapped ? ' swapped' : ''}: ${v.pick}`);
    }
  }
  return out;
}

// Pick at most n images spread over the page: the first screen, then slices
// evenly from top to bottom. A 7B vision model can't hold fifty.
export function sampleImages(page, n = 6) {
  const tiles = page.tiles ?? [];
  if (tiles.length <= n - 1) return [page.shot, ...tiles].filter(Boolean);
  const pick = Array.from({ length: n - 1 }, (_, i) => tiles[Math.round((i * (tiles.length - 1)) / (n - 2))]);
  return [page.shot, ...new Set(pick)].filter(Boolean);
}

// Each page against each page loop's question, with a vision model.
export async function votePages(loops, rubric, pages, { model, images = 6, fetchImpl, log = () => {} } = {}) {
  const out = [];
  for (const page of pages) {
    const imgs = sampleImages(page, images).map((f) => readFileSync(f).toString('base64'));
    for (const l of loops) {
      if (!examCases(l).includes(page.id)) continue;
      const content = [
        `Screenshots of one web page on a phone: the first screen, then parts of the page from top to bottom.`,
        `Question: ${l.question ?? l.purpose}`,
        `Things to check (yes is good):\n${rubricText(rubric)}`,
        'Answer pass (yes) or fail (no) as JSON: {"verdict": "pass|fail", "why": "one sentence"}',
      ].join('\n\n');
      const v = await ask(model, [{ role: 'user', content, images: imgs }], PAGE_SCHEMA, { fetchImpl });
      const row = { case: page.id, verdict: v.verdict, why: v.why, voter: `ollama:${model}`, images: imgs.length, at: new Date().toISOString() };
      mkdirSync(join(l.root, 'grader'), { recursive: true });
      appendFileSync(join(l.root, 'grader', 'judge.jsonl'), JSON.stringify(row) + '\n');
      out.push({ loop: l.name, ...row }); log(`${page.id} ${l.name}: ${v.verdict}`);
    }
  }
  return out;
}

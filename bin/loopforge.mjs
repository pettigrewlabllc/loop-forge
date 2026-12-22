#!/usr/bin/env node
// loopforge CLI. Every command is deterministic: the model work happens in the
// skill's subagents, and this tool only plans, runs the script checks, assembles
// the page and gathers the questions for the owner.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { loadSpec, loadCriteria, SpecError, pageNodes, builtNodes, contextHash, INTEGRATION } from '../src/spec.mjs';
import { runChecks } from '../src/checks.mjs';
import { plan } from '../src/readiness.mjs';
import { questions, questionsMarkdown } from '../src/questions.mjs';
import * as L from '../src/loops.mjs';

const USAGE = `loopforge <command> [args]

  validate <task.yaml>                         check the spec and every criteria file it uses
  plan <task.yaml> [--json]                    node order + readiness; exit 2 if anything must be acquired
  new-run <task.yaml> [--loops <root>]                          create a run folder, print its path
  criteria <task.yaml> <node> [--json]         print the node's notes and limits (for the writer and reviewer)
  check <task.yaml> <node> <output-file>       run executable criteria only; exit 1 on any fail
  questions <task.yaml> <run-dir> [--out f.md] [--json] [--top N|all]
                                               merge every step's GAP lines into questions for the owner
  assemble <task.yaml> <run-dir> [--out page.md]
                                               join every page step's final.md (in plan order) for the integration review

Loops (a loop is a folder with contract.yaml, exam/, champion/, steer.md, decisions.md):
  loop-new <dir> [--kind script|checked|judgment] [--purpose "..."] [--catalog c.json] [--force]
                                               scaffold a loop folder
  loop-status <loop-dir> [--json]              exam health, standings, holdout looks
  loop-run <loop-dir> <champion|challenger> <train|holdout>
                                               make a run folder; the controller writes out/<case>.* into it
  loop-score <loop-dir> <run-id> [--force-look]
                                               score a run against its split's labels
  loop-compare <loop-dir> <challenger>         challenger vs champion on holdout, with a sign test
  loop-approve-exam <loop-dir>                 the owner approves a system-written exam (needed before admission)
  loop-admit <loop-dir>                        candidate → active, once it beats no skill on an approved exam
  loop-retire <loop-dir> --reason .. [--merged-into name]
  similar <loops-root> "what it does" [--catalog catalog.json]   what already does nearly this job
  loop-promote <loop-dir> <challenger> [--yes] promote only if it wins on holdout and the owner said yes
  decide <loop-dir> <id> <answer...>           answer a decision in decisions.md
  pairs-make <loop-dir> <run-a> <run-b> [--n 10]
                                               blind pairs from two runs, sides shuffled
  pairs-tally <loop-dir> <batch> [--json]      unblind the owner's picks and check the judge against them
  rubric <file>                                check a grading rubric (yes/no lines, error or taste, cited)
  grade-prompt <loop-dir> <batch> [--rubric f] the brief for a grader agent: rubric, every pair, the output shape
  grade-pages-prompt <loops-root> <loop,loop,..> --rubric f [--stale]
                                               the brief for a page grader: every page's screenshots, each loop's question
  grade-prompt ... [--swap] [--candidate name] [--extra file]
                                               --swap: sides exchanged (the second-order vote); --candidate: a change for the gate
  grade-local <loop-dir> <batch> --model m | <loops-root> <loop,..> --pages --model m [--images 6]
                                               a vote from a local Ollama model (a different family); pairs in both orders
  review-queue <loop-dir> [--json]             what you should look at next: split votes, grader vs check, then a 1 in 10 spot check
  grade-gate <loop-dir> <candidate> [--apply]  accept a grader change only if it does at least as well on everything you answered
  grade-report <loop-dir> [--json]             how often the grader agrees with you, and the lines you corrected most
  brief <loops-root> [--since 24] [--out f.md] the morning brief across every loop
  event <loops-root> --kind <k> --subject <id> [--detail ..] [--source ..] [--id ..] [--session ..] [--task ..]
                                               add a row to the system event log (kinds: used, researched, created, changed, needs-joel, resolved, ...)
  span begin|end|plan|point <loops-root> <span-id> --kind <k> --subject <what> [--parent id] [--after a,b] [--verdict pass|fail|error] [--detail ..]
                                               one row of the run log (the Gantt): a step's start, end, plan, or something used inside it
  runs <loops-root> [--json] [--limit n]       the run log as an indented chart
  tree <loops-root> [--json]                   the parent/child tree with roll-ups and predecessors
  label <loop-dir> <case> pass|fail [--split]  label one exam case
  unlabel <loop-dir> <case...> [--reason]     take labels back so the cases ask again
  workbench <loops-root> [--port 3098] [--lan] [--catalog catalog.json] [--design design.json]
                                               the page for pairs, decisions, steer, the brief and the system view

Inventory:
  inventory <inventory.yaml> [--md out.md]     catalog every skill, agent, loop and tool, with usage mined from transcripts
`;

// The case brief a grader reads beside each pair.
function briefOf(loop) {
  return (id) => { for (const n of ['brief.yaml', 'case.yaml', 'page.yaml']) { const p = join(loop.root, 'exam', 'cases', id, n); if (existsSync(p)) return readFileSync(p, 'utf8'); } return null; };
}
// Every page the named page loops examine, with its newest screenshots.
async function pagesFor(root, names) {
  const { currentCapture, stamp } = await import('../src/pages.mjs');
  const all = L.listLoops(resolve(root));
  const loops = names.split(',').map((n) => all.find((l) => l.name === n) ?? (() => { throw new SpecError(`no loop ${n}`); })());
  const ids = [...new Set(loops.flatMap((l) => L.examCases(l)))].sort();
  const pages = ids.map((id) => {
    const cap = currentCapture(loops[0], id);
    let url = null, seen = null;
    for (const l of loops) { if (L.examCases(l).includes(id)) seen = stamp(l, id, cap); const p = join(l.root, 'exam', 'cases', id, 'page.yaml'); if (!url && existsSync(p)) url = readFileSync(p, 'utf8').match(/^url:\s*(\S+)/m)?.[1] ?? null; }
    return { id, url, seen, shot: cap?.shot ?? null, full: cap?.full ?? null, tiles: cap?.tiles ?? [] };
  });
  return { loops, pages };
}

function flags(argv) {
  const pos = [];
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) f[k] = true;
      else { f[k] = next; i++; }
    } else pos.push(a);
  }
  return { pos, f };
}

function need(pos, n, what) {
  if (pos.length < n) { console.error(`missing argument: ${what}\n\n${USAGE}`); process.exit(64); }
}

// A node id, or "integration" for the step that reviews every node's output together.
function nodeOf(spec, id) {
  const node = id === INTEGRATION ? spec.integration : spec.nodes[id];
  if (!node) throw new SpecError(id === INTEGRATION ? 'this task has no integration block' : `unknown node ${id}`);
  return node;
}

const [cmd, ...rest] = process.argv.slice(2);
const { pos, f } = flags(rest);

try {
  switch (cmd) {
    case 'validate': {
      need(pos, 1, 'task.yaml');
      const spec = loadSpec(pos[0]);
      const types = [...new Set([...Object.values(spec.nodes).map((n) => n.type), ...(spec.integration ? [spec.integration.type] : [])])];
      const missing = [];
      for (const t of types) {
        try { loadCriteria(spec, t); } catch (e) {
          if (/criteria file missing/.test(e.message)) missing.push(t); else throw e;
        }
      }
      console.log(`ok: ${spec.task}, ${Object.keys(spec.nodes).length} nodes, ${types.length - missing.length}/${types.length} criteria files valid`);
      if (missing.length) console.log(`no criteria file yet for: ${missing.join(', ')} (plan will list them as acquire tasks)`);
      break;
    }
    case 'plan': {
      need(pos, 1, 'task.yaml');
      const p = plan(loadSpec(pos[0]));
      if (f.json) console.log(JSON.stringify(p, null, 2));
      else {
        console.log(`${p.task}: ${p.ready ? 'ready' : 'NOT ready'}`);
        p.steps.forEach((s, i) => {
          console.log(`${i + 1}. ${s.id} (${s.type})${s.needs.length ? ` after ${s.needs.join(', ')}` : ''} ${s.ready ? '✓' : '✗'}`);
          for (const a of s.acquire) console.log(`     acquire ${a.kind}: ${a.task}`);
        });
      }
      process.exit(p.ready ? 0 : 2);
    }
    case 'new-run': {
      need(pos, 1, 'task.yaml');
      const spec = loadSpec(pos[0]);
      const id = new Date().toISOString().replace(/[:.]/g, '-').replace(/Z$/, 'Z');
      const dir = join(spec.runs_dir, spec.task, id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ task: spec.task, run: id, started: new Date().toISOString(), context_hash: contextHash(spec) }, null, 2));
      // With --loops, the whole task goes into the run log as planned steps, so the
      // chart shows it before anything starts. Steps are <task>@<run>:<node>.
      if (typeof f.loops === 'string') {
        const { planTask } = await import('../src/spans.mjs');
        const rows = planTask(f.loops, spec, id);
        console.error(`planned ${rows.length - 1} steps as ${spec.task}@${id}:<node>`);
      }
      console.log(dir);
      break;
    }
    case 'criteria': {
      need(pos, 2, 'task.yaml node');
      const spec = loadSpec(pos[0]);
      const node = nodeOf(spec, pos[1]);
      const c = loadCriteria(spec, node.type);
      if (f.json) console.log(JSON.stringify(c, null, 2));
      else {
        console.log(`${node.type} criteria v${c.version}`);
        for (const cr of c.criteria) console.log(`- [${cr.kind}] ${cr.id}: ${cr.kind === 'rubric' ? cr.text : JSON.stringify(cr.check)}`);
      }
      break;
    }
    case 'check': {
      need(pos, 3, 'task.yaml node output-file');
      const spec = loadSpec(pos[0]);
      const node = nodeOf(spec, pos[1]);
      const results = runChecks(loadCriteria(spec, node.type), readFileSync(pos[2], 'utf8'), { file: resolve(pos[2]) });
      console.log(JSON.stringify(results, null, 2));
      process.exit(results.every((r) => r.pass) ? 0 : 1);
    }
    case 'assemble': {
      need(pos, 2, 'task.yaml run-dir');
      const spec = loadSpec(pos[0]);
      const parts = [];
      const missing = [];
      const onPage = new Set(pageNodes(spec));
      for (const id of builtNodes(spec)) {
        const p = join(pos[1], id, 'final.md');
        if (!existsSync(p)) { missing.push(id); continue; }
        if (onPage.has(id)) parts.push(`<!-- node: ${id} -->\n\n${readFileSync(p, 'utf8').trim()}\n`);
      }
      if (missing.length) throw new SpecError(`no final.md yet for: ${missing.join(', ')} (every step must finish before integration)`);
      // A run started against older task facts may say things the task no longer says.
      const runJson = join(pos[1], 'run.json');
      const started = existsSync(runJson) ? JSON.parse(readFileSync(runJson, 'utf8')).context_hash : null;
      if (started && started !== contextHash(spec)) console.error('warning: task.yaml\'s goal or context changed since this run started, so rerun the steps that rely on what changed');
      const page = parts.join('\n');
      if (f.out) { mkdirSync(dirname(resolve(f.out)), { recursive: true }); writeFileSync(f.out, page); console.log(f.out); }
      else process.stdout.write(page);
      break;
    }
    case 'questions': {
      const spec = loadSpec(resolve(pos[0]));
      const qs = questions(spec, resolve(pos[1]));
      const top = f.top === undefined ? 5 : f.top === 'all' ? Infinity : Number(f.top);
      if (!(top === Infinity || (Number.isInteger(top) && top >= 0))) throw new SpecError('--top: a whole number or "all"');
      const text = f.json ? JSON.stringify(qs, null, 2) + '\n' : questionsMarkdown(qs, { top });
      if (f.out) { writeFileSync(f.out, text); console.log(f.out); } else process.stdout.write(text);
      break;
    }
    case 'loop-new': {
      need(pos, 1, 'dir');
      // No copies: something that already does nearly this job stops a new loop
      // unless --force says why not to reuse it.
      if (typeof f.purpose === 'string' && !f.force) {
        const hits = L.similar(dirname(resolve(pos[0])), `${basename(pos[0])} ${f.purpose}`, { catalog: typeof f.catalog === 'string' ? f.catalog : null, min: 0.6 });
        if (hits.length) throw new SpecError(`something already does nearly this: ${hits.map((h) => `${h.name} (${h.score})`).join(', ')}. Reuse it, or pass --force`);
      }
      console.log(L.scaffold(pos[0], { kind: f.kind ?? 'checked', purpose: typeof f.purpose === 'string' ? f.purpose : undefined }));
      break;
    }
    case 'loop-status': {
      need(pos, 1, 'loop-dir');
      const loop = L.loadLoop(pos[0]);
      const st = L.standings(loop);
      const probs = L.examProblems(loop);
      const counts = Object.fromEntries(L.SPLITS.map((s) => [s, Object.keys(L.loadLabels(loop, s)).length]));
      if (f.json) { console.log(JSON.stringify({ loop: loop.name, exam: st.exam, counts, problems: probs, standings: st.versions, looks: st.looks }, null, 2)); break; }
      console.log(`${loop.name} (${loop.kind}): exam ${st.exam}, ${counts.train} train + ${counts.holdout} holdout cases, holdout looks ${st.looks}/${L.MAX_HOLDOUT_LOOKS}`);
      for (const p of probs) console.log(`  problem: ${p}`);
      for (const [v, s] of Object.entries(st.versions)) console.log(`  ${v}: ${L.SPLITS.map((sp) => (s[sp] ? `${sp} ${s[sp].correct}/${s[sp].total}` : `${sp} n/a`)).join(', ')}`);
      process.exit(probs.length ? 2 : 0);
    }
    case 'loop-run': {
      need(pos, 3, 'loop-dir version split');
      const loop = L.loadLoop(pos[0]);
      const r = L.newRun(loop, pos[1], pos[2]);
      console.error(`${r.cases.length} cases, about ${r.planned_calls} agent calls. Write each answer to out/<case>.<ext>`);
      console.log(r.dir);
      break;
    }
    case 'loop-score': {
      need(pos, 2, 'loop-dir run-id');
      const loop = L.loadLoop(pos[0]);
      const r = L.scoreRun(loop, pos[1], { forceLook: !!f['force-look'] });
      console.log(JSON.stringify(r, null, 2));
      // A script challenger that just beat the champion on holdout promotes itself.
      const run = L.loadRun(loop, pos[1]);
      if (r.complete && run.split === 'holdout' && run.version !== 'champion' && run.version !== 'baseline' && loop.kind === 'script' && loop.auto_promote !== false) {
        try { const p = L.promote(L.loadLoop(pos[0]), run.version); if (p.promoted) console.error(`${run.version} fixed ${p.cmp.wins} and broke none, so it is the champion now`); } catch (e) { if (!(e instanceof SpecError)) throw e; console.error(e.message); }
      }
      process.exit(r.complete ? 0 : 1);
    }
    case 'loop-compare': {
      need(pos, 2, 'loop-dir challenger');
      const c = L.compareOnHoldout(L.loadLoop(pos[0]), pos[1]);
      console.log(JSON.stringify(c, null, 2));
      process.exit(c.ready && c.better ? 0 : 1);
    }
    case 'loop-approve-exam': {
      need(pos, 1, 'loop-dir');
      console.log(`exam ${L.approveExam(L.loadLoop(pos[0]))} approved`);
      break;
    }
    case 'loop-admit': {
      need(pos, 1, 'loop-dir');
      const v = L.admit(L.loadLoop(pos[0]));
      console.log(`admitted: ${v.line}`);
      break;
    }
    case 'loop-retire': {
      need(pos, 1, 'loop-dir');
      L.retire(L.loadLoop(pos[0]), { reason: typeof f.reason === 'string' ? f.reason : '', mergedInto: typeof f['merged-into'] === 'string' ? f['merged-into'] : null });
      console.log('retired');
      break;
    }
    case 'similar': {
      need(pos, 2, 'loops-root "what it does"');
      const hits = L.similar(pos[0], pos.slice(1).join(' '), { catalog: typeof f.catalog === 'string' ? f.catalog : null });
      console.log(hits.length ? hits.map((h) => `${h.score.toFixed(2)}  ${h.name}`).join('\n') : 'nothing similar');
      break;
    }
    case 'loop-promote': {
      need(pos, 2, 'loop-dir challenger');
      const r = L.promote(L.loadLoop(pos[0]), pos[1], { yes: !!f.yes });
      console.log(JSON.stringify(r, null, 2));
      break;
    }
    case 'decide': {
      need(pos, 3, 'loop-dir id answer');
      L.answerDecision(L.loadLoop(pos[0]), pos[1], pos.slice(2).join(' '));
      console.log(`answered ${pos[1]}`);
      break;
    }
    case 'pairs-make': {
      need(pos, 3, 'loop-dir run-a run-b');
      const r = L.makePairs(L.loadLoop(pos[0]), pos[1], pos[2], { n: f.n ? Number(f.n) : 10, batch: typeof f.batch === 'string' ? f.batch : undefined });
      console.log(`${r.count} pairs in ${r.dir}`);
      break;
    }
    case 'rubric': {
      need(pos, 1, 'rubric.yaml');
      const { loadRubric } = await import('../src/grader.mjs');
      const r = loadRubric(resolve(pos[0]));
      const by = r.criteria.reduce((m, c) => ({ ...m, [c.kind]: (m[c.kind] ?? 0) + 1 }), {});
      console.log(`${r.domain}: ${r.criteria.length} lines (${Object.entries(by).map(([k, n]) => `${n} ${k}`).join(', ')})`);
      break;
    }
    case 'grade-prompt': {
      need(pos, 2, 'loop-dir batch');
      const G = await import('../src/grader.mjs');
      const loop = L.loadLoop(pos[0]);
      const rp = typeof f.rubric === 'string' ? resolve(f.rubric) : loop.rubric ? join(loop.root, loop.rubric) : null;
      if (!rp) throw new SpecError('no rubric: pass --rubric or set rubric: in contract.yaml');
      console.log(G.gradePrompt(loop, pos[1], G.loadRubric(rp), { brief: briefOf(loop), swap: !!f.swap, candidate: typeof f.candidate === 'string' ? f.candidate : null, extra: typeof f.extra === 'string' ? readFileSync(resolve(f.extra), 'utf8') : null }));
      break;
    }
    case 'grade-pages-prompt': {
      need(pos, 2, 'loops-root loop,loop');
      if (typeof f.rubric !== 'string') throw new SpecError('--rubric: the page rubric');
      const G = await import('../src/grader.mjs');
      let { loops, pages } = await pagesFor(pos[0], pos[1]);
      if (f.stale) {
        pages = pages.filter((p) => loops.some((l) => L.examCases(l).includes(p.id) && G.needsGrade(l, p.id)));
        if (!pages.length) { console.error('nothing to grade: the main grader has read every page as it is now'); break; }
      }
      console.log(G.gradePagesPrompt(loops, G.loadRubric(resolve(f.rubric)), pages, { candidate: typeof f.candidate === 'string' ? f.candidate : null }));
      break;
    }
    case 'grade-local': {
      // grade-local <loop-dir> <batch> --model qwen3:8b            (pairs, both orders)
      // grade-local <loops-root> <loop,loop> --pages --model qwen2.5vl:32b   (loops with a local_vote question)
      need(pos, 2, 'loop-dir batch | loops-root loop,loop --pages');
      if (typeof f.model !== 'string') throw new SpecError('--model: an Ollama model, e.g. qwen3:8b (pairs) or qwen2.5vl:7b (pages)');
      const G = await import('../src/grader.mjs');
      const V = await import('../src/local-voter.mjs');
      const log = (m) => console.error(m);
      if (f.pages) {
        const { loops, pages } = await pagesFor(pos[0], pos[1]);
        const r = await V.votePages(loops, pages, { model: f.model, images: Number(f.images ?? 6), log });
        console.log(`${r.length} votes from ${f.model}`);
      } else {
        const loop = L.loadLoop(pos[0]);
        const rp = typeof f.rubric === 'string' ? resolve(f.rubric) : loop.rubric ? join(loop.root, loop.rubric) : null;
        if (!rp) throw new SpecError('no rubric: pass --rubric or set rubric: in contract.yaml');
        const r = await V.votePairs(loop, pos[1], G.loadRubric(rp), { model: f.model, brief: briefOf(loop), log });
        console.log(`${r.length} votes from ${f.model}`);
      }
      break;
    }
    case 'review-queue': {
      need(pos, 1, 'loop-dir');
      const { reviewQueue } = await import('../src/grader.mjs');
      const q = reviewQueue(L.loadLoop(pos[0]));
      if (f.json) { console.log(JSON.stringify(q, null, 2)); break; }
      console.log(`${q.shown} for you${q.trusted ? `, ${q.left_to_grader} left to the grader (all votes agree)` : ' (grader not trusted yet, so you see everything)'}`);
      for (const i of q.items.filter((x) => x.show)) console.log(`  ${i.kind === 'pair' ? `${i.batch} ${i.pair}` : i.case}  ${i.reason ?? ''}`);
      break;
    }
    case 'grade-gate': {
      need(pos, 2, 'loop-dir candidate-name');
      const { gate } = await import('../src/grader.mjs');
      const r = gate(L.loadLoop(pos[0]), pos[1], { apply: !!f.apply, note: typeof f.note === 'string' ? f.note : null });
      if (f.json) { console.log(JSON.stringify(r, null, 2)); break; }
      console.log(`${r.verdict}: ${r.why}${f.apply && r.verdict === 'accepted' ? ' (applied)' : ''}`);
      if (r.regressed.length) console.log(`  now wrong: ${r.regressed.join(', ')}`);
      if (r.fixed.length) console.log(`  now right: ${r.fixed.join(', ')}`);
      if (r.verdict !== 'accepted') process.exitCode = 1;
      break;
    }
    case 'grade-report': {
      need(pos, 1, 'loop-dir');
      const { gradeReport } = await import('../src/grader.mjs');
      const r = gradeReport(L.loadLoop(pos[0]));
      if (f.json) { console.log(JSON.stringify(r, null, 2)); break; }
      console.log(r.compared ? `main grader agreed with you on ${r.agree} of ${r.compared} (${Math.round(r.agreement * 100)}%)` : 'no graded answers from you yet');
      const c = r.consensus;
      console.log(c.compared ? `all votes together: ${c.agree} of ${c.compared} (${Math.round(c.agreement * 100)}%), ${c.unsure} unsure${r.trusted ? ', trusted' : ', not trusted yet (needs 10 at 80%)'}` : `all votes together: nothing to compare yet${c.unsure ? `, ${c.unsure} unsure` : ''}`);
      for (const [v, t] of Object.entries(r.voters)) console.log(`  ${v}: ${t.agree} of ${t.compared}`);
      if (r.longer_pick) console.log(`  picked the longer side ${r.longer_pick.picked_longer} of ${r.longer_pick.of} times it had the choice`);
      if (r.set_aside.length) console.log(`  set aside, same answer every time: ${r.set_aside.join(', ')}`);
      if (r.stale) console.log(`  ${r.stale} vote(s) not counted: the page has changed since`);
      for (const w of r.wrong) console.log(`  you corrected ${w.criterion} ${w.n}x`);
      if (r.missed) console.log(`  you added ${r.missed} thing(s) it missed`);
      break;
    }
    case 'pairs-tally': {
      need(pos, 2, 'loop-dir batch');
      const t = L.tally(L.loadLoop(pos[0]), pos[1]);
      if (f.json) console.log(JSON.stringify(t, null, 2));
      else {
        console.log(`${t.picked}/${t.of} picked, ${t.ties} ties`);
        for (const [v, n] of Object.entries(t.wins)) console.log(`  ${v}: preferred ${n} times`);
        if (t.judge_agreement !== null) console.log(`  judge agreed on ${Math.round(t.judge_agreement * 100)}% of ${t.judge_compared}`);
      }
      break;
    }
    case 'event': {
      need(pos, 1, 'loops-root');
      if (!f.kind || !f.subject) throw new SpecError('event needs --kind and --subject (and usually --detail)');
      const row = L.recordEvent(pos[0], { kind: f.kind, subject: f.subject, ...(typeof f.detail === 'string' ? { detail: f.detail } : {}), ...(typeof f.source === 'string' ? { source: f.source } : {}), ...(typeof f.id === 'string' ? { id: f.id } : {}), ...(typeof f.session === 'string' ? { session: f.session } : {}), ...(typeof f.task === 'string' ? { task: f.task } : {}) });
      console.log(JSON.stringify(row));
      break;
    }
    case 'span': {
      need(pos, 3, 'begin|end|plan|point loops-root span-id');
      const { spanEvent } = await import('../src/spans.mjs');
      const str = (k) => (typeof f[k] === 'string' ? f[k] : undefined);
      const row = spanEvent(pos[1], {
        ev: pos[0], span: pos[2], kind: str('kind'), subject: str('subject'), parent: str('parent'), task: str('task'),
        after: str('after') ? str('after').split(',').map((x) => x.trim()).filter(Boolean) : undefined,
        verdict: str('verdict'), detail: str('detail'), title: str('title'), version: str('version'), executor: str('executor'), artifact: str('artifact'),
        ...(str('session') ? { session: str('session') } : {}),
      });
      for (const k of Object.keys(row)) if (row[k] === undefined) delete row[k];
      console.log(JSON.stringify(row));
      break;
    }
    case 'runs': {
      need(pos, 1, 'loops-root');
      const { runsFor, runsText } = await import('../src/spans.mjs');
      const r = runsFor(pos[0]);
      console.log(f.json ? JSON.stringify(r.roots, (k, v) => (k === 'spans' ? undefined : v), 2) : runsText(r, { limit: f.limit ? Number(f.limit) : 10 }) || 'no task runs yet');
      break;
    }
    case 'tree': {
      need(pos, 1, 'loops-root');
      const t = L.tree(pos[0]);
      console.log(f.json ? JSON.stringify(t, (k, v) => (k === 'archetypes' ? undefined : v), 2) : L.treeText(t));
      process.exit(t.problems.length ? 2 : 0);
    }
    case 'label': {
      need(pos, 3, 'loop-dir case pass|fail');
      const sp = L.labelCase(L.loadLoop(pos[0]), pos[1], pos[2], typeof f.split === 'string' ? f.split : undefined);
      console.log(`${pos[1]} → ${pos[2]} (${sp})`);
      break;
    }
    case 'unlabel': {
      need(pos, 2, 'loop-dir case...');
      const loop = L.loadLoop(pos[0]);
      for (const id of pos.slice(1)) {
        const was = L.unlabelCase(loop, id, typeof f.reason === 'string' ? f.reason : undefined);
        console.log(was === null ? `${id}: had no label` : `${id}: cleared (was ${was})`);
      }
      break;
    }
    case 'brief': {
      need(pos, 1, 'loops-root');
      const text = L.brief(pos[0], { sinceHours: f.since ? Number(f.since) : 24 });
      if (f.out) { writeFileSync(f.out, text); console.log(f.out); } else process.stdout.write(text);
      break;
    }
    case 'workbench': {
      need(pos, 1, 'loops-root');
      const { serve } = await import('../src/workbench.mjs');
      await serve(pos[0], { port: f.port ? Number(f.port) : 3098, lan: !!f.lan, catalog: typeof f.catalog === 'string' ? resolve(f.catalog) : null, design: typeof f.design === 'string' ? resolve(f.design) : null });
      break;
    }
    case 'inventory': {
      need(pos, 1, 'inventory.yaml');
      const { loadConfig, buildCatalog, writeCatalog, catalogMarkdown } = await import('../src/inventory.mjs');
      const cfg = loadConfig(pos[0]);
      const cat = await buildCatalog(cfg, { onProgress: (n, of) => console.error(`  scanned ${n} of ${of} session files`) });
      const out = writeCatalog(cfg, cat);
      // Past sessions as runs, for the workbench's Runs chart.
      if (cfg.transcripts) {
        const { sessionHistory } = await import('../src/inventory.mjs');
        const h = await sessionHistory(cfg.transcripts, cfg.tools, { days: f.days ? Number(f.days) : 7 });
        writeFileSync(join(cfg.out_dir, 'history.json'), JSON.stringify(h));
        console.error(`  ${h.runs.length} sessions in the last ${h.days} days that engaged a skill, agent or tool`);
      }
      if (f.md) writeFileSync(f.md, catalogMarkdown(cat));
      console.log(`${out}: ${Object.entries(cat.counts).map(([k, n]) => `${n} ${k}`).join(', ')}; ${cat.transcripts.files} session files (${cat.transcripts.rescanned} read this time)`);
      break;
    }
    case undefined:
    case '-h':
    case '--help':
    case 'help':
      console.log(USAGE);
      break;
    default:
      console.error(`unknown command ${cmd}\n\n${USAGE}`);
      process.exit(64);
  }
} catch (e) {
  console.error(e instanceof SpecError ? e.message : e.stack);
  process.exit(e instanceof SpecError ? 65 : 70);
}

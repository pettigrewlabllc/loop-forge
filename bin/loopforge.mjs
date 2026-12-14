#!/usr/bin/env node
// loopforge CLI. Every command is deterministic: the model work happens in the
// skill's subagents, and this tool only plans, runs the script checks, assembles
// the page and gathers the questions for the owner.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { loadSpec, loadCriteria, SpecError, pageNodes, builtNodes, contextHash, INTEGRATION } from '../src/spec.mjs';
import { runChecks } from '../src/checks.mjs';
import { plan } from '../src/readiness.mjs';
import { questions, questionsMarkdown } from '../src/questions.mjs';

const USAGE = `loopforge <command> [args]

  validate <task.yaml>                         check the spec and every criteria file it uses
  plan <task.yaml> [--json]                    node order + readiness; exit 2 if anything must be acquired
  new-run <task.yaml>                          create a run folder, print its path
  criteria <task.yaml> <node> [--json]         print the node's notes and limits (for the writer and reviewer)
  check <task.yaml> <node> <output-file>       run executable criteria only; exit 1 on any fail
  questions <task.yaml> <run-dir> [--out f.md] [--json] [--top N|all]
                                               merge every step's GAP lines into questions for the owner
  assemble <task.yaml> <run-dir> [--out page.md]
                                               join every page step's final.md (in plan order) for the integration review
`;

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

#!/usr/bin/env node
// loopforge CLI. Every command is deterministic: the model work happens in the
// skill's subagents, and this tool only plans, checks, gates and keeps the ledger.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadSpec, loadCriteria, SpecError } from '../src/spec.mjs';
import { runChecks } from '../src/checks.mjs';
import { gate, addCandidates, promote } from '../src/gate.mjs';
import { record, readLedger, band, bandMarkdown } from '../src/ledger.mjs';
import { plan } from '../src/readiness.mjs';

const USAGE = `loopforge <command> [args]

  validate <task.yaml>                         check the spec and every criteria file it uses
  plan <task.yaml> [--json]                    node order + readiness; exit 2 if anything must be acquired
  new-run <task.yaml>                          create a run folder, print its path
  criteria <task.yaml> <node> [--json]         print the node's current criteria (for the judge)
  check <task.yaml> <node> <output-file>       run executable criteria only; exit 1 on any fail
  gate <task.yaml> <node> <output-file> (--judge <judge.json> | --checks-only) [--round N] [--out verdict.json]
                                               merge checks + judge rulings into a verdict; exit 1 on fail.
                                               --checks-only: the round failed the script checks, so rubric
                                               rules are marked not-judged and the ledger skips them;
                                               add --carry <earlier verdict.json> to keep that round's rulings
  record <task.yaml> <verdict.json> --run <run-id>
                                               append a finished node's verdict to the ledger
  band <task.yaml> [--json] [--window 10] [--min 5] [--high 0.95] [--low 0.1]
                                               propose which criteria to tighten, loosen or keep
  promote <task.yaml> <type> <id> [<id>...]    make confirmed adversary findings real criteria (one version bump)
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

const [cmd, ...rest] = process.argv.slice(2);
const { pos, f } = flags(rest);

try {
  switch (cmd) {
    case 'validate': {
      need(pos, 1, 'task.yaml');
      const spec = loadSpec(pos[0]);
      const types = [...new Set(Object.values(spec.nodes).map((n) => n.type))];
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
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ task: spec.task, run: id, started: new Date().toISOString() }, null, 2));
      console.log(dir);
      break;
    }
    case 'criteria': {
      need(pos, 2, 'task.yaml node');
      const spec = loadSpec(pos[0]);
      const node = spec.nodes[pos[1]];
      if (!node) throw new SpecError(`unknown node ${pos[1]}`);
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
      const node = spec.nodes[pos[1]];
      if (!node) throw new SpecError(`unknown node ${pos[1]}`);
      const results = runChecks(loadCriteria(spec, node.type), readFileSync(pos[2], 'utf8'), { file: resolve(pos[2]) });
      console.log(JSON.stringify(results, null, 2));
      process.exit(results.every((r) => r.pass) ? 0 : 1);
    }
    case 'gate': {
      need(pos, 3, 'task.yaml node output-file');
      if (!f.judge && !f['checks-only']) throw new SpecError('gate needs --judge <judge.json>, or --checks-only for a round that failed the script checks');
      const spec = loadSpec(pos[0]);
      const judge = f.judge ? JSON.parse(readFileSync(f.judge, 'utf8')) : null;
      const carry = f.carry ? JSON.parse(readFileSync(f.carry, 'utf8')) : null;
      const v = gate(spec, pos[1], { outputFile: resolve(pos[2]), judge, round: Number(f.round ?? 1), carry });
      if (v.confirmed_findings.length) {
        v.candidates_added = addCandidates(spec, v.type, v.confirmed_findings, { source: `${spec.task}/${pos[1]}` });
      }
      const json = JSON.stringify(v, null, 2);
      if (f.out) writeFileSync(f.out, json);
      console.log(json);
      process.exit(v.pass ? 0 : 1);
    }
    case 'record': {
      need(pos, 2, 'task.yaml verdict.json');
      if (!f.run) throw new SpecError('record needs --run <run-id>');
      const spec = loadSpec(pos[0]);
      const r = record(spec, JSON.parse(readFileSync(pos[1], 'utf8')), { runId: f.run });
      console.log(`recorded ${r.count} criteria to ${r.file}`);
      break;
    }
    case 'band': {
      need(pos, 1, 'task.yaml');
      const spec = loadSpec(pos[0]);
      const opts = {};
      for (const k of ['window', 'min', 'high', 'low']) if (f[k] !== undefined) opts[k] = Number(f[k]);
      const rows = band(readLedger(spec.ledger_dir), opts);
      console.log(f.json ? JSON.stringify(rows, null, 2) : rows.length ? bandMarkdown(rows) : 'ledger is empty: no runs recorded yet');
      break;
    }
    case 'promote': {
      need(pos, 3, 'task.yaml type candidate-id...');
      const ids = pos.slice(2);
      const v = promote(loadSpec(pos[0]), pos[1], ids);
      console.log(`promoted ${ids.join(', ')} into ${pos[1]} criteria, now v${v}`);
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

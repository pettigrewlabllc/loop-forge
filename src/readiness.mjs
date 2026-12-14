// Before a node runs: does it have its inputs, skills and knowledge? Anything missing
// becomes an acquire task instead of a guess.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { topoOrder, builtNodes, criteriaPath } from './spec.mjs';

export function skillDirs(spec, env = process.env) {
  const fromEnv = (env.LOOPFORGE_SKILL_DIRS ?? '').split(':').filter(Boolean);
  return [...fromEnv, join(spec.root, 'skills'), join(homedir(), '.claude', 'skills')];
}

export function findSkill(name, dirs) {
  const leaf = name.includes(':') ? name.split(':').pop() : name;
  return dirs.map((d) => join(d, leaf, 'SKILL.md')).find((p) => existsSync(p)) ?? null;
}

export function plan(spec, { env } = {}) {
  const dirs = skillDirs(spec, env);
  const order = topoOrder(spec);
  const steps = order.map((id) => {
    const node = spec.nodes[id];
    const acquire = [];
    if (!existsSync(criteriaPath(spec, node.type))) {
      acquire.push({ kind: 'criteria', what: node.type, path: criteriaPath(spec, node.type), task: `Write criteria for "${node.type}": what does done look like?` });
    }
    for (const s of node.requires?.skills ?? []) {
      if (!findSkill(s, dirs)) acquire.push({ kind: 'skill', what: s, task: `Write or install skill "${s}", then certify it on one sample before this node trusts it.` });
    }
    for (const k of node.requires?.knowledge ?? []) {
      const p = resolve(spec.root, k);
      if (!existsSync(p)) acquire.push({ kind: 'knowledge', what: k, path: p, task: `Research and write ${k} (next to the task file), with sources.` });
    }
    return { id, type: node.type, needs: node.needs ?? [], ...(node.role ? { role: node.role } : {}), ready: acquire.length === 0, acquire };
  });
  if (spec.integration) {
    const t = spec.integration.type;
    const acquire = existsSync(criteriaPath(spec, t)) ? [] : [{ kind: 'criteria', what: t, path: criteriaPath(spec, t), task: `Write criteria for "${t}": what must hold across every step's output together?` }];
    steps.push({ id: 'integration', type: t, needs: builtNodes(spec), ready: acquire.length === 0, acquire });
  }
  return { task: spec.task, ready: steps.every((s) => s.ready), steps };
}

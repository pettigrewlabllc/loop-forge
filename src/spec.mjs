// Loads a task spec and its criteria files, validates them, and orders nodes.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve, join } from 'node:path';
import * as YAML from '../vendor/yaml.mjs';

export class SpecError extends Error {}

// The integration step judges every node's final output together. It isn't a node:
// nothing depends on it, and its failures send work back to the nodes that own the text.
export const INTEGRATION = 'integration';

export function loadSpec(specPath) {
  const abs = resolve(specPath);
  const raw = YAML.parse(readFileSync(abs, 'utf8'));
  const spec = { ...raw, path: abs, root: dirname(abs) };
  spec.criteria_dir = resolve(spec.root, raw.criteria_dir ?? 'criteria');
  spec.ledger_dir = resolve(spec.root, raw.ledger_dir ?? 'ledger');
  spec.runs_dir = resolve(spec.root, raw.runs_dir ?? 'runs');
  validateSpec(spec);
  return spec;
}

export function validateSpec(spec) {
  const errors = [];
  if (!spec.task || typeof spec.task !== 'string') errors.push('task: required string');
  if (!spec.goal) errors.push('goal: required');
  if (!spec.nodes || typeof spec.nodes !== 'object' || Array.isArray(spec.nodes)) {
    errors.push('nodes: required map of node id -> node');
  } else {
    for (const [id, node] of Object.entries(spec.nodes)) {
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) errors.push(`nodes.${id}: id must be kebab-case`);
      if (!node || typeof node !== 'object') { errors.push(`nodes.${id}: must be a map`); continue; }
      if (!node.type) errors.push(`nodes.${id}.type: required (names the criteria file)`);
      if (!node.brief) errors.push(`nodes.${id}.brief: required`);
      for (const dep of node.needs ?? []) {
        if (!spec.nodes[dep]) errors.push(`nodes.${id}.needs: unknown node "${dep}"`);
      }
      if (node.max_rounds !== undefined && !(Number.isInteger(node.max_rounds) && node.max_rounds > 0)) {
        errors.push(`nodes.${id}.max_rounds: positive integer`);
      }
      if (node.role !== undefined && !ROLES.includes(node.role)) errors.push(`nodes.${id}.role: one of ${ROLES.map((r) => `"${r}"`).join(', ')}`);
    }
    // A rival invents on purpose. Its text must never reach another step or the page.
    for (const [id, node] of Object.entries(spec.nodes)) {
      for (const dep of node?.needs ?? []) {
        if (spec.nodes[dep]?.role === 'rival') errors.push(`nodes.${id}.needs: "${dep}" is a rival step, and nothing may build on a rival's invented text`);
      }
    }
    if (spec.nodes[INTEGRATION]) errors.push(`nodes.${INTEGRATION}: reserved name, use the top-level integration block`);
    if (errors.length === 0) {
      try { topoOrder(spec); } catch (e) { errors.push(e.message); }
    }
  }
  if (spec.integration !== undefined) {
    const it = spec.integration;
    if (!it || typeof it !== 'object') errors.push('integration: must be a map');
    else {
      if (!it.type) errors.push('integration.type: required (names the criteria file)');
      if (it.max_rounds !== undefined && !(Number.isInteger(it.max_rounds) && it.max_rounds > 0)) errors.push('integration.max_rounds: positive integer');
    }
  }
  if (errors.length) throw new SpecError(`Invalid spec ${spec.path ?? ''}:\n  - ${errors.join('\n  - ')}`);
  return true;
}

// Kahn's algorithm; ties broken by declaration order so the plan is deterministic.
export function topoOrder(spec) {
  const ids = Object.keys(spec.nodes);
  const indeg = Object.fromEntries(ids.map((id) => [id, (spec.nodes[id].needs ?? []).length]));
  const order = [];
  const ready = ids.filter((id) => indeg[id] === 0);
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    for (const other of ids) {
      if ((spec.nodes[other].needs ?? []).includes(id)) {
        indeg[other] -= 1;
        if (indeg[other] === 0) ready.push(other);
      }
    }
    ready.sort((a, b) => ids.indexOf(a) - ids.indexOf(b));
  }
  if (order.length !== ids.length) {
    const stuck = ids.filter((id) => !order.includes(id));
    throw new SpecError(`nodes: dependency cycle among ${stuck.join(', ')}`);
  }
  return order;
}

// A rival step writes the page a competitor with no facts to respect would write,
// and turns each claim we can't back into a question for the owner. It runs with the
// other steps, but it is never assembled into the page and never owns a fix.
export const ROLES = ['rival', 'brief'];

export function isRival(spec, id) {
  return spec.nodes[id]?.role === 'rival';
}

// A brief step is working material the other steps build on (a persona map, a fit
// map). It runs, passes and can own an integration fix like any step, but its text is
// for the writers, not the reader, so it stays off the assembled page.
export function isBrief(spec, id) {
  return spec.nodes[id]?.role === 'brief';
}

// Every step that must pass before integration: all but the rival.
export function builtNodes(spec) {
  return topoOrder(spec).filter((id) => !isRival(spec, id));
}

// The steps whose text ends up on the page, in plan order.
export function pageNodes(spec) {
  return builtNodes(spec).filter((id) => !isBrief(spec, id));
}

export function criteriaPath(spec, type) {
  return join(spec.criteria_dir, `${type}.yaml`);
}

export function candidatesPath(spec, type) {
  return join(spec.criteria_dir, `${type}.candidates.yaml`);
}

export function loadCriteria(spec, type) {
  const p = criteriaPath(spec, type);
  if (!existsSync(p)) throw new SpecError(`criteria file missing for type "${type}": ${p}`);
  const c = YAML.parse(readFileSync(p, 'utf8'));
  validateCriteria(c, p);
  return c;
}

const CHECK_KINDS = ['max_words', 'min_words', 'must_include', 'must_not_match', 'max_sentence_words', 'max_reading_grade', 'command'];

export function validateCriteria(c, where = 'criteria') {
  const errors = [];
  if (!c || typeof c !== 'object') throw new SpecError(`${where}: empty`);
  if (!Number.isInteger(c.version) || c.version < 1) errors.push('version: positive integer');
  if (!Array.isArray(c.criteria) || c.criteria.length === 0) errors.push('criteria: non-empty list');
  const seen = new Set();
  for (const [i, cr] of (c.criteria ?? []).entries()) {
    const at = `criteria[${i}]`;
    if (!cr.id || !/^[a-z0-9][a-z0-9-]*$/.test(cr.id)) errors.push(`${at}.id: kebab-case required`);
    if (seen.has(cr.id)) errors.push(`${at}.id: duplicate "${cr.id}"`);
    seen.add(cr.id);
    if (cr.kind === 'rubric') {
      if (!cr.text) errors.push(`${at}.text: required for rubric criteria`);
    } else if (cr.kind === 'check') {
      const keys = Object.keys(cr.check ?? {});
      if (keys.length !== 1 || !CHECK_KINDS.includes(keys[0])) {
        errors.push(`${at}.check: exactly one of ${CHECK_KINDS.join(', ')}`);
      }
    } else {
      errors.push(`${at}.kind: "rubric" or "check"`);
    }
  }
  if (errors.length) throw new SpecError(`Invalid criteria ${where}:\n  - ${errors.join('\n  - ')}`);
  return true;
}

// A fingerprint of what every node is told: the goal and the context facts. A node
// that passed against an older fingerprint may say things the task no longer says.
export function contextHash(spec) {
  return createHash('sha256').update(JSON.stringify({ goal: spec.goal, context: spec.context ?? null })).digest('hex').slice(0, 12);
}

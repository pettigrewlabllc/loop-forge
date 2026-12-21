#!/usr/bin/env node
// Claude Code hook: logs skills and agents to the Loop Forge run log as they
// happen, so the workbench's Runs tab is live, not rebuilt from history.
//
// Register for PreToolUse and PostToolUse with matcher "Skill|Agent|Task".
// It writes to $LOOPFORGE_EVENTS, or the `events` path in
// ~/.config/loopforge/config.json; with neither, it does nothing.
//
// Rows (one events.jsonl line each):
//   session:<id>              begin, the first time a session engages anything
//   session:<id>:<tool id>    agent: begin on PreToolUse, end on PostToolUse
//                             skill: one point on PostToolUse
// It never blocks a tool: every path, errors included, exits 0 with no output.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

export function eventsFile(env = process.env, home = homedir()) {
  if (env.LOOPFORGE_EVENTS) return env.LOOPFORGE_EVENTS;
  const cfg = join(home, '.config', 'loopforge', 'config.json');
  if (!existsSync(cfg)) return null;
  try { return JSON.parse(readFileSync(cfg, 'utf8')).events?.replace(/^~/, home) ?? null; } catch { return null; }
}

// The rows one hook call adds. `seen` says whether this session already has its
// begin row.
export function rowsFor(input, { seen = false, now = new Date().toISOString() } = {}) {
  const tool = input.tool_name;
  if (!['Skill', 'Agent', 'Task'].includes(tool)) return [];
  const sid = input.session_id;
  if (!sid) return [];
  const ev = input.hook_event_name;
  const run = `session:${sid}`;
  const id = `${run}:${input.tool_use_id ?? now}`;
  const base = { ts: now, session: sid.slice(0, 8), source: 'hook' };
  const rows = [];
  if (!seen) rows.push({ ...base, ev: 'begin', span: run, kind: 'task', span_kind: 'task', subject: 'session', title: basename(input.cwd ?? '') || 'session' });
  if (tool === 'Skill' && ev === 'PostToolUse') {
    const name = input.tool_input?.skill;
    if (name) rows.push({ ...base, ev: 'point', span: id, parent: run, kind: 'skill', span_kind: 'skill', subject: `skill:${name}` });
  } else if (tool !== 'Skill') {
    const type = input.tool_input?.subagent_type || 'general-purpose';
    if (ev === 'PreToolUse') rows.push({ ...base, ev: 'begin', span: id, parent: run, kind: 'agent', span_kind: 'agent', subject: `agent:${type}`, title: String(input.tool_input?.description ?? type).slice(0, 60) });
    if (ev === 'PostToolUse') rows.push({ ...base, ev: 'end', span: id, kind: 'agent', verdict: 'done' });
  }
  return rows.length === (seen ? 0 : 1) ? [] : rows;
}

async function main() {
  const file = eventsFile();
  if (!file) return;
  let raw = '';
  for await (const c of process.stdin) raw += c;
  const input = JSON.parse(raw);
  const marker = join(homedir(), '.config', 'loopforge', 'sessions', `${String(input.session_id).replace(/[^A-Za-z0-9-]/g, '')}`);
  const rows = rowsFor(input, { seen: existsSync(marker) });
  if (!rows.length) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  mkdirSync(dirname(marker), { recursive: true });
  if (!existsSync(marker)) writeFileSync(marker, '');
}

// Compared as URLs: a path with spaces is percent-encoded in import.meta.url.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(() => {}).finally(() => process.exit(0));

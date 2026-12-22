// The warehouse inventory: every skill, agent, plugin skill, loop and tool the
// config points at, with how often each was actually used (mined from Claude Code
// session transcripts), open observations against it, and coverage of the
// disciplines the owner cares about. Deterministic, local, no network.
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, createReadStream } from 'node:fs';
import { join, resolve, basename, dirname, relative } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import * as YAML from '../vendor/yaml.mjs';
import { SpecError } from './spec.mjs';
import { listLoops, standings, examProblems, ledger } from './loops.mjs';

const envx = (p) => (typeof p === 'string' ? p.replace(/\$\{([A-Z0-9_]+)\}/g, (_, v) => process.env[v] ?? `\${${v}}`) : p);
const home = (p) => { p = envx(p); return typeof p === 'string' && p.startsWith('~') ? join(homedir(), p.slice(1)) : p; };
const DAY = 86400e3;

export function loadConfig(path) {
  const abs = resolve(path);
  let c;
  try { c = YAML.parse(readFileSync(abs, 'utf8')) ?? {}; } catch (e) { throw new SpecError(`${abs}: ${e.message.split('\n')[0]}`); }
  const base = dirname(abs);
  const res = (p) => resolve(base, home(p));
  // A path ending in /* means every folder inside it (for id-named sync folders).
  const expand = (p) => (p.endsWith('/*') ? (existsSync(p.slice(0, -2)) ? readdirSync(p.slice(0, -2)).map((d) => join(p.slice(0, -2), d)).filter((d) => statSync(d).isDirectory()) : []) : [p]);
  const dirsOf = (list) => (list ?? []).flatMap((e) => (typeof e === 'string' ? expand(res(e)).map((dir) => ({ dir, prefix: '' })) : expand(res(e.dir)).map((dir) => ({ dir, prefix: e.prefix ?? '' }))));
  return {
    path: abs,
    skill_dirs: dirsOf(c.skill_dirs),
    builtin_agents: c.builtin_agents ?? [],
    agent_dirs: (c.agent_dirs ?? []).map(res),
    plugin_dirs: (c.plugin_dirs ?? []).flatMap((p) => expand(res(p))),
    loop_roots: (c.loop_roots ?? []).map(res),
    tools: (c.tools ?? []).map((t) => ({ ...t, path: t.path ? res(t.path) : undefined, match: t.match ?? t.name })),
    transcripts: c.transcripts ? res(c.transcripts) : null,
    observations: c.observations ? res(c.observations) : null,
    coverage: c.coverage ?? {},
    out_dir: res(c.out_dir ?? 'out'),
  };
}

// ---------- reading what exists ----------

function frontmatter(file) {
  const t = readFileSync(file, 'utf8');
  const m = t.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  try { return YAML.parse(m[1]) ?? {}; } catch {
    // Some frontmatter isn't strict YAML (unquoted colons). Fall back to key: value lines.
    return Object.fromEntries(m[1].split('\n').map((l) => l.match(/^([a-z_-]+):\s*(.*)$/i)).filter(Boolean).map((x) => [x[1], x[2]]));
  }
}

const firstSentence = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().split(/(?<=\.)\s/)[0].slice(0, 220);

function countScripts(dir, depth = 0) {
  if (depth > 4 || !existsSync(dir)) return 0;
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    if (e.isDirectory()) n += countScripts(join(dir, e.name), depth + 1);
    else if (/\.(mjs|js|cjs|ts|py|sh)$/.test(e.name)) n++;
  }
  return n;
}

function skillsIn(dir, kind, prefix = '') {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const d of readdirSync(dir)) {
    const f = join(dir, d, 'SKILL.md');
    if (!existsSync(f)) continue;
    const fm = frontmatter(f);
    const name = prefix + (fm.name ?? d);
    out.push({ id: `${kind}:${name}`, kind, name, path: join(dir, d), description: firstSentence(fm.description), scripts: countScripts(join(dir, d)) });
  }
  return out;
}

// Plugin caches nest as <marketplace>/<plugin>/<version>/skills/<skill>/SKILL.md.
// Keep only the newest version folder per plugin.
function pluginSkills(root) {
  const out = [];
  const walk = (d, depth) => {
    if (depth > 4 || !existsSync(d)) return;
    const skills = join(d, 'skills');
    if (existsSync(skills) && statSync(skills).isDirectory()) {
      const plugin = existsSync(join(d, '.claude-plugin', 'plugin.json')) ? JSON.parse(readFileSync(join(d, '.claude-plugin', 'plugin.json'), 'utf8')).name : basename(dirname(d));
      out.push({ plugin, dir: d, mtime: statSync(d).mtimeMs, skills: skillsIn(skills, 'plugin-skill', `${plugin}:`) });
      return;
    }
    for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walk(join(d, e.name), depth + 1);
  };
  walk(root, 0);
  const newest = {};
  for (const p of out) if (!newest[p.plugin] || p.mtime > newest[p.plugin].mtime) newest[p.plugin] = p;
  return Object.values(newest).flatMap((p) => p.skills);
}

function agentsIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const fm = frontmatter(join(dir, f));
    const name = fm.name ?? f.replace(/\.md$/, '');
    return { id: `agent:${name}`, kind: 'agent', name, path: join(dir, f), description: firstSentence(fm.description), model: fm.model ?? null };
  });
}

function loopsIn(root) {
  if (!existsSync(root)) return [];
  return listLoops(root).map((l) => {
    const st = standings(l);
    const ch = st.versions.champion ?? {};
    const days = {};
    for (const e of ledger(l)) if (e.event === 'score' || e.event === 'score-error') { const d = String(e.at).slice(0, 10); days[d] = (days[d] ?? 0) + 1; }
    return {
      _days: days,
      id: `loop:${l.name}`, kind: 'loop', name: l.name, path: l.root, description: l.purpose, loop_kind: l.kind,
      champion: Object.fromEntries(['train', 'holdout'].map((s) => [s, ch[s] ? `${ch[s].correct}/${ch[s].total}` : null])),
      exam_problems: examProblems(l).length,
      status: l.status ?? 'active',
      admitted: ledger(l).some((e) => e.event === 'admit'),
      examines: l.examines ?? null,
    };
  });
}

// ---------- usage, mined from transcripts ----------
// Each assistant line with a tool_use is parsed. Skill calls count by skill name,
// Agent/Task calls by subagent_type, Bash calls by any configured tool whose
// `match` string appears in the command. Results are cached per file by size and
// mtime, so a rerun only reads what changed.

function* toolUses(obj) {
  const content = obj?.message?.content;
  if (!Array.isArray(content)) return;
  for (const c of content) if (c && c.type === 'tool_use') yield c;
}

// A tool counts as used when the command runs it, not when it reads or greps its
// file: the match must follow an interpreter (node, python, bash, sh, npx) or sit
// at the start of a command.
const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function invokes(command, match) {
  const m = reEsc(match);
  const interp = new RegExp(`(?:^|[\\s;&|(])(?:node|python3?|bash|sh|npx|uv run)\\s+(?:-\\S+\\s+)*["']?\\S*${m}`);
  const start = new RegExp(`(?:^|[;&|(]\\s*|&&\\s*)["']?(?:\\S*/)?${m}(?:["'\\s]|$)`);
  return interp.test(command) || start.test(command);
}

export function usageKeys(tu, tools) {
  const keys = [];
  if (tu.name === 'Skill' && tu.input?.skill) keys.push(`skill:${tu.input.skill}`);
  else if ((tu.name === 'Agent' || tu.name === 'Task') && tu.input) keys.push(`agent:${tu.input.subagent_type || 'general-purpose'}`);
  else if (tu.name === 'Bash' && typeof tu.input?.command === 'string') {
    for (const t of tools) if (invokes(tu.input.command, t.match)) keys.push(`tool:${t.name}`);
  }
  return keys;
}

async function scanFile(file, tools) {
  const counts = {};
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"tool_use"')) continue;
    if (!(line.includes('"name":"Skill"') || line.includes('"name":"Agent"') || line.includes('"name":"Task"') || line.includes('"name":"Bash"'))) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.type !== 'assistant') continue;
    const day = String(obj.timestamp ?? '').slice(0, 10);
    for (const tu of toolUses(obj)) {
      for (const k of usageKeys(tu, tools)) {
        counts[k] ??= {};
        counts[k][day] = (counts[k][day] ?? 0) + 1;
      }
    }
  }
  return counts;
}

function jsonlFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) jsonlFiles(p, out);
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

export async function mineUsage(dir, tools, { cachePath, onProgress } = {}) {
  const toolsKey = tools.map((t) => `${t.name}=${t.match}`).sort().join('|');
  let cache = cachePath && existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
  if (cache.toolsKey !== toolsKey) cache = { toolsKey, files: {} };
  const files = jsonlFiles(dir);
  const seen = {};
  let scanned = 0;
  for (const f of files) {
    const st = statSync(f);
    const sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
    const prev = cache.files[f];
    seen[f] = prev && prev.sig === sig ? prev : { sig, counts: await scanFile(f, tools) };
    if (seen[f] !== prev) scanned++;
    if (onProgress && scanned && scanned % 200 === 0) onProgress(scanned, files.length);
  }
  cache.files = seen;
  if (cachePath) { mkdirSync(dirname(cachePath), { recursive: true }); writeFileSync(cachePath, JSON.stringify(cache)); }
  const total = {};
  for (const { counts } of Object.values(seen)) {
    for (const [k, days] of Object.entries(counts)) {
      total[k] ??= {};
      for (const [d, n] of Object.entries(days)) total[k][d] = (total[k][d] ?? 0) + n;
    }
  }
  return { usage: total, files: files.length, rescanned: scanned };
}

export function summarizeUsage(days, now = new Date()) {
  const cut30 = new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 10);
  const cut7 = new Date(now.getTime() - 7 * DAY).toISOString().slice(0, 10);
  let total = 0, d30 = 0, d7 = 0, last = null;
  for (const [d, n] of Object.entries(days ?? {})) {
    total += n;
    if (d >= cut30) d30 += n;
    if (d >= cut7) d7 += n;
    if (d && (!last || d > last)) last = d;
  }
  return { total, d30, d7, last_used: last };
}

// ---------- observations ----------

function openObservations(dir) {
  if (!dir || !existsSync(dir)) return null;
  const counts = {};
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
    const fm = frontmatter(join(dir, f));
    if ((fm.status ?? 'open') !== 'open') continue;
    const skills = Array.isArray(fm.skill) ? fm.skill : fm.skill ? [fm.skill] : [];
    for (const s of skills) counts[String(s)] = (counts[String(s)] ?? 0) + 1;
  }
  return counts;
}

// ---------- the catalog ----------

export async function buildCatalog(cfg, { now = new Date(), onProgress } = {}) {
  const items = [
    ...cfg.skill_dirs.flatMap((d) => skillsIn(d.dir, 'skill', d.prefix)),
    ...cfg.plugin_dirs.flatMap((d) => pluginSkills(d)),
    ...cfg.agent_dirs.flatMap((d) => agentsIn(d)),
    ...cfg.builtin_agents.map((name) => ({ id: `agent:${name}`, kind: 'agent', name, path: null, description: 'built into Claude Code', builtin: true })),
    ...cfg.loop_roots.flatMap((d) => loopsIn(d)),
    ...cfg.tools.map((t) => ({ id: `tool:${t.name}`, kind: 'tool', name: t.name, path: t.path ?? null, description: t.description ?? '', exists: t.path ? existsSync(t.path) : null })),
  ];
  // The same name can be installed twice (user and plugin); keep both, ids differ.
  let mined = { usage: {}, files: 0, rescanned: 0 };
  if (cfg.transcripts) mined = await mineUsage(cfg.transcripts, cfg.tools, { cachePath: join(cfg.out_dir, 'usage-cache.json'), onProgress });
  const obs = openObservations(cfg.observations);
  const usageFor = (it) => {
    if (it.kind === 'skill') return mined.usage[`skill:${it.name}`];
    if (it.kind === 'plugin-skill') return mined.usage[`skill:${it.name}`];
    if (it.kind === 'agent') return mined.usage[`agent:${it.name}`];
    if (it.kind === 'tool') return mined.usage[`tool:${it.name}`];
    if (it.kind === 'loop') return it._days;
    return null;
  };
  for (const it of items) {
    Object.assign(it, summarizeUsage(usageFor(it), now));
    delete it._days;
    it.observations_open = obs ? obs[it.name] ?? obs[it.name.split(':').pop()] ?? 0 : null;
  }
  // Trust: only an exam makes something proven. A loop is proven once admitted; a
  // skill, agent or tool once a loop that examines it is admitted. Anything with
  // an exam under way is "examining"; the rest is used or idle, never proven.
  const examiners = items.filter((it) => it.kind === 'loop' && it.examines && it.status !== 'retired');
  for (const it of items) {
    const ex = examiners.filter((l) => [it.name, it.id].includes(l.examines));
    if (it.kind === 'loop') it.trust = it.admitted ? 'proven' : it.status === 'candidate' ? 'examining' : it.d30 > 0 ? 'used' : 'idle';
    else it.trust = ex.some((l) => l.admitted) ? 'proven' : ex.length ? 'examining' : it.d30 > 0 ? 'used' : 'idle';
  }
  // Things that were used but aren't in the inventory: uninstalled, renamed, or a gap in the config.
  const known = new Set(items.map((it) => (it.kind === 'tool' ? `tool:${it.name}` : it.kind === 'agent' ? `agent:${it.name}` : `skill:${it.name}`)));
  const unknown = Object.entries(mined.usage).filter(([k]) => !known.has(k)).map(([k, days]) => ({ key: k, ...summarizeUsage(days, now) })).filter((u) => u.d30 > 0).sort((a, b) => b.d30 - a.d30);
  const coverage = Object.entries(cfg.coverage).map(([area, names]) => {
    const list = (names ?? []).map((n) => items.find((it) => it.name === n || it.id === n) ?? { name: n, missing: true });
    const present = list.filter((x) => !x.missing);
    return { area, items: list.map((x) => ({ name: x.name, missing: !!x.missing, d30: x.d30 ?? 0, trust: x.trust ?? null })), proven: present.filter((x) => x.trust === 'proven').length, status: present.length === 0 ? 'none' : present.some((x) => x.d30 > 0) ? 'used' : 'idle' };
  });
  return {
    built: now.toISOString(),
    transcripts: { files: mined.files, rescanned: mined.rescanned },
    counts: items.reduce((m, it) => ({ ...m, [it.kind]: (m[it.kind] ?? 0) + 1 }), {}),
    items: items.sort((a, b) => b.d30 - a.d30 || a.name.localeCompare(b.name)),
    unknown,
    coverage,
  };
}

// Compares against the newest earlier snapshot, so "what's new" needs no git history.
export function writeCatalog(cfg, catalog) {
  mkdirSync(cfg.out_dir, { recursive: true });
  const snaps = join(cfg.out_dir, 'snapshots');
  mkdirSync(snaps, { recursive: true });
  const day = catalog.built.slice(0, 10);
  const prior = readdirSync(snaps).filter((f) => /^catalog-\d{4}-\d{2}-\d{2}\.json$/.test(f) && f < `catalog-${day}.json`).sort().pop();
  if (prior) {
    const before = new Set(JSON.parse(readFileSync(join(snaps, prior), 'utf8')).items.map((i) => i.id));
    const now = new Set(catalog.items.map((i) => i.id));
    catalog.changes = { since: prior.slice(8, 18), added: [...now].filter((x) => !before.has(x)), removed: [...before].filter((x) => !now.has(x)) };
  } else catalog.changes = null;
  const text = JSON.stringify(catalog, null, 2);
  writeFileSync(join(snaps, `catalog-${day}.json`), text);
  writeFileSync(join(cfg.out_dir, 'catalog.json'), text);
  return join(cfg.out_dir, 'catalog.json');
}

export function catalogMarkdown(cat) {
  const L = [`# Inventory, ${cat.built.slice(0, 10)}`, ''];
  L.push(Object.entries(cat.counts).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ') + `. Usage from ${cat.transcripts.files} session files.`, '');
  if (cat.changes) L.push(`Since ${cat.changes.since}: ${cat.changes.added.length} added${cat.changes.added.length ? ` (${cat.changes.added.join(', ')})` : ''}, ${cat.changes.removed.length} removed.`, '');
  L.push('| Kind | Name | Uses 30d | Uses 7d | Last used | Open obs | Scripts |', '|---|---|---|---|---|---|---|');
  for (const it of cat.items) L.push(`| ${it.kind} | ${it.name} | ${it.d30} | ${it.d7} | ${it.last_used ?? 'never'} | ${it.observations_open ?? ''} | ${it.scripts ?? ''} |`);
  if (cat.coverage.length) {
    L.push('', '## Coverage', '', '| Area | Status | Items |', '|---|---|---|');
    for (const c of cat.coverage) L.push(`| ${c.area} | ${c.status} | ${c.items.map((i) => (i.missing ? `~~${i.name}~~` : `${i.name} (${i.d30})`)).join(', ') || 'nothing yet'} |`);
  }
  if (cat.unknown.length) {
    L.push('', '## Used in the last 30 days but not in the inventory', '');
    for (const u of cat.unknown.slice(0, 30)) L.push(`- ${u.key}: ${u.d30}`);
  }
  return L.join('\n') + '\n';
}

// ---------- history: past sessions as runs, for the Gantt ----------
// Each session file in the window becomes one run: its bar runs from its first to
// its last timestamp, each agent it started is a child bar (tool call to result),
// and each skill or tool it engaged is a mark inside it. Shaped like
// spans.buildRuns() roots so the same chart draws both.
function firstAsk(obj) {
  const c = obj?.message?.content;
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x?.type === 'text').map((x) => x.text).join(' ') : '';
  const t = text.replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return t && !t.startsWith('<') && !t.startsWith('[') ? t.slice(0, 90) : null;
}

export async function sessionRun(file, tools) {
  const run = { id: `session:${basename(file, '.jsonl')}`, kind: 'task', subject: 'session', state: 'done', rolled: 'pass', children: [], after: [], waits_on: [], history: true, project: basename(dirname(file)) };
  const open = new Map();
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"timestamp"')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const ts = obj.timestamp;
    if (!ts) continue;
    run.start = run.start && run.start < ts ? run.start : ts;
    run.end = run.end && run.end > ts ? run.end : ts;
    if (obj.type === 'user' && !run.title && !obj.isMeta && !obj.isSidechain) run.title = firstAsk(obj);
    if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
      for (const c of obj.message.content) if (c?.type === 'tool_result' && open.has(c.tool_use_id)) { const s = open.get(c.tool_use_id); s.end = ts; s.state = c.is_error ? 'error' : 'done'; open.delete(c.tool_use_id); }
    }
    if (obj.type !== 'assistant') continue;
    for (const tu of toolUses(obj)) {
      for (const k of usageKeys(tu, tools)) {
        if (k.startsWith('agent:')) {
          const s = { id: `${run.id}:${tu.id}`, parent: run.id, kind: 'agent', subject: k, title: String(tu.input?.description ?? k).slice(0, 60), start: ts, state: 'running', children: [], after: [], waits_on: [] };
          run.children.push(s); open.set(tu.id, s);
        } else run.children.push({ id: `${run.id}:${tu.id}:${k}`, parent: run.id, kind: k.split(':')[0], subject: k, start: ts, end: ts, state: 'point', point: true, children: [], after: [], waits_on: [] });
      }
    }
  }
  run.title = run.title ?? run.project;
  return run.start ? run : null;
}

export async function sessionHistory(dir, tools, { days = 7, now = new Date(), limit = 60 } = {}) {
  const cutoff = now.getTime() - days * 86400e3;
  const files = jsonlFiles(dir).filter((f) => !f.includes('/subagents/')).map((f) => ({ f, m: statSync(f).mtimeMs })).filter((x) => x.m >= cutoff).sort((a, b) => b.m - a.m);
  const runs = [];
  for (const { f } of files) {
    const r = await sessionRun(f, tools);
    // A session that engaged nothing has nothing to show on this chart.
    if (r && r.children.length) runs.push(r);
    if (runs.length >= limit) break;
  }
  return { built: now.toISOString(), days, runs };
}

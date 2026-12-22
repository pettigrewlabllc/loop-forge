// Which version of a page a vote was about.
//
// A page changes after it is graded: the button moves, the picture is swapped.
// A vote on the old page says nothing about the new one, so every vote and label
// records the screenshot it judged ("seen"), and only votes on the page as it is
// now are counted. (Observed: a page's store buttons moved up two hours after a
// correct "fail"; newer votes and the script check then looked like
// disagreements with it.)
//
// Comparing file hashes alone is not enough: an animated first screen never
// captures the same bytes twice. So an id is the hash, and when two ids differ
// their fingerprints (a coarse grid of brightness) decide whether the page
// really changed. Fingerprints are kept in grader/shots.json beside the votes,
// because screenshots themselves are usually not committed.
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { join, dirname } from 'node:path';

const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const COLS = 12;
const CELL = 1 / COLS;   // cells are square: as tall as they are wide

// ---------- reading a PNG (8-bit, not interlaced: what browsers write) ----------
function decode(buf) {
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), depth = buf[24], type = buf[25], lace = buf[28];
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[type];
  if (depth !== 8 || !ch || lace) return null;
  const parts = [];
  for (let o = 8; o + 8 <= buf.length;) { const n = buf.readUInt32BE(o); if (buf.toString('latin1', o + 4, o + 8) === 'IDAT') parts.push(buf.subarray(o + 8, o + 8 + n)); o += n + 12; }
  const raw = inflateSync(Buffer.concat(parts)), row = w * ch, px = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)], s = y * (row + 1) + 1, d = y * row;
    for (let i = 0; i < row; i++) {
      const a = i >= ch ? px[d + i - ch] : 0, b = y ? px[d + i - row] : 0, c = y && i >= ch ? px[d + i - row - ch] : 0;
      let p = 0;
      if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) { const q = a + b - c, x = Math.abs(q - a), z = Math.abs(q - b), t = Math.abs(q - c); p = x <= z && x <= t ? a : z <= t ? b : c; }
      px[d + i] = raw[s + i] + p;
    }
  }
  return { w, h, ch, px };
}

// "<height as a multiple of width, x100>:<one hex digit of brightness per cell>"
export function fingerprint(file) {
  let img = null;
  try { img = decode(readFileSync(file)); } catch { /* not a readable PNG */ }
  if (!img) return null;
  const { w, h, ch, px } = img, size = w * CELL, rowsN = Math.max(1, Math.round(h / size));
  let out = '';
  for (let r = 0; r < rowsN; r++) for (let c = 0; c < COLS; c++) {
    const y0 = Math.floor(r * size), y1 = Math.min(h, Math.floor((r + 1) * size)), x0 = Math.floor(c * size), x1 = Math.min(w, Math.floor((c + 1) * size));
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const o = (y * w + x) * ch; sum += ch < 3 ? px[o] : 0.3 * px[o] + 0.59 * px[o + 1] + 0.11 * px[o + 2]; n++; }
    out += Math.min(15, Math.floor((n ? sum / n : 0) / 16)).toString(16);
  }
  return `${Math.round((h / w) * 100)}:${out}`;
}

// Share of cells that changed clearly (0 to 1); 1 when the shapes don't match.
export function changed(a, b) {
  if (a === b) return 0;
  const [ha, ga] = a.split(':'), [hb, gb] = b.split(':');
  if (Math.abs(ha - hb) / Math.max(ha, hb) > 0.02) return 1;
  const n = Math.min(ga.length, gb.length);
  let d = 0;
  for (let i = 0; i < n; i++) if (Math.abs(parseInt(ga[i], 16) - parseInt(gb[i], 16)) >= 2) d++;
  return d / n;
}

// Measured on 17 captures of a page with an animated first screen and on pages
// that were really redesigned: animation moved at most 8.3% of the cells, a
// redesign at least 24%. A change smaller than this (one word, a button nudged
// a few pixels) is not noticed: re-grade by hand after one of those.
export const CHANGED = 0.12;
export const LOOKS = ['first-screen', 'whole-page'];

// ---------- captures ----------
const ls = (d) => { try { return readdirSync(d); } catch { return []; } };
const cache = new Map();
function cached(kind, file, make) {
  let st; try { st = statSync(file); } catch { return null; }
  const k = `${kind}|${file}|${st.mtimeMs}|${st.size}`;
  if (!cache.has(k)) cache.set(k, make(file));
  return cache.get(k);
}
const sha = (f) => cached('sha', f, (x) => createHash('sha256').update(readFileSync(x)).digest('hex'));
const print = (f) => (f ? cached('fp', f, fingerprint) : null);

function captureIn(runDir, id) {
  const d = join(runDir, 'shots'), shot = join(d, `${id}.png`);
  if (!existsSync(shot)) return null;
  const tiles = ls(d).filter((f) => f.startsWith(`${id}-full-`) && /-full-\d+\.png$/.test(f)).sort().map((f) => join(d, f));
  const full = join(d, `${id}-full.png`);
  return { shot, tiles, full: existsSync(full) ? full : null };
}
// A whole-page picture only counts as evidence when it was captured with its
// slices: older captures didn't scroll first, so their height was unreliable.
const describe = (c) => ({
  id: createHash('sha256').update(sha(c.shot) + (c.tiles.length && c.full ? sha(c.full) : '')).digest('hex').slice(0, 12),
  get first() { return print(c.shot); },
  get full() { return c.tiles.length ? print(c.full) : null; },
});

// The page as it is now: the newest capture by any loop in the same root, so
// two loops never talk about two versions. The slices may come from an older
// capture only when that capture is still the same page.
export function currentCapture(loop, id) {
  if (!CASE_ID.test(id)) return null;
  const root = dirname(loop.root), all = [];
  for (const l of ls(root)) for (const r of ls(join(root, l, 'runs'))) {
    if (r.startsWith('.')) continue;
    const c = captureIn(join(root, l, 'runs', r), id);
    if (c) all.push({ ...c, run: r, from: `${l}/${r}` });
  }
  if (!all.length) return null;
  all.sort((a, b) => (a.run < b.run ? 1 : a.run > b.run ? -1 : b.tiles.length - a.tiles.length || (a.from < b.from ? -1 : 1)));
  const top = all[0];
  if (top.tiles.length) return top;
  const d = describe(top);
  return all.find((c) => c.tiles.length && samePage(describe(c), d, 'first-screen')) ?? top;
}

// ---------- the same page? ----------
export function samePage(a, b, looksAt = 'whole-page') {
  if (a.id === b.id) return true;
  if (!a.first || !b.first || changed(a.first, b.first) > CHANGED) return false;
  return looksAt === 'first-screen' || !a.full || !b.full || changed(a.full, b.full) <= CHANGED;
}

const regFile = (loop) => join(loop.root, 'grader', 'shots.json');
const registry = (loop) => { try { return JSON.parse(readFileSync(regFile(loop), 'utf8')); } catch { return {}; } };

// Remember a capture and return its id: what a vote or label carries as "seen".
export function stamp(loop, id, capture = currentCapture(loop, id)) {
  if (!capture) return null;
  const d = describe(capture), reg = registry(loop);
  if (!reg[d.id]) {
    reg[d.id] = { case: id, first: d.first, full: d.full, from: capture.from ?? null };
    mkdirSync(join(loop.root, 'grader'), { recursive: true });
    writeFileSync(regFile(loop), JSON.stringify(reg, null, 1) + '\n');
  }
  return d.id;
}

// A test for "was this about the page we mean?". The page we mean is the one a
// label was given on (ref), or the page as it is now. With no screenshots at
// all there is nothing to compare, so everything counts; where there are some,
// a vote that doesn't say what it saw does not count.
export function matcher(loop, id, ref = null) {
  const reg = registry(loop), looks = loop.looks_at ?? 'whole-page';
  let target = null;
  if (ref) target = reg[ref] ? { id: ref, ...reg[ref] } : { id: ref };
  else { const c = currentCapture(loop, id); if (c) target = describe(c); }
  const same = (d) => !target || samePage(d, target, looks);
  return {
    seen: (s) => !target || (!!s && same(reg[s] ? { ...reg[s], id: s } : { id: s })),
    run: (dir) => { const c = captureIn(dir, id); return !c || same(describe(c)); },
  };
}

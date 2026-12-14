// Executable exit criteria. Same input, same answer, every time.
import { execFileSync } from 'node:child_process';

const words = (t) => (t.match(/[A-Za-z0-9'’-]+/g) ?? []);
const sentences = (t) => t.split(/(?<=[.!?])\s+|\n{2,}/).map((s) => s.trim()).filter((s) => words(s).length > 0);

function syllables(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const groups = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

// Flesch-Kincaid grade level.
export function readingGrade(text) {
  const w = words(text);
  const s = sentences(text);
  if (w.length === 0 || s.length === 0) return 0;
  const syl = w.reduce((n, x) => n + syllables(x), 0);
  return +(0.39 * (w.length / s.length) + 11.8 * (syl / w.length) - 15.59).toFixed(1);
}

// Strip markdown syntax that would skew word and sentence counts.
export function plainText(md) {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

export function runCheck(check, text, { file } = {}) {
  const [kind, arg] = Object.entries(check)[0];
  const plain = plainText(text);
  switch (kind) {
    case 'max_words': {
      const n = words(plain).length;
      return { pass: n <= arg, evidence: `${n} words (max ${arg})` };
    }
    case 'min_words': {
      const n = words(plain).length;
      return { pass: n >= arg, evidence: `${n} words (min ${arg})` };
    }
    case 'must_include': {
      const lower = plain.toLowerCase();
      const missing = arg.filter((p) => !lower.includes(String(p).toLowerCase()));
      return { pass: missing.length === 0, evidence: missing.length ? `missing: ${missing.join(', ')}` : 'all present' };
    }
    case 'must_not_match': {
      const hits = [];
      for (const pattern of arg) {
        const m = plain.match(new RegExp(pattern, 'i'));
        if (m) hits.push(`/${pattern}/ matched "${m[0].trim()}"`);
      }
      return { pass: hits.length === 0, evidence: hits.length ? hits.join('; ') : 'no matches' };
    }
    case 'max_sentence_words': {
      const longest = sentences(plain).reduce((a, s) => (words(s).length > words(a).length ? s : a), '');
      const n = words(longest).length;
      return { pass: n <= arg, evidence: `longest sentence ${n} words (max ${arg})${n > arg ? `: "${longest.slice(0, 80)}…"` : ''}` };
    }
    case 'max_reading_grade': {
      const g = readingGrade(plain);
      return { pass: g <= arg, evidence: `grade ${g} (max ${arg})` };
    }
    case 'command': {
      if (!file) return { pass: false, evidence: 'command check needs an output file' };
      const argv = (Array.isArray(arg) ? arg : String(arg).split(' ')).map((a) => a.replaceAll('{file}', file));
      try {
        const out = execFileSync(argv[0], argv.slice(1), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
        return { pass: true, evidence: out.trim().slice(0, 300) || 'exit 0' };
      } catch (e) {
        return { pass: false, evidence: `exit ${e.status ?? '?'}: ${String(e.stdout || e.stderr || e.message).trim().slice(0, 300)}` };
      }
    }
    default:
      throw new Error(`unknown check kind ${kind}`);
  }
}

export function runChecks(criteria, text, opts) {
  return criteria.criteria
    .filter((c) => c.kind === 'check')
    .map((c) => ({ id: c.id, kind: 'check', ...runCheck(c.check, text, opts) }));
}

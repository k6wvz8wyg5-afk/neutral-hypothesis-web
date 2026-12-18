// Pure helpers for the "Raga not set" status (no DOM, no storage).
// The no-raga sentence is the exact text thrown by song-exercises.js pathsFor(); the tests compare against the live generator output.
export const NO_RAGA_ISSUE = 'Resolve this song’s ascending and descending raga paths first.';
export const NO_RAGA_PLAIN = 'Name the raga or declare its ascending and descending paths in your note.';
const SWARA_NAMES = new Set(['S', 'R1', 'R2', 'R3', 'G1', 'G2', 'G3', 'M1', 'M2', 'P', 'D1', 'D2', 'D3', 'N1', 'N2', 'N3']);
const ASCENT_KEYS = new Set(['arohanam', 'arohana', 'ascending', 'ascending path', 'scale ascending']);

export const isNoRagaIssue = text => text === NO_RAGA_ISSUE;
export const plainIssueText = text => (isNoRagaIssue(text) ? NO_RAGA_PLAIN : text);

// Lesson-level lines that state the same missing raga (music.js prepareLesson and source-studies.js). They are removed from the
// amber list only when the Raga-not-set status is shown; the lesson data itself is not changed.
export const RAGA_MISSING_LESSON_ISSUES = [
  'Raga unresolved. Explicit numbered swaras can play as nominal pitches; generic variants, varisais and missing-section studies need a resolved raga.',
  'Resolve the source raga before reading its declared study notation.',
];
export const withoutRagaMissingIssues = (issues, noRaga) => (noRaga ? issues.filter(text => !RAGA_MISSING_LESSON_ISSUES.includes(text)) : issues);

// Separates the no-raga condition (shown as a neutral status) from real exercise issues (kept in the amber list).
export function splitRagaIssues(issues) {
  const list = Array.isArray(issues) ? issues : typeof issues === 'string' ? [issues] : [];
  return { noRaga: list.some(isNoRagaIssue), others: list.filter(text => !isNoRagaIssue(text)) };
}

// Catalog ascending label in the same form as parseAscentLabel output, e.g. "S R3 G3 M1 P D3 N3 S'".
export function catalogAscentLabel(profile) {
  if (!Array.isArray(profile?.ascending) || !profile.ascending.length) return null;
  return profile.ascending.map(n => n.name + (n.octave > 0 ? "'".repeat(n.octave) : n.octave < 0 ? '.'.repeat(-n.octave) : '')).join(' ');
}

const stripMarks = text => String(text).normalize('NFD').replace(/[\u0300-\u036f\u0323]/g, '').toLowerCase().trim();

// Parses one note line as an ascending path. Accepts "Ascending: S R3 ..." and a title-style
// "ārohaṇa S R₃ ... Ṡ[a]" (key as first word). Returns a label, or null when the line is not a complete,
// unambiguous ascending path. Dot above (Ṡ) marks the upper octave; dot below marks the lower octave.
export function parseAscentLabel(line) {
  const raw = String(line ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  let pathText = null;
  const colon = raw.match(/^([^:=：＝]+)[:=：＝](.*)$/);
  if (colon && ASCENT_KEYS.has(stripMarks(colon[1]))) pathText = colon[2];
  else {
    const words = raw.split(' ');
    for (const length of [2, 1]) {
      if (words.length > length && ASCENT_KEYS.has(stripMarks(words.slice(0, length).join(' ')))) { pathText = words.slice(length).join(' '); break; }
    }
  }
  if (pathText === null) return null;
  const tokens = pathText.replace(/\[[^\]]*\]/g, ' ').split(/[\s,]+/).filter(Boolean);
  if (tokens.length < 3) return null;
  const labels = [];
  for (const token of tokens) {
    const decomposed = token.normalize('NFKD');
    const marker = decomposed.match(/['’.]+$/)?.[0] ?? '';
    // Each upper-octave mark (' ’ or combining dot above) and lower-octave mark (. or combining dot below) is counted, so S', S'' and S’’ stay distinct.
    const upper = (marker.match(/['’]/g) ?? []).length + (decomposed.match(/\u0307/g) ?? []).length;
    const lower = (marker.match(/\./g) ?? []).length + (decomposed.match(/\u0323/g) ?? []).length;
    if (upper && lower) return null;
    const base = decomposed.replace(/[\u0300-\u036f\u0323]/g, '').replace(/['’.]+$/, '').toUpperCase();
    if (!SWARA_NAMES.has(base)) return null;
    labels.push(base + "'".repeat(upper) + '.'.repeat(lower));
  }
  return labels.join(' ');
}

// Suggests a catalog raga only when all parsed ascending lines give one label and exactly one catalog raga has that same label.
// No parsed line, conflicting labels, zero matches or several matches give no suggestion.
export function ragaSuggestionFromLines(lines, catalog = []) {
  const labels = new Set(lines.map(parseAscentLabel).filter(Boolean));
  if (labels.size !== 1) return null;
  const [label] = labels;
  const matches = catalog.filter(profile => catalogAscentLabel(profile) === label);
  return matches.length === 1 ? matches[0].name : null;
}

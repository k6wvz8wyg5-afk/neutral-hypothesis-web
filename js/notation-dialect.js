// v36 notation dialect helpers: octave-marker normalisation, dot-line alignment, HTML paste conversion, header parsing and octave labels.
// Pure functions. No dependency on music.js (music.js imports this module).
const SWARA_CLASS = '[SRGMPDNsrgmpdn]';
const SWARA_TOKEN_END = '(?=$|[\\s|,;:)\\-])';
const LABEL_KEYS = Object.freeze({
  raga: ['raga', 'ragam', 'raagam'],
  arohana: ['aro', 'aroh', 'arohana', 'arohanam', 'aarohana', 'aarohanam', 'aa'],
  avarohana: ['ava', 'avaroh', 'avarohana', 'avarohanam', 'av'],
  tala: ['tala', 'talam', 'thalam'],
  title: ['title'],
});
const SECTION_NAMES = Object.freeze([
  ['Pallavi', ['pallavi']],
  ['Anupallavi', ['anupallavi', 'anupallavee']],
  ['Charanam', ['charanam', 'caranam', 'charana']],
  ['Chitta Swaras', ['chitta swaras', 'chittaswaras', 'chitta swaram', 'chittaswaram']],
]);
const foldKey = text => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Canonical ASCII octave markers: mandra = trailing '.', tara = trailing "'", two marks = two steps.
 * The mark follows any variant digit (Ṇ3 -> N3.). Only token boundaries are changed for the ASCII alternates.
 */
export function normalizeOctaveMarkers(text, { underscoreMandra = false } = {}) {
  let t = String(text ?? '').normalize('NFD');
  // Decomposed input may place the dot before the variant digit (N + dot-below + 3); move the marks after the digit first.
  t = t.replace(new RegExp(`(${SWARA_CLASS})([\\u0307\\u0308\\u0323\\u0324]+)(\\d?)`, 'g'), (_, l, marks, d) => l + d + marks);
  t = t.replace(new RegExp(`(${SWARA_CLASS})(\\d?)\\u0323\\u0323`, 'g'), '$1$2..');
  t = t.replace(new RegExp(`(${SWARA_CLASS})(\\d?)\\u0324`, 'g'), '$1$2..');
  t = t.replace(new RegExp(`(${SWARA_CLASS})(\\d?)\\u0323`, 'g'), '$1$2.');
  t = t.replace(new RegExp(`(${SWARA_CLASS})(\\d?)\\u0307\\u0307`, 'g'), "$1$2''");
  t = t.replace(new RegExp(`(${SWARA_CLASS})(\\d?)\\u0308`, 'g'), "$1$2''");
  t = t.replace(new RegExp(`(${SWARA_CLASS})(\\d?)\\u0307`, 'g'), "$1$2'");
  t = t.replace(new RegExp(`(^|[\\s|])\\.(${SWARA_CLASS}\\d?)${SWARA_TOKEN_END}`, 'g'), '$1$2.');
  t = t.replace(new RegExp(`(^|[\\s|])'(${SWARA_CLASS}\\d?)${SWARA_TOKEN_END}`, 'g'), "$1$2'");
  t = t.replace(new RegExp(`(^|[\\s|])\\*(${SWARA_CLASS}\\d?)${SWARA_TOKEN_END}`, 'g'), "$1$2'");
  t = t.replace(new RegExp(`(${SWARA_CLASS}\\d?)(?:"|\\^|\\*)${SWARA_TOKEN_END}`, 'g'), "$1'");
  if (underscoreMandra) t = t.replace(new RegExp(`(${SWARA_CLASS}\\d?)_(?=$|[\\s|])`, 'g'), '$1.');
  // G1: a standalone '+' between groups (case-octave rows such as 's r g m p d n + S R G + n.') is a bar separator, like '|'.
  t = t.replace(/(^|\s)\+(?=\s|$)/g, '$1|');
  return t.normalize('NFC');
}

/** Dialect detection. Returns { style: 'case-octave'|'kriti'|'plain', confidence (0..1), reasons: string[] }. */
export function detectDialect(text) {
  const tokens = normalizeOctaveMarkers(text).split(/[\s|]+/).filter(Boolean);
  const count = re => tokens.filter(t => re.test(t)).length;
  const upper = count(/^[SRGMPDN]\d?$/);
  const lower = count(/^[srgmpdn]\d?$/);
  const lowerMandra = count(/^[srgmpdn]\d?\.$/);
  const upperMarked = count(/^[SRGMPDN]\d?['.]$/);
  const reasons = [];
  if (upper >= 2 && lower >= 2 && lowerMandra >= 1) {
    reasons.push(`${upper} uppercase, ${lower} lowercase swaras and ${lowerMandra} lowercase mandra-marked swaras`);
    return { style: 'case-octave', confidence: Math.min(1, 0.6 + 0.1 * Math.min(lowerMandra, 4)), reasons };
  }
  if (upper >= 2 && lower === 0 && upperMarked >= 1) {
    reasons.push(`${upper} uppercase swaras with ${upperMarked} register-marked`);
    return { style: 'kriti', confidence: 0.6, reasons };
  }
  reasons.push(lower ? 'lowercase letters without a mandra-marked case-octave signal' : 'no dialect signal');
  return { style: 'plain', confidence: 0, reasons };
}

// HTML conversion. One element rule set (htmlElementText) and one walk serve two parsers: the browser's DOMParser, and a small
// built-in tree builder used where DOMParser is missing (Node tests). The same markup therefore gives the same text on both paths.
const isSwaraLetters = text => /^[SRGMPDNsrgmpdn]+$/.test(text.trim());
const markOverline = text => text.replace(new RegExp(SWARA_CLASS, 'g'), "$&'");
// Digits written after a marker in the source flow (N. then 3) are reordered to N3. so the octave mark stays at token end.
const reorderMarks = text => text.replace(/([SRGMPDNsrgmpdn])([.']+)(\d)/g, '$1$3$2');
const tidy = text => text.split('\n').map(l => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
// Class words (split on any non-letter, so "tara-swara" and "dot-above" both give words) that mark register.
const TARA_WORDS = new Set(['tara', 'upper', 'high', 'above']);
const MANDRA_WORDS = new Set(['mandra', 'lower', 'low', 'below']);
const BLOCK_TAGS = ['P', 'DIV', 'TR', 'LI', 'H1', 'H2', 'H3', 'H4'];

/**
 * Shared element rule. tag: upper-case tag name; style: lower-case style attribute; cls: class attribute;
 * inner: converted text of the children; prevText: text of the immediately preceding text node ('' when none).
 */
// F2: one register mark per swara token. An element that wraps several swaras (for example <span class="tara">S R1 G3</span>)
// marks every token inside it; whitespace and punctuation inside the element are kept. A token that already carries the mark is left alone,
// so nested elements do not double-mark.
const SWARA_TOKEN_RE = /(^|[\s|,;:(\-])([SRGMPDNsrgmpdn]\d?)([.']*)(?=$|[\s|,;:)\-])/g;
const hasSwaraToken = text => new RegExp(SWARA_TOKEN_RE.source).test(text);
const swaraSpan = text => hasSwaraToken(text) && /^[\sSRGMPDNsrgmpdn\d.'|,;\-]*$/.test(text);
export function markSwaraTokens(text, mark) {
  return text.replace(SWARA_TOKEN_RE, (m, lead, tok, marks) => (marks.includes(mark) ? m : lead + tok + marks + mark));
}
// Mark a swara span token by token; other element text keeps the v35 rule (whitespace removed, mark appended once).
const applyMark = (s, mark) => (swaraSpan(s) ? markSwaraTokens(s, mark) : s.endsWith(mark) ? s : s.replace(/\s+/g, '') + mark);
export function htmlElementText({ tag, style = '', cls = '', inner = '', prevText = '' }) {
  let s = inner;
  // F1/G1: a subscript right after a swara letter is the mandra mark; a digit inside it is the variant (N<sub>3</sub> -> N3.).
  if (tag === 'SUB' && /[SRGMPDNsrgmpdn]\s*$/.test(prevText) && /^[\s0-9.]+$/.test(s)) return s.replace(/[\s.]/g, '') + '.';
  if (tag === 'SUB') return swaraSpan(s) ? markSwaraTokens(s, '.') : s;
  if (tag === 'SUP') return swaraSpan(s) ? markSwaraTokens(s, "'") : s;
  // K1: underline (<u> or text-decoration underline) is the mandra (dot-below) mark, on both parser paths.
  const underline = tag === 'U' || style.includes('underline');
  if (style.includes('overline')) s = swaraSpan(s) ? markSwaraTokens(s, "'") : markOverline(s.replace(/\s+/g, ''));
  const words = String(cls).toLowerCase().split(/[^a-z]+/).filter(Boolean);
  // A register mark is added once per token: an overline style plus a tara class is one tara mark, not two.
  if (underline || words.some(w => MANDRA_WORDS.has(w))) s = applyMark(s, '.');
  if (words.some(w => TARA_WORDS.has(w))) s = applyMark(s, "'");
  if (BLOCK_TAGS.includes(tag)) return s + '\n';
  return s;
}

/** Walk over DOM-like nodes (nodeType, nodeValue, tagName, getAttribute, childNodes, previousSibling). */
function walkNode(node) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1) return '';
  const tag = node.tagName.toUpperCase();
  if (['SCRIPT', 'STYLE'].includes(tag)) return '';
  if (tag === 'BR') return '\n';
  const style = (node.getAttribute('style') || '').toLowerCase();
  const cls = String(node.getAttribute('class') || '');
  const inner = [...node.childNodes].map(walkNode).join('');
  const prevText = node.previousSibling && node.previousSibling.nodeType === 3 ? node.previousSibling.nodeValue : '';
  return htmlElementText({ tag, style, cls, inner, prevText });
}
const convertTree = root => tidy(reorderMarks(walkNode(root)));

// Built-in tree builder (fallback). Handles the tags used in notation paste; not a full HTML5 parser.
const VOID_TAGS = new Set(['BR', 'IMG', 'HR', 'META', 'LINK', 'INPUT', 'WBR', 'AREA', 'BASE', 'COL', 'EMBED', 'SOURCE', 'TRACK', 'PARAM']);
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decodeEntities = s => s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
  if (e[0] === '#') {
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  }
  return NAMED_ENTITIES[e.toLowerCase()] ?? m;
});
function fallbackElement(tagName, attrText) {
  const attrs = new Map();
  for (const m of String(attrText).matchAll(/([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    attrs.set(m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return { nodeType: 1, tagName: tagName.toUpperCase(), childNodes: [], previousSibling: null, getAttribute: n => (attrs.has(n) ? attrs.get(n) : null) };
}
function fallbackAppend(parent, child) {
  child.previousSibling = parent.childNodes[parent.childNodes.length - 1] ?? null;
  parent.childNodes.push(child);
}
function buildFallbackTree(source) {
  const root = fallbackElement('BODY', '');
  const stack = [root];
  const top = () => stack[stack.length - 1];
  for (const token of source.match(/<[^>]*>|[^<]+|</g) ?? []) {
    if (token.length === 1 || token[0] !== "<") { fallbackAppend(top(), { nodeType: 3, nodeValue: decodeEntities(token) }); continue; }
    if (token.startsWith("<!")) continue;
    const close = token.match(/^<\/\s*([a-zA-Z][\w-]*)/);
    if (close) {
      const name = close[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tagName === name) { stack.length = i; break; }
      continue;
    }
    const open = token.match(/^<([a-zA-Z][\w-]*)([\s\S]*?)\/?>$/);
    if (!open) { fallbackAppend(top(), { nodeType: 3, nodeValue: decodeEntities(token) }); continue; }
    const name = open[1].toUpperCase();
    // Implied end tags: a block-level start tag closes an open P (and LI/TR close their own kind).
    if (BLOCK_TAGS.includes(name) && top().tagName === 'P') stack.pop();
    if (['LI', 'TR'].includes(name) && top().tagName === name) stack.pop();
    const el = fallbackElement(name, open[2]);
    fallbackAppend(top(), el);
    if (!VOID_TAGS.has(name) && !/\/\s*>$/.test(token)) stack.push(el);
  }
  return root;
}

/**
 * HTML paste to notation text. parser: 'auto' (DOMParser when present, else the built-in tree builder) or 'fallback' (forces the built-in builder).
 */
export function htmlNotationToText(html, { parser = 'auto' } = {}) {
  const source = String(html ?? '');
  if (parser !== 'fallback' && typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    return convertTree(doc.body ?? doc.documentElement);
  }
  const cleaned = source.replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  return convertTree(buildFallbackTree(cleaned));
}

/**
 * Attach dot-only lines to the swara line directly below (dot line above it = tara) or above (dot line below it = mandra), by column.
 * Dot lines are blanked, not removed, so line numbering is unchanged. Returns { lines, attached }.
 */
export function alignDotLines(lines) {
  const out = [...lines];
  let attached = 0;
  const isDotLine = l => /^[\s.·•]*[.·•][\s.·•]*$/.test(l);
  const hasSwara = l => /(^|[\s|])[SRGMPDNsrgmpdn]\d?['.]*(?=$|[\s|])/.test(l);
  for (let i = 0; i < out.length; i++) {
    if (!isDotLine(out[i])) continue;
    const below = i + 1 < out.length && hasSwara(out[i + 1]) && !isDotLine(out[i + 1]);
    const above = i - 1 >= 0 && hasSwara(out[i - 1]) && !isDotLine(out[i - 1]);
    if (!below && !above) continue;
    const target = below ? i + 1 : i - 1;
    const marker = below ? "'" : '.';
    const dots = [...out[i].matchAll(/[.·•]/g)].map(m => m.index);
    const row = out[target];
    const tokens = [...row.matchAll(/\S+/g)].map(m => ({ start: m.index, end: m.index + m[0].length, text: m[0] }));
    const add = new Map();
    for (const col of dots) {
      const hit = tokens.find(t => /^[SRGMPDNsrgmpdn]\d?['.]*$/.test(t.text) && col >= t.start - 1 && col <= t.end);
      if (hit && !/['.]$/.test(hit.text)) { add.set(hit.start, (add.get(hit.start) ?? '') + marker); attached++; }
    }
    if (add.size) {
      let rebuilt = '', cursor = 0;
      for (const t of tokens) {
        rebuilt += row.slice(cursor, t.end) + (add.get(t.start) ?? '');
        cursor = t.end;
      }
      out[target] = rebuilt + row.slice(cursor);
    }
    out[i] = '';
  }
  return { lines: out, attached };
}

/** Header parse. Returns { title?, raga?, arohana?, avarohana?, tala?, sections: [{name, startLine}] }; startLine is 0-based. */
export function parseNotationHeader(text) {
  const result = { sections: [] };
  String(text ?? '').split(/\r?\n/).forEach((raw, lineIndex) => {
    const line = raw.trim();
    if (!line) return;
    const folded = foldKey(line.replace(/[:：=＝]\s*$/, ''));
    const section = SECTION_NAMES.find(([, keys]) => keys.includes(folded));
    if (section) { result.sections.push({ name: section[0], startLine: lineIndex }); return; }
    const m = line.match(/^(\p{L}[\p{L} ]*?)\s*(?:[:：=＝]|\s-(?=\s|$))\s*(.*)$/u);
    if (!m) return;
    const key = foldKey(m[1]);
    const sectionHit = SECTION_NAMES.find(([, keys]) => keys.includes(key));
    if (sectionHit) { result.sections.push({ name: sectionHit[0], startLine: lineIndex }); return; }
    const value = m[2].trim();
    for (const [field, keys] of Object.entries(LABEL_KEYS)) {
      if (keys.includes(key) && result[field] === undefined) { result[field] = value; return; }
    }
  });
  return result;
}

/** Display label with the octave mark: mandra = dot below (NFC when a precomposed form exists), tara = dot above. */
export function octaveLabel(swaraText, octave = 0) {
  const text = String(swaraText ?? '');
  if (!octave) return text;
  const m = text.match(/^([A-Za-z])(.*)$/);
  if (!m) return text;
  const mark = octave < 0 ? '\u0323' : '\u0307';
  return (m[1] + mark.repeat(Math.min(2, Math.abs(octave))) + m[2]).normalize('NFC');
}

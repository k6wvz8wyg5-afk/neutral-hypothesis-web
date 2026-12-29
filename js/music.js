import { normalizeOctaveMarkers, detectDialect, alignDotLines, octaveLabel, parseNotationHeader } from './notation-dialect.js';
import { resolveOctaves } from './octave-flow.js';
// Local deterministic draft preparation, ported from the native music core.
// A nominal scale or designed contour is never a performance transcription.
export const DEFAULT_SETTINGS = Object.freeze({ tonicHz: 277.18, bpm: 60, count: 6, range: [207.65, 830.61], timingConfirmed: false });
export const SWARA_CENTS = Object.freeze({ S: 0, R1: 100, R2: 200, R3: 300, G1: 200, G2: 300, G3: 400, M1: 500, M2: 600, P: 700, D1: 800, D2: 900, D3: 1000, N1: 900, N2: 1000, N3: 1100 });
export const VARISAI_CHOICES = Object.freeze([
  { id: 'ascendingDescending', name: 'Ascending / descending', detail: 'Walk both declared paths.' },
  { id: 'sarali', name: 'Sarali-style', detail: 'Overlapping groups of up to four path notes.' },
  { id: 'jantai', name: 'Jantai-style', detail: 'Repeat each path note twice.' },
  { id: 'dhattu', name: 'Dhattu-style', detail: 'Skip and return: positions 1, 3, 2, 3.' },
  { id: 'upperRegister', name: 'Upper register', detail: 'Upper Sa to upper Pa and back, when declared and within range.' },
  { id: 'lowerRegister', name: 'Lower register', detail: 'Lower Pa to middle Sa and back, when declared and within range.' },
  { id: 'alankara', name: 'Alankara-style', detail: 'Path groups 1, 2, 3, 4, 3, 2, 1; not a numbered guru lesson.' }
]);
const clone = value => structuredClone(value);
const uuid = () => globalThis.crypto?.randomUUID?.() ?? `draft-${Date.now()}-${Math.random().toString(16).slice(2)}`;
export const ragaIdentityKey = text => String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '');
const key = ragaIdentityKey;
const RAGA_ANNOTATION = /\s*\((?:(?:melakarta|melakartha|mela)[\s:#-]*(\d{1,2})|(\d{1,2})(?:st|nd|rd|th)?\s+(?:melakarta|melakartha|mela)(?:\s+janyam?)?)\)\s*$/i;
export const JAGAN_QUALIFIER_ISSUE = 'Jaganmohini has an unrecognized qualifier. Correct the raga name or choose an explicit catalog profile; original source material is retained.';
export const explicitPathIdentityNotice = name => `The name “${name}” is not recognized in the nominal catalog. This draft uses only your explicit paths; a catalog raga identity or complete grammar is not confirmed.`;
export function ragaIdentityInfo(name) {
  const text=String(name??'').trim();
  let structural=text.normalize('NFKC'), malformedWrapper=false;
  // Remove only balanced parentheses enclosing the entire name. A leading
  // broken wrapper still exposes its base, but cannot confer a valid qualifier.
  while(structural.startsWith('(')||structural.startsWith(')')){
    if(structural.startsWith(')')){malformedWrapper=true;structural=structural.slice(1).trim();continue;}
    let depth=0,close=-1;
    for(let i=0;i<structural.length;i++){
      if(structural[i]==='(')depth++;
      else if(structural[i]===')'&&--depth===0){close=i;break;}
    }
    if(close===structural.length-1){structural=structural.slice(1,-1).trim();continue;}
    malformedWrapper=true;structural=structural.slice(1).trim();
  }
  // Establish the base before interpreting the complete suffix. Accepting only
  // its last group would let earlier annotations contaminate the identity key.
  const parenthesis=structural.search(/[()[\]{},:;\/|]|\s[-–—]\s/);
  const base=(parenthesis<0?structural:structural.slice(0,parenthesis)).trim();
  const suffix=parenthesis<0?'':structural.slice(parenthesis);
  const baseKey=key(base),nameKey=key(structural);
  // A name extending this constrained identity is ambiguous, not a custom
  // alias. Keep the literal identity and require an explicit profile decision.
  if((baseKey.startsWith('jaganmohini')&&baseKey!=='jaganmohini')||(!baseKey&&nameKey.startsWith('jaganmohini')&&nameKey!=='jaganmohini'))return {name:text,base,key:key(text),baseKey:'jaganmohini',qualification:'unrecognized'};
  if(malformedWrapper)return {name:text,base,key:key(text),baseKey:key(base),qualification:'unrecognized'};
  if(suffix){
    const annotation=suffix.match(RAGA_ANNOTATION);
    if(annotation&&annotation.index===0)return {name:text,base,key:key(base),baseKey:key(base),qualification:'recognized',melakarta:Number(annotation[1]??annotation[2])};
    const pair=suffix.match(/^\(([^()]+)\)$/),same=pair&&key(base)===key(pair[1]);
    return {name:text,base,key:key(same?base:structural),baseKey:key(base),qualification:same?'same-name':'unrecognized'};
  }
  return {name:text,base:structural,key:key(structural),baseKey:key(structural),qualification:'none'};
}
export function ragaIdentityName(name) {
  const identity=ragaIdentityInfo(name);
  return identity.qualification==='unrecognized'?identity.name:identity.base;
}
const label = note => note.name + (note.octave > 0 ? "'".repeat(note.octave) : '.'.repeat(-note.octave));
const position = note => note.cents + 1200 * note.octave;
const frequency = (note, tonic) => tonic * 2 ** (position(note) / 1200);
const metadataKeys = new Set(['raga', 'ragam', 'raagam', 'arohanam', 'arohana', 'ascending', 'ascending path', 'scale ascending', 'avarohanam', 'avarohana', 'descending', 'descending path', 'scale descending', 'mela', 'melakarta', 'melakartha', 'melakarta number', 'melakartha number', 'mela number', 'bpm', 'tempo', 'tala', 'talam', 'sruti', 'tonic', 'page', 'teacher', 'guru', 'bani', 'version', 'source version', 'composer', 'literal source metadata', 'aro', 'aroh', 'aa', 'aarohana', 'aarohanam', 'ava', 'avaroh', 'av', 'thalam']);
// v36: ARO / AROH / AAROHANA / AA are accepted as ascent labels (AVA / AVAROH / AV as descent labels), matching notation-dialect.js.
const ascentKeys = new Set(['arohanam', 'arohana', 'aarohana', 'aarohanam', 'aro', 'aroh', 'aa', 'ascending', 'ascending path', 'scale ascending']);
const descentKeys = new Set(['avarohanam', 'avarohana', 'ava', 'avaroh', 'av', 'descending', 'descending path', 'scale descending']);
const ragaKeys = new Set(['raga', 'ragam', 'raagam']);
// v36 aliases (not in v35). A lone alias line is not a path declaration; see pathDeclarations.
const V36_ALIAS_KEYS = new Set(['aro', 'aroh', 'aa', 'aarohana', 'aarohanam', 'ava', 'avaroh', 'av']);
const melaKeys = new Set(['mela', 'melakarta', 'melakartha', 'melakarta number', 'melakartha number', 'mela number']);
// v36: 'Aa' and 'Av' are header keys only at line start (no leading space) and only when the value is swara-like (S R G M P D N tokens, optional register/duration/hold marks).
// Otherwise they are ordinary lyric labels and keep a non-header key.
const SWARA_HEADER_TOKEN = /^(?:[SRGMPDNsrgmpdn][123₁₂₃]?['′’.]*(?::\d+(?:\/\d+)?)?|[;,_\-])$/;
function field(line) {
  const match = line.match(/^(.+?)(?:[:：=＝]| [—–-] )(.*)$/);
  if (!match) return null;
  const key = match[1].trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ');
  const value = match[2].trim();
  if ((key === 'aa' || key === 'av') && (/^\s/.test(line) || !value.split(/\s+/).some(t => /^[SRGMPDNsrgmpdn]/.test(t)) || !value.split(/\s+/).every(t => SWARA_HEADER_TOKEN.test(t)))) return { key: `${key} (lyric label)`, value };
  return { key, value };
}
// The extractor uses the same reserved-key parser as the consumer, so original
// file text cannot masquerade as transport metadata through another delimiter.
export function isReservedImportMetadataLine(line) {
  const parsed = field(String(line));
  // v33k: 'Source role:' is no longer a reserved transport key; user text with that label is ordinary text (see SOURCE_ROLE_SENTINEL).
  return Boolean(parsed && ['imported file', 'imported page'].includes(parsed.key));
}
// v33f: per-source roles. Ids are stored with the lesson; labels are for the UI. 'reference' sources are kept but never extracted.
export const SOURCE_ROLES = Object.freeze(['auto', 'song', 'kalpana', 'alapana', 'varisai', 'reference']);
export const SOURCE_ROLE_LABELS = Object.freeze({ auto: 'Auto (detect)', song: 'Song (main notation + lyrics)', kalpana: 'Kalpana swaram', alapana: 'Alapana', varisai: 'Varisais / Scale only', reference: 'Reference only (keep file, skip extraction)' });
const SOURCE_ROLE_ACTIVITY = Object.freeze({ song: 'song', kalpana: 'kalpanaSwara', alapana: 'alapana' });
// Name matching ignores case, diacritics, spaces and punctuation, so 'Swara Kalpana', 'swarakalpana' and 'Kalpanaswaram' all match.
export function normalizeSourceName(name) { return String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, ''); }
// True when the text has at least one row that the notation detector accepts as song notation (not prose).
export function hasSongNotation(text) { return typeof text === 'string' && sourceLines(text).some(line => looksLikeNotation(line.trim())); }
// Pure role resolution. sources: [{id, name, kind: 'note' | 'attachment', hasNotation}] where id is 'note' or the file sha256.
// savedRoles: {id: role} of explicit user choices; 'auto' or an unknown value counts as no choice.
// Returns {roleBySource, reasonBySource}; reason is 'user' | 'auto-default' | 'auto-detect'.
const SOURCE_ROLE_MEDIA_NAME = /\.(?:wav|caf|m4a|mp3|aac|ogg|webm|mp4)$/i;
const SOURCE_ROLE_IMAGE_NAME = /\.(?:png|jpe?g|webp|gif|svg|heic|avif)$/i;
export function resolveSourceRoles(sources, savedRoles = {}) {
  const roleBySource = {}, reasonBySource = {};
  const noteHasNotation = (sources ?? []).some(source => source.kind === 'note' && source.hasNotation === true);
  for (const source of sources ?? []) {
    const saved = savedRoles?.[source.id];
    if (typeof saved === 'string' && SOURCE_ROLES.includes(saved) && saved !== 'auto') { roleBySource[source.id] = saved; reasonBySource[source.id] = 'user'; continue; }
    if (source.kind !== 'attachment') { roleBySource[source.id] = 'song'; reasonBySource[source.id] = 'auto-detect'; continue; }
    const name = normalizeSourceName(source.name), raw = String(source.name ?? '');
    // v35: audio and video never carry notation, so Auto keeps them as reference files whatever their name says.
    if (SOURCE_ROLE_MEDIA_NAME.test(raw)) { roleBySource[source.id] = 'reference'; reasonBySource[source.id] = 'auto-detect'; }
    else if (name.includes('kalpana')) {
      // A Swarakalpana-named attachment beside a note that carries song notation is kalpana, so it cannot take the Song tab from the note.
      roleBySource[source.id] = 'kalpana'; reasonBySource[source.id] = noteHasNotation ? 'auto-default' : 'auto-detect';
    } else if (name.includes('alapana')) { roleBySource[source.id] = 'alapana'; reasonBySource[source.id] = 'auto-detect'; }
    // v35: an image is never Song by default. A scale, diagram or chart image is a varisai/scale reference; any other image is reference only.
    else if (SOURCE_ROLE_IMAGE_NAME.test(raw)) { roleBySource[source.id] = /scale|diagram|chart/.test(name) ? 'varisai' : 'reference'; reasonBySource[source.id] = 'auto-detect'; }
    else { roleBySource[source.id] = 'song'; reasonBySource[source.id] = 'auto-detect'; }
  }
  return { roleBySource, reasonBySource };
}
// The Song source the preparation reads from: the note when it carries song notation and its role is song, otherwise the first song-role source.
// v34c (B3): the Song screen shows only phrases attributed to the chosen Song source. A phrase carries its file identity in physicalSource; a phrase
// without one comes from the note. Phrases of other activities are never returned.
// The reading labels a file's phrases "<name> · revision <12 hex>" (the full digest when two files share the 12-character prefix), while
// songSource.id is the full SHA-256. Both forms identify the same file here.
function phraseBelongsToSource(physical, id) {
  if (physical === id) return true;
  if (!/^[a-f0-9]{64}$/.test(id)) return false;
  const marker = ' · revision ', at = physical.lastIndexOf(marker);
  if (at < 0) return false;
  const revision = physical.slice(at + marker.length);
  return /^[a-f0-9]{12}$|^[a-f0-9]{64}$/.test(revision) && id.startsWith(revision);
}
export function songPhrasesFor(phrases, songSource) {
  const song = (phrases ?? []).filter(p => p.activity === 'song');
  if (!songSource?.id) return song;
  return song.filter(p => phraseBelongsToSource(p.physicalSource ?? 'note', songSource.id));
}
export function songSourceFor(sources, roleBySource, reasonBySource) {
  // v34: media (audio) never carries notation, so it can never be the Song source even when its role is Song.
  const songs = (sources ?? []).filter(source => roleBySource?.[source.id] === 'song' && source.media !== true);
  const note = songs.find(source => source.kind === 'note' && source.hasNotation === true);
  // v34 priority: an explicit user Song choice first, then the note when it carries song notation, then the first Song-role source.
  // A note without song notation is prose: then the first attachment in the Song role is the Song source.
  const chosen = songs.find(source => reasonBySource?.[source.id] === 'user') ?? note ?? songs.find(source => source.kind !== 'note') ?? songs[0];
  if (!chosen) return null;
  let reason = reasonBySource?.[chosen.id] ?? 'auto-detect';
  if (chosen === note && reason === 'auto-detect' && songs.some(source => source !== note)) reason = 'auto-default';
  // v33n: every Song-role source feeds the Song tab, so the label names all of them (capped to the stored label limit of 500).
  const label = songs.map(source => source.kind === 'note' ? 'Note text' : String(source.name ?? 'Attachment')).join(' + ').slice(0, 500);
  return { id: chosen.id, label, role: 'song', reason };
}
// The marker line that tells prepareLesson how to treat the following block of extracted text. 'auto' keeps the existing heading and filename detection.
export function sourceRoleMarker(role, reason) {
  if (!SOURCE_ROLES.includes(role) || role === 'reference') return null;
  if (reason === 'user' || reason === 'auto-default') return sourceRoleMarkerLine(role);
  // v34: a kalpana filename is an explicit Kalpana role even under Auto, so content headings in the file cannot override it.
  if ((role === 'kalpana' || role === 'varisai') && reason === 'auto-detect') return sourceRoleMarkerLine(role);
  return sourceRoleMarkerLine('auto');
}
// v34: a saved reading's Song source is stale when that source is no longer the resolved Song source, or its resolved role is no longer Song.
export function savedSongSourceIsStale(savedSongSource, roleBySource, resolvedSongSource) {
  if (!savedSongSource || typeof savedSongSource.id !== 'string') return false;
  // A saved source that is not part of the current draft cannot be judged here, so it is not treated as stale.
  if (roleBySource?.[savedSongSource.id] === undefined) return false;
  if (roleBySource[savedSongSource.id] !== 'song') return true;
  return resolvedSongSource ? savedSongSource.id !== resolvedSongSource.id : false;
}
// Explicit (user-chosen) roles only, for storage. Auto-resolved roles are recomputed at each preparation.
export function explicitSourceRoles(roleBySource, reasonBySource) {
  const out = {};
  for (const [id, reason] of Object.entries(reasonBySource ?? {})) if (reason === 'user' && SOURCE_ROLES.includes(roleBySource[id]) && roleBySource[id] !== 'auto') out[id] = roleBySource[id];
  return out;
}
// v33f: a saved reading is edited when it differs from its recorded base (the unedited composition); readings saved before v33 compare with the original text.
export function savedReadingEdited(lesson){if(lesson.readingBaseText!==undefined)return sourceRoleLayoutOf(lesson.sourceText ?? '').text!==sourceRoleLayoutOf(lesson.readingBaseText).text;return lesson.sourceText!==[lesson.originalText,lesson.extraction?.text].filter(Boolean).join('\n\n');}
// A saved reading is invalidated when the explicit source roles differ from the roles it was prepared under.
export function sourceRolesDiffer(stored, current) {
  const normalize = roles => Object.fromEntries(Object.entries(roles ?? {}).filter(([, role]) => SOURCE_ROLES.includes(role) && role !== 'auto').sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(normalize(stored)) !== JSON.stringify(normalize(current));
}
// v33g: the reading view hides 'Source role:' marker lines. Each marker is recorded with its kept-line position (before) and the first
// non-empty line after it (anchor). Reinsertion restores a marker at its recorded position when the anchor still matches, so an
// unedited reading round-trips exactly. If the anchor was edited, the marker is placed by search or at the recorded position.
// v33k (2026-12-21): engine marker lines use a reserved sentinel form, U+2063 + 'source-role:<value>' + U+2063. A user-typed or imported
// 'Source role: <value>' line has no sentinel, so it is ordinary note text: it is never consumed, removed or rewritten.
export const SOURCE_ROLE_SENTINEL = '\u2063';
const SOURCE_ROLE_MARKER_LINE = /^\u2063source-role:(auto|song|kalpana|alapana|varisai|reference)\u2063$/;
export function sourceRoleMarkerLine(value) { return SOURCE_ROLE_SENTINEL + 'source-role:' + value + SOURCE_ROLE_SENTINEL; }
// Removes every sentinel character. Applied to typed, pasted, imported and extracted text before it is composed, stored or displayed, so no
// user-supplied text can create or survive as a marker line.
export function removeSourceRoleSentinels(text) { return String(text ?? '').split(SOURCE_ROLE_SENTINEL).join(''); }
export function stripSourceRoleMarkers(text) {
  const lines = String(text ?? '').split('\n'), kept = [], markers = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!SOURCE_ROLE_MARKER_LINE.test(trimmed)) { kept.push(removeSourceRoleSentinels(lines[i])); continue; }
    const following = lines.slice(i + 1).find(line => line.trim() !== '');
    markers.push({ marker: trimmed, anchor: following === undefined ? null : removeSourceRoleSentinels(following).trim(), before: kept.length });
  }
  return { text: kept.join('\n'), markers };
}
export function reinsertSourceRoleMarkers(text, markers) {
  const lines = String(text ?? '').split('\n');
  let cursor = 0;
  (markers ?? []).forEach((entry, k) => {
    let at = -1;
    if (entry.anchor === null || entry.anchor === undefined) at = lines.length;
    else {
      const exact = Math.min(lines.length, (entry.before ?? 0) + k);
      let first = exact;
      while (first < lines.length && lines[first].trim() === '') first++;
      if (first < lines.length && lines[first].trim() === entry.anchor) at = exact;
      else for (let j = cursor; j < lines.length; j++) if (lines[j].trim() === entry.anchor) { at = j; break; }
      if (at < 0) at = Math.min(lines.length, Math.max(cursor, exact));
    }
    lines.splice(at, 0, entry.marker);
    cursor = at + 1;
  });
  return lines.join('\n');
}
// v33j: a saved reading stores only its typed text (no 'Source role:' lines). The marker values and an anchor hash (first non-empty
// line after each marker) are kept as the lesson's sourceRoleLayout; markers are reinserted transiently before the engine reads the text.
const SOURCE_ROLE_VALUES = Object.freeze(['auto', 'song', 'kalpana', 'alapana', 'varisai', 'reference']);
export { SOURCE_ROLE_VALUES };
export function lineAnchorHash(line) {
  let h = 0x811c9dc5;
  for (const ch of String(line ?? '').trim()) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
export function sourceRoleLayoutOf(markedText) {
  const { text, markers } = stripSourceRoleMarkers(markedText);
  const layout = markers.map(entry => ({ value: SOURCE_ROLE_MARKER_LINE.exec(entry.marker)[1], before: entry.before, anchor: entry.anchor === null ? null : lineAnchorHash(entry.anchor) }));
  return { text, layout };
}
export function applySourceRoleLayout(text, layout) {
  const lines = String(text ?? '').split('\n');
  let cursor = 0;
  (layout ?? []).forEach((entry, k) => {
    let at = -1;
    if (entry.anchor === null || entry.anchor === undefined) at = lines.length;
    else {
      const exact = Math.min(lines.length, (entry.before ?? 0) + k);
      let first = exact;
      while (first < lines.length && lines[first].trim() === '') first++;
      if (first < lines.length && lineAnchorHash(lines[first]) === entry.anchor) at = exact;
      else for (let j = cursor; j < lines.length; j++) if (lines[j].trim() !== '' && lineAnchorHash(lines[j]) === entry.anchor) { at = j; break; }
      if (at < 0) at = Math.min(lines.length, Math.max(cursor, exact));
    }
    lines.splice(at, 0, sourceRoleMarkerLine(entry.value));
    cursor = at + 1;
  });
  return lines.join('\n');
}
// The text the engine reads for a saved lesson: legacy readings that still carry marker lines keep their own layout.
export function engineReadingFor(lesson) {
  const parsed = sourceRoleLayoutOf(lesson?.sourceText ?? '');
  const layout = parsed.layout.length ? parsed.layout : (lesson?.sourceRoleLayout ?? []);
  return applySourceRoleLayout(parsed.text, layout);
}
// Saved scale fallback is allowed only when the original material declares no
// identity/path at all. Empty declaration values still prevent silent fallback.
// Match all JavaScript/source-text line terminators; raw file/page strings are
// retained separately, while the prepared reading uses normalized boundaries.
// Removes reference footnote markers only ([a], [1], [b], [12], [note 1], [citation needed]); other brackets such as
// "[Teacher]" are user content and are kept. Swaras adjacent to a marker are kept. Only the spaces the removal creates are
// collapsed: a marker between two spaces leaves one space, and a marker at either end leaves no stray space.
const FOOTNOTE_MARKER_PATTERN = /( ?)\[(?:[a-z]|\d{1,3}|note \d+|citation needed)\]( ?)/gi;
export function stripFootnoteMarkers(text) {
  if (typeof text !== 'string') return text;
  let removed = false;
  const cleaned = text.replace(FOOTNOTE_MARKER_PATTERN, (match, before, after) => { removed = true; return before || after ? ' ' : ''; });
  return removed ? cleaned.trim() : text;
}
// Reading version recorded with each saved reading. Bump when the reader, parser or footnote/notation normalization changes.
// v33f (2026-12-21): the parser version changed with source roles. A saved reading made by an earlier parser, or under different source roles, defaults to unchecked unless the user edited it.
// v34 (2026-12-21): kalpana filenames stay Kalpana under Auto, and the Song source is chosen by explicit role first. Older unedited readings re-prepare from originals.
export const READING_PARSER_VERSION = 'zipux-v36-2026-12-28';
// Lines that are scale/metadata, attachment or image-embed text, notation rows, or section headings: never a default title.
function isNonTitleLine(line, { filename = false } = {}) {
  const text = String(line).trim();
  if (!text) return true;
  if (/!?\[\[[^\]]*\]\]/.test(text) || /\(Attachments\//i.test(text)) return true;
  if (/^imported (?:file|page):/i.test(text)) return true;
  if (/^(?:[-_*]\s*){3,}$/.test(text)) return true;
  const parsed = field(text);
  if (parsed && (metadataKeys.has(parsed.key) || ragaKeys.has(parsed.key) || melaKeys.has(parsed.key) || ascentKeys.has(parsed.key) || descentKeys.has(parsed.key))) return true;
  if (!filename && heading(text)) return true;
  return looksLikeNotation(text);
}
// Default song title. A file name that is itself metadata or notation (for example an ārohaṇa line exported as the note title)
// is replaced by the real title line: the plain line directly before the first Ragam/Talam declaration, else the first plain line.
// Returns the file title unchanged when it is already a plain title or no plain line exists.
export function songTitleDefault(fileTitle, sourceText) {
  const name = String(fileTitle ?? '');
  if (!isNonTitleLine(name, { filename: true })) return name;
  const lines = sourceLines(stripFootnoteMarkers(String(sourceText ?? ''))).map(line => line.trim().replace(/^#+\s*/, '').trim());
  const declaration = lines.findIndex(line => { const parsed = field(line); return Boolean(parsed && (ragaKeys.has(parsed.key) || ['tala', 'talam', 'thalam'].includes(parsed.key))); });
  if (declaration > 0) {
    for (let i = declaration - 1; i >= 0; i--) {
      if (!lines[i]) continue;
      if (!isNonTitleLine(lines[i])) return lines[i].slice(0, 500);
      break;
    }
  }
  const first = lines.find(line => !isNonTitleLine(line));
  return first ? first.slice(0, 500) : 'Untitled note';
}
export function sourceLines(sourceText) {
  return String(sourceText ?? '').split(/\r\n?|\n|\u2028|\u2029/);
}
export function profileDeclarations(sourceText) {
  const hasDeclarations = sourceLines(sourceText).some(line => {
    const parsed = field(line);
    return Boolean(parsed && (ragaKeys.has(parsed.key) || melaKeys.has(parsed.key)));
  }) || (() => { const d = pathDeclarations(sourceLines(sourceText).map(field).filter(Boolean)); return d.up.length > 0 || d.down.length > 0; })();
  return { hasDeclarations };
}
export function normalizedSettings(value = {}) {
  const settings = { ...DEFAULT_SETTINGS, speed: 1, ...value, range: value.range === null ? null : [...(value.range ?? DEFAULT_SETTINGS.range)] };
  if (!Number.isFinite(settings.tonicHz) || settings.tonicHz < 20 || settings.tonicHz > 2000) throw new Error('Choose a tonic from 20 to 2000 Hz.');
  if (!Number.isFinite(settings.bpm) || settings.bpm < 20 || settings.bpm > 400) throw new Error('Choose a tempo from 20 to 400 BPM.');
  if (!Number.isFinite(settings.speed) || settings.speed < 0.25 || settings.speed > 4) throw new Error('Choose a speed from 0.25× to 4×.');
  if (!Number.isInteger(settings.count) || settings.count < 1 || settings.count > 128) throw new Error('Choose a count from 1 to 128.');
  if (settings.range && (settings.range.length !== 2 || !settings.range.every(Number.isFinite) || settings.range[0] < 20 || settings.range[1] > 8000 || settings.range[0] >= settings.range[1])) throw new Error('Choose a finite, ordered practice range.');
  settings.timingConfirmed = false;
  return settings;
}
export function findProfile(name, catalog = []) {
  if (!String(name ?? '').trim()) return null;
  // NFKC folds full-width and other compatibility digits (e.g. full-width 2 and 9) so a numbered Mela declaration resolves.
  const text = String(name).normalize('NFKC').trim();
  const numeric = text.match(/^(?:(?:melakarta|melakartha|mela)[\s:#-]*)?(\d{1,2})$/i);
  if (numeric) return catalog.find(p => p.melakarta === Number(numeric[1])) ?? null;
  const identity = ragaIdentityInfo(text);
  if(identity.baseKey==='jaganmohini'&&identity.qualification==='unrecognized')return null;
  const base = ragaIdentityName(text);
  let match = catalog.find(p => key(p.name) === key(base) || (p.aliases ?? []).some(a => key(a) === key(base))) ?? null;
  if (!match && /\([^()]+\)$/.test(base)) {
    const parts = base.match(/^(.+?)\(([^()]+)\)$/);
    const outside = parts && catalog.find(p => key(p.name) === key(parts[1]) || (p.aliases ?? []).some(a => key(a) === key(parts[1])));
    const inside = parts && catalog.find(p => key(p.name) === key(parts[2]) || (p.aliases ?? []).some(a => key(a) === key(parts[2])));
    if (outside && outside === inside) match = outside;
  }
  if (match && identity.qualification === 'recognized') {
    const parent = catalog.find(p => p.melakarta === identity.melakarta);
    if (!parent || (match.melakarta ? match.melakarta !== parent.melakarta : !match.swaras.every(n => parent.swaras.some(p => p.name === n.name)))) return null;
  }
  return match;
}
export function ragaIdentityComparisonKey(name,catalog=[]) {
  if(!String(name??'').trim())return '';
  const nominal=findProfile(name,catalog);
  if(nominal)return JSON.stringify({catalog:ragaIdentityKey(nominal.name)});
  const parsed=ragaIdentityInfo(name);
  return JSON.stringify({key:parsed.key,baseKey:parsed.baseKey,qualification:parsed.qualification,melakarta:parsed.melakarta??null});
}
export const hasUnsupportedContextRules = profile => profile?.contextRules != null && (!Array.isArray(profile.contextRules) || profile.contextRules.length > 0);
export function validateProfile(profile) {
  if (!profile || typeof profile.name !== 'string' || !profile.name.trim() || !Array.isArray(profile.swaras) || !Array.isArray(profile.ascending) || !Array.isArray(profile.descending)) throw new Error('Save both raga paths and explicit swara variants first.');
  const minimum = profile.minimumOctave ?? -1, maximum = profile.maximumOctave ?? 1;
  if (!Number.isInteger(minimum) || !Number.isInteger(maximum) || minimum < -8 || maximum > 8 || minimum > maximum) throw new Error('Raga octave limits are invalid or ambiguous.');
  const names = new Set();
  for (const note of profile.swaras) {
    if (!(Object.hasOwn(SWARA_CENTS, note.name)) || !Number.isFinite(note.cents) || Math.abs(note.cents) > 1200 || names.has(note.name)) throw new Error('Raga pitches are invalid or ambiguous.');
    names.add(note.name);
  }
  for (const path of [profile.ascending, profile.descending]) {
    if (!path.length || path.length > 256) throw new Error('Raga paths need 1–256 positions.');
    for (const note of path) if (!names.has(note.name) || !Number.isInteger(note.octave) || note.octave < (profile.minimumOctave ?? -1) || note.octave > (profile.maximumOctave ?? 1) || note.cents !== profile.swaras.find(n => n.name === note.name).cents) throw new Error('Every path note needs its declared pitch and register.');
  }
  // No web implementation of arbitrary native context-rule objects is claimed.
  if (hasUnsupportedContextRules(profile)) throw new Error('This profile includes contextual restrictions that the web version cannot validate yet; preparation is stopped rather than ignoring them.');
  return profile;
}
export function validateGeneratedProfile(profile) {
  validateProfile(profile);
  const identity = ragaIdentityInfo(profile.name);
  if (identity.baseKey === 'jaganmohini' && identity.qualification === 'unrecognized') throw new Error(JAGAN_QUALIFIER_ISSUE);
  if (identity.key === 'jaganmohini') {
    if ([...profile.swaras, ...profile.ascending, ...profile.descending].some(n => /^D/i.test(n.name)) || profile.ascending.some(n => /^R/i.test(n.name))) {
      throw new Error('Jaganmohini exercises require no Dha and no Ri in ascent. Correct these saved paths or choose the nominal catalog explicitly; source material is retained.');
    }
    const expectedSwaras = new Set(['S', 'R1', 'G3', 'M1', 'P', 'N3']);
    // Mirrors the catalog Jaganmohini entry (assets/ragas.json) swara cents.
    const JAGAN_CATALOG_CENTS = Object.freeze({ S: 0, R1: 100, G3: 400, M1: 500, P: 700, N3: 1100 });
    const actualSwaras = new Set(profile.swaras.map(note => note.name));
    const exactPath = (path, expected) => path.length === expected.length &&
      path.every((note, index) => note.name === expected[index][0] && note.octave === expected[index][1]);
    const expectedAscending = [['S', 0], ['G3', 0], ['M1', 0], ['P', 0], ['N3', 0], ['S', 1]];
    const expectedDescending = [['S', 1], ['N3', 0], ['P', 0], ['M1', 0], ['G3', 0], ['R1', 0], ['S', 0]];
    if (actualSwaras.size !== expectedSwaras.size || [...expectedSwaras].some(name => !actualSwaras.has(name)) ||
        !exactPath(profile.ascending, expectedAscending) || !exactPath(profile.descending, expectedDescending)) {
      throw new Error('Jaganmohini generated activities require the corrected catalog outline S G3 M1 P N3 S′ / S′ N3 P M1 G3 R1 S and no Dha. Correct the saved paths or select another named raga; original source material is retained.');
    }
    // Retained custom anchors may differ from the catalog pitch, but only by less than half a semitone:
    // the 100-cent swara grid keeps such an anchor nearest to its intended swara (a deviation of exactly 50 is equidistant and rejected).
    // Verified against the retained G3 386.3 anchor (deviation 13.7, accepted) and the wrong outline G3 300 / M1 600 / P 800 / N3 900 (deviations 100 and 200, rejected).
    const JAGAN_CENTS_TOLERANCE = 50;
    const offCatalog = profile.swaras.find(note => Math.abs(note.cents - JAGAN_CATALOG_CENTS[note.name]) >= JAGAN_CENTS_TOLERANCE);
    if (offCatalog) {
      const catalogCents = JAGAN_CATALOG_CENTS[offCatalog.name];
      throw new Error(`Jaganmohini generated activities require the corrected catalog outline S G3 M1 P N3 S′ / S′ N3 P M1 G3 R1 S and no Dha. Swara ${offCatalog.name} is at ${offCatalog.cents} cents; a custom anchor must lie strictly within ${JAGAN_CENTS_TOLERANCE} cents of its catalog pitch ${catalogCents} (allowed ${catalogCents - JAGAN_CENTS_TOLERANCE} to ${catalogCents + JAGAN_CENTS_TOLERANCE}, exclusive). Correct the saved paths or select another named raga; original source material is retained.`);
    }
  }
  return profile;
}
const ascendingRiMove = (from, to) => position(to) > position(from) && (/^R/i.test(from.name) || /^R/i.test(to.name));
export function generatedStudyIssue(phrase, profile, repeatCount = 1) {
  if (!phrase?.generated || !profile) return null;
  try {
    validateGeneratedProfile(profile);
    if (!Array.isArray(phrase.events) || !phrase.events.length) throw new Error('This generated study has no supported events. Prepare a fresh study; original sources remain retained.');
    const jagan = ragaIdentityInfo(profile.name).key === 'jaganmohini';
    let previous = null, first = null;
    const issue = 'This generated Jaganmohini study contains Dha or an ascending Ri movement. Prepare a fresh study or choose another pattern; original source material is retained.';
    for (const event of phrase.events) {
      if (!['pitch', 'hold'].includes(event.kind)) continue;
      const note = event.kind === 'hold' && !Number.isFinite(event.cents) ? previous : event;
      if (!note || !Number.isFinite(note.cents) || !Number.isInteger(note.octave)) throw new Error('This generated study has unsupported pitch metadata. Prepare a fresh study; original sources remain retained.');
      if (note.octave < (profile.minimumOctave ?? -1) || note.octave > (profile.maximumOctave ?? 1)) throw new Error('This generated study leaves the saved raga registers. Prepare a fresh study; original sources remain retained.');
      if (jagan && (/^D/i.test(note.name) || (previous && ascendingRiMove(previous, note)))) throw new Error(issue);
      if (jagan && !profile.swaras.some(n => n.name === note.name && n.cents === note.cents)) throw new Error('This generated Jaganmohini study has an unsupported swara identity. Prepare a fresh study; original sources remain retained.');
      first ??= note; previous = note;
    }
    if (jagan && repeatCount > 1 && first && previous && ascendingRiMove(previous, first)) throw new Error(issue);
    return null;
  } catch (error) { return error.message; }
}
// Canonical notation text shared by the tokenizer, the unsupported-notation check and therefore the path validator.
// Footnote markers are removed, subscript digits become ASCII digits, and a Sa with a dot above (Ṡ, precomposed or
// S + U+0307 in either Unicode form) is the upper-register Sa written S'. Other combining marks are left for the checks.
export { octaveLabel };
export function canonicalNotationText(text) {
  if (typeof text !== 'string') return text;
  const cleaned = stripFootnoteMarkers(text).normalize('NFD').replace(/S[\u0307\u02D9]/g, "S'").replace(/[\u2080-\u2089]/g, d => String(d.charCodeAt(0) - 0x2080));
  return cleaned.normalize('NFC');
}
// Raga path declarations (ārohaṇa/avarohaṇa) accept the canonical Ṡ and subscript forms; general notation rows do not.
export function pathTokens(text) {
  return notationTokens(canonicalNotationText(String(text)));
}
export function notationTokens(text) {
  return String(text).replaceAll('|', ' ').trim().split(/\s+/).filter(Boolean).flatMap(token => {
    // A lone en/em dash in a notation row is the same sustain token as '-' (rows only; header separators are parsed elsewhere).
    const normalized = token.replace(/^[–—]$/, '-').replaceAll('₁', '1').replaceAll('₂', '2').replaceAll('₃', '3').replaceAll('’', "'");
    if (/^(?:[SRGMPDNsrgmpdn][123]?['′.]*|[;,_-])+$/.test(normalized)) return normalized.match(/[SRGMPDNsrgmpdn][123]?['′.]*|[;,_-]/g);
    return [normalized];
  });
}
function isInitialsProse(text, tokens, candidates) {
  // Dotted single-letter initials mixed with ordinary words are not a scored row.
  // Pure dotted notes and rows containing explicit variants still use the parser.
  const rawWords = text.trim().split(/\s+/);
  const ordinaryName = word => /^[A-Z][a-z][A-Za-z'-]+[,.!?]?$/.test(word);
  if (/^(?:Dr|Mr|Ms|Mrs)\.$/i.test(rawWords[0] ?? '') && rawWords.slice(1).some(ordinaryName) && !rawWords.some(word => /^[SRGMPDN][123](?:['′.]|:|$)/.test(word))) return true;
  const words = tokens.filter(token => !candidates.includes(token));
  const initialOnly = candidates.length >= 2 && candidates.every(token => /^[A-Z]\.$/.test(token));
  if (candidates.length === 1 && /^[A-Z]\.$/.test(candidates[0]) && words.some(ordinaryName)) return true;
  if (initialOnly && words.some(word => /^[A-Za-z][A-Za-z'-]+[,.!?]?$/.test(word) && /[a-z]/.test(word))) return true;
  return !/[SRGMPDN][123]/.test(text) && /^(?:[A-Za-z][A-Za-z'-]+\s+)*(?:[A-Z]\.\s*){2,}[A-Z][a-z]{2}[A-Za-z]*(?:\s+[A-Za-z][A-Za-z'-]+)*[,.]?$/.test(text);
}
// Prose or lyric rows: two or more ordinary words (letters that are not a swara spelling) that outnumber the swara-like tokens.
// A row with one unreadable token among swaras keeps its notation status, so that token is still reported, not dropped.
function isWordProseRow(text, tokens) {
  const words = tokens.filter(t => /[A-Za-z]{2,}/.test(t) && !/^(?:[SRGMPDNsrgmpdn][123]?['′.]*)+$/.test(t));
  const swaraLike = tokens.filter(t => /[A-Za-z]/.test(t) && !words.includes(t));
  if (words.length >= 2 && words.length >= swaraLike.length) return true;
  return /^\d+[.)]\s/.test(String(text).trim()) && words.length >= 1 && swaraLike.length <= 1;
}
function looksLikeNotation(text) {
  const tokens = notationTokens(text);
  if (isWordProseRow(text, tokens)) return false;
  const candidates = tokens.filter(t => /^(?:[SRGMPDNsrgmpdn](?:[\d?]|['′.:]|$)|[;,_-](?::|$)|~)/.test(t));
  return !isInitialsProse(text, tokens, candidates) && candidates.length > 0 && (candidates.length >= 2 || tokens.length === 1 || (tokens.length === 2 && candidates.includes(tokens[0])));
}
function containsUnsupportedNotation(text) {
  // Trailing annotations do not make a swara prefix safe to ignore.
  const tokens = String(text).replaceAll('|', ' ').trim().split(/\s+/).filter(Boolean);
  const native = new Set(['స','రి','రే','గ','మ','ప','ద','ధ','ని','సా','ஸ','ஸா','ச','சா','ரி','க','ம','ப','த','நி','स','सा','रि','रे','ग','म','प','ध','नि','नी','സ','സാ','രി','രെ','ഗ','മ','പ','ധ','നി','સ','સા','રિ','રે','ગ','મ','મા','પ','ધ','નિ','ની','ಸ','ರಿ','ಗ','ಮ','ಪ','ದ','ನಿ','স','রি','গ','ম','প','ধ','নি','С','Р','Г','М','П','Д','Н']);
  const bare = token => token.split(/[:'′’._^]/)[0].replace(/[123₁₂₃]$/, '');
  const nativeCount = tokens.filter(t => native.has(bare(t))).length;
  if (tokens.length >= 2 && native.has(bare(tokens[0])) && native.has(bare(tokens[1]))) return true;
  if (nativeCount && (nativeCount >= 2 || tokens.length <= 2) && tokens.every(t => native.has(bare(t)) || ['_', '-', ';', ',', '?'].includes(bare(t)))) return true;
  return tokens.some(t => {
    const decomposed = t.normalize('NFD');
    return /^[SRGMPDNsrgmpdn][\u0307\u0323]/.test(decomposed) && /^[SRGMPDNsrgmpdn][\u0307\u0323\d.:/'′’]*$/.test(decomposed);
  });
}
function containsUnsupportedLatinSyllables(text) {
  // Detection only: syllable names do not establish variants or register.
  const row = String(text).replace(/\s*\([^)]*\)\s*$/, '').replaceAll('|', ' ').trim();
  const tokens = row.split(/\s+/).filter(Boolean);
  const syllable = /^(?:sa|saa|ri|re|ga|ma|pa|da|dha|ni)(?:[123₁₂₃])?(?:['′’.]*)(?::\d+(?:\/\d+)?)?$/i;
  return tokens.length > 0 && tokens.some(t => syllable.test(t)) && tokens.every(t => syllable.test(t) || /^[;,_-]$/.test(t));
}
// Sahitya (lyric) rows, paired under a song swara row (v32). A lyric row is the next non-blank line below the swara row; at most one blank
// line and any number of marker lines (tala/beat labels, bracketed or parenthesised labels, pipes only, digit-only counts) may sit between
// them. Its words are syllables: a hyphen joins syllables that sit on separate notes (sa-hi-tya is three syllables). A bare -, —, – or ,
// or ; is a sustain marker that continues the previous syllable. Notation, headings, metadata and sentence punctuation are never lyric rows.
// Text is normalised to NFC for matching; combining marks and diacritics are kept.
const SAHITYA_SUSTAIN = /^(?:-+|,|;)$/;
// Sustain tokens in a swara row. v33l: ';' sustains the previous swara like '-' in the song convention (playback holds it); '_' is an explicit rest.
const SWARA_SUSTAIN = /^[-,;]$/;
const SAHITYA_WORD = /^-*[\p{L}\p{M}'’]+(?:-+[\p{L}\p{M}'’]+)*-*$/u;
// v33b: en and em dashes are hyphens in lyric text (edge dashes join or sustain syllables the same way).
// v33c: generic markdown markup on lyric lines only (blockquote, * or + bullets, numbered list, backslash escapes of * | - ` \,
// emphasis wrapped around a whole token, trailing backslash break). A '- ' bullet is NOT stripped: a leading hyphen can be a sustain
// or attached-hyphen syllable (see the SAHITYA_WORD rule and the Notes list-marker issue). Underscores are NOT touched: '_' is a rest token.
const lyricMarkup = t => t.replace(/^>\s*/, '').replace(/^[*+]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/\\([*|\-`\\])/g, '$1').replace(/(^|\s)(\*{1,3})([^\s*]+)\2(?=\s|$)/g, '$1$3').replace(/^(\*{1,3})(\S.*\S|\S)\1$/, '$2').replace(/\\\s*$/, '').trim();
// v33d: a footnote-style asterisk at the start or end of a lyric token is dropped; an asterisk inside a token is kept (not stripped).
const sahityaRowText = text => lyricMarkup(stripFootnoteMarkers(String(text ?? '')).normalize('NFC').replace(/[–—]/g, '-').trim()).replace(/(^|\s)\*+(?=\S)/g, '$1').replace(/(?<=\S)\*+(?=\s|$)/g, '').trim();
// v33b lyric shape. One trailing sentence mark is dropped from the row (not from the middle); English prose is rejected by its share of common
// function words (LYRIC_PROSE_RATIO, fixed generic choice; the private residual had 0 such words in every candidate line).
const LYRIC_STOPWORDS = new Set('the of and is to in a an for with on this that are by as at from it be or was were has have had not but he she they we you his her their our who which when all so if do did been its into than then there these those will would can could should may might must shall i me my your him them us'.split(' '));
const LYRIC_PROSE_RATIO = 0.2;
const LYRIC_PROSE_MIN_WORDS = 5;
// v33d: one trailing colon on a lyric line is trailing punctuation (a label line with a known section name is excluded by the callers before this).
const lyricBody = row => row.replace(/[.!?]$/, '').replace(/\s*[:：]$/, '');
function lyricProseRatio(body) {
  const words = body.split(/\s+/).map(t => t.toLowerCase().replace(/[^\p{L}]/gu, '')).filter(Boolean);
  // Rows under LYRIC_PROSE_MIN_WORDS words are never treated as prose (a 4-word lyric line with one function word is not a sentence).
  if (words.length < LYRIC_PROSE_MIN_WORDS) return 0;
  return words.filter(w => LYRIC_STOPWORDS.has(w)).length / words.length;
}
function isSahityaRow(text) {
  if (sectionLabelOf(String(text ?? '').trim())) return false;
  const row = lyricBody(sahityaRowText(text));
  if (!row || /[:：=＝.!?()\[\]{}]/.test(row) || row.startsWith('#')) return false;
  if (heading(row) || looksLikeNotation(row) || containsUnsupportedNotation(row) || containsUnsupportedLatinSyllables(row)) return false;
  const tokens = row.replaceAll('|', ' ').split(/\s+/).filter(Boolean);
  return tokens.some(t => /\p{L}/u.test(t)) && tokens.every(t => SAHITYA_SUSTAIN.test(t) || SAHITYA_WORD.test(t)) && lyricProseRatio(row) < LYRIC_PROSE_RATIO;
}
// v32f: typed manual lyrics may use swara-named syllables (for example 'ma ni'). The pairing path keeps the notation guard, because a
// lowercase swara row beneath a song row is indistinguishable from such syllables; the explicit manual entry is the user's own choice.
function isManualSahityaRow(text) {
  const row = sahityaRowText(text);
  if (!row || /[:：=＝.!?()\[\]{}]/.test(row) || row.startsWith('#')) return false;
  if (heading(row) || containsUnsupportedNotation(row)) return false;
  const tokens = row.replaceAll('|', ' ').split(/\s+/).filter(Boolean);
  return tokens.some(t => /\p{L}/u.test(t)) && tokens.every(t => SAHITYA_SUSTAIN.test(t) || SAHITYA_WORD.test(t));
}
const LYRIC_MARKER_WORDS = new Set(['tala', 'talam', 'beat', 'beats', 'aksharam', 'aksharams', 'laghu', 'druta', 'anudhrutam', 'arudhi']);
// A marker line may sit between a swara row and its lyric row: pipes only, a bracketed or parenthesised label, or tokens that are all
// digits, + or o/0 counts or tala/beat words. Such a line is never a lyric row and never a notation row.
function isLyricMarkerLine(text) {
  const t = sahityaRowText(text);
  if (!t || t.length > 80) return false;
  if (/^[|\s]+$/.test(t) || /^\[[^[\]]*\]$/.test(t) || /^\([^()]*\)$/.test(t)) return true;
  const tokens = t.replaceAll('|', ' ').split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every(token => /^(?:\d+|\+|[oO0])$/.test(token) || LYRIC_MARKER_WORDS.has(token.toLowerCase()));
}
// The lyric row for the song swara row at `index`: the next non-blank line after at most one blank line and any marker lines.
// Returns null when that line is not a lyric row. `gap` lists the blank and marker lines consumed with it.
// v33b (f): one short non-label line may sit between the swara row and its lyric row. It is skipped only when it is not lyric-like, not notation,
// not a marker or label, has at most three tokens and no bar, and the next non-blank line is lyric-like. The skipped line is not consumed; it stays
// an ordinary unaligned line. Both sides are tested (positive and negative cases) in v33b-*.test.mjs.
const isSkippableShortLine = text => {
  const t = sahityaRowText(text);
  if (!t || t.includes('|') || t.split(/\s+/).length > 3) return false;
  return !isSahityaRow(t) && !looksLikeNotation(t) && !containsUnsupportedNotation(t) && !sectionLabelOf(t) && !isLyricMarkerLine(t) && !heading(t);
};
function nextNonBlankIsLyric(lines, j) {
  for (let k = j + 1; k < lines.length; k++) { const t = String(lines[k] ?? '').trim(); if (t) return isSahityaRow(t); }
  return false;
}
function findLyricRow(lines, index) {
  const gap = [];
  let blanks = 0, skipped = false;
  for (let j = index + 1; j < lines.length; j++) {
    const text = String(lines[j] ?? '').trim();
    if (!text) { blanks += 1; if (blanks > 1) return null; gap.push(j); continue; }
    if (isLyricMarkerLine(text)) { gap.push(j); continue; }
    if (!skipped && isSkippableShortLine(text) && nextNonBlankIsLyric(lines, j)) { skipped = true; continue; }
    return (isSahityaRow(text) || asWrittenLyricRow(text, false)) ? { lyricIndex: j, gap } : null;
  }
  return null;
}
// Lyric units of one segment: a sustain token, or one syllable per hyphen-separated piece.
// v34: a sustain token is one unit per mark ('----' is four), and attached trailing hyphens are sustain units ('di--' is di, -, -).
// joined: a hyphenated word stays one syllable ('Ta-ka'); otherwise each hyphen-separated piece is a syllable.
function lyricUnits(segment, joined = false) {
  return segment.split(/\s+/).filter(Boolean).flatMap(token => {
    if (SAHITYA_SUSTAIN.test(token)) return Array.from({ length: token.length }, () => ({ sustain: true }));
    const trailing = token.match(/-+$/)?.[0].length ?? 0;
    const body = token.slice(0, token.length - trailing);
    const pieces = joined ? (body ? [body] : []) : body.split('-').filter(Boolean);
    return [...pieces.map(text => ({ sustain: false, text })), ...Array.from({ length: trailing }, () => ({ sustain: true }))];
  });
}
// Slot kinds of one swara segment: pitch, sustain (- or ,) or rest (_ or ;). Expression marks (~...) are not slots.
function swaraKinds(segment) {
  return notationTokens(segment).filter(t => !t.startsWith('~')).map(t => SWARA_SUSTAIN.test(t) ? 'sustain' : /^_$/.test(t) ? 'rest' : 'pitch');
}
function eventsMatchKinds(events, start, kinds) {
  // A display letter tile (v33) occupies a pitch slot for lyric alignment; it has no pitch.
  return kinds.every((k, i) => k === 'pitch' ? (events[start + i]?.kind === 'pitch' || events[start + i]?.displayRole === 'letter') : events[start + i]?.kind === 'rest');
}
// Tile assignment for one segment (a bar, or a whole row). Returns {mode, tiles} with one entry per slot (a text, {sustain: true} or null), or null.
// 'total': lyric units equal all slots one-to-one; a pitch slot takes a syllable, a sustain slot takes a sustain marker; the first slot is a pitch.
// 'sounded': syllables equal the sounded (pitch) slots; a sustain slot continues the syllable before it when no rest intervenes.
function matchTiles(kinds, units) {
  if (kinds.length && units.length === kinds.length && kinds[0] === 'pitch' && kinds.every((k, i) => k === 'pitch' ? !units[i].sustain : k === 'sustain' ? units[i].sustain : false)) {
    return { mode: 'total', tiles: kinds.map((k, i) => k === 'pitch' ? { text: units[i].text } : { sustain: true }) };
  }
  const pitches = kinds.filter(k => k === 'pitch').length;
  const syllables = units.filter(u => !u.sustain);
  if (!pitches || syllables.length !== pitches) return null;
  let next = 0, open = false;
  const tiles = kinds.map(k => {
    if (k === 'pitch') { open = true; return { text: syllables[next++].text }; }
    if (k === 'sustain' && open) return { sustain: true };
    open = false;
    return null;
  });
  return { mode: 'sounded', tiles };
}
// Writes the matched tiles onto the events of one segment. Pitches, durations and event kinds are never changed.
function applyTiles(events, start, kinds, tiles, mode) {
  kinds.forEach((_, i) => {
    const tile = tiles[i];
    if (!tile) return;
    const event = events[start + i];
    if (tile.sustain) event.lyricSustain = true; else event.lyric = tile.text;
    event.lyricAlignment = 'note';
    event.lyricMode = mode;
  });
}
// Pairs one lyric row with the swara row above it. Bar counts equal: each bar is matched on its own (note-aligned when it matches, otherwise
// bar-aligned text for that bar, or phrase-aligned for a one-bar row). Bar counts differ or only one side has bars: the whole row is matched
// as one segment (total, then sounded), else the whole lyric text is phrase-aligned across all events. A row is never dropped, and unequal
// bar counts are never matched bar by bar. Writes events only for note-aligned tiles.
function pairLyricRow(swaraRow, events, lyricRow, manual = false, block = false) {
  // v33e: a lyric-like line with inline parentheses or attached '+' count markers pairs as written (asWrittenLyricRow). Manual lyrics never take this route.
  const regular = manual ? isManualSahityaRow(lyricRow) : block ? blockLyricLine(lyricRow) : isSahityaRow(lyricRow);
  const asWritten = !manual && !regular && asWrittenLyricRow(lyricRow, block);
  if (!events.length || !(regular || asWritten)) return null;
  const flag = asWritten ? { lyricAsWritten: true } : {};
  const lyric = lyricBody(sahityaRowText(lyricRow));
  // Tile matching uses a cleaned copy (cleanLyricForCount); the displayed and stored text stays as written.
  const counted = asWritten ? cleanLyricForCount(lyric) : lyric;
  const swaraBars = String(swaraRow).split('|').map(s => s.trim()).filter(Boolean);
  const lyricBars = lyric.split('|').map(s => s.trim()).filter(Boolean);
  const countBars = counted.split('|').map(s => s.trim()).filter(Boolean);
  const plainText = lyricBars.join(' ');
  const phraseFallback = () => ({ lyricText: plainText, lyricBars: [{ start: 0, end: events.length, text: plainText, alignment: 'phrase' }], lyricAlignment: 'phrase', lyricInput: lyric, ...flag });
  if (!swaraBars.length || !lyricBars.length) return phraseFallback();
  if (countBars.length !== lyricBars.length) return phraseFallback();
  const slots = swaraBars.map(swaraKinds);
  const slotCount = slots.reduce((n, k) => n + k.length, 0);
  if (swaraBars.length === lyricBars.length && slots.every(k => k.length) && slotCount === events.length) {
    let cursor = 0;
    const plan = slots.map((kinds, b) => {
      const start = cursor;
      cursor += kinds.length;
      const match = eventsMatchKinds(events, start, kinds) ? matchTiles(kinds, lyricUnits(countBars[b])) : null;
      return { start, end: cursor, text: lyricBars[b], kinds, match };
    });
    for (const p of plan) if (p.match) applyTiles(events, p.start, p.kinds, p.match.tiles, p.match.mode);
    const bars = plan.map(p => ({ start: p.start, end: p.end, text: p.text, alignment: p.match ? 'note' : (plan.length === 1 ? 'phrase' : 'bar') }));
    return { lyricText: plainText, lyricBars: bars, lyricAlignment: bars.every(b => b.alignment === 'note') ? 'note' : (bars.length === 1 ? bars[0].alignment : 'bar'), lyricInput: lyric, ...flag };
  }
  const allKinds = slots.flat();
  if (allKinds.length && allKinds.length === events.length && eventsMatchKinds(events, 0, allKinds)) {
    const match = matchTiles(allKinds, lyricUnits(counted.replaceAll('|', ' ')));
    if (match) {
      applyTiles(events, 0, allKinds, match.tiles, match.mode);
      return { lyricText: plainText, lyricBars: [{ start: 0, end: events.length, text: plainText, alignment: 'note' }], lyricAlignment: 'note', lyricInput: lyric, ...flag };
    }
  }
  return phraseFallback();
}
// Pairs the lyric row below the song swara row at `index`. A wrapped continuation (the next line, with no blank between) is joined only when
// the joined text yields more note-aligned tiles than the first line alone; otherwise it is counted as unpaired and not attached.
// Writes events only for the chosen pairing. Returns the phrase fields (or null), the consumed line indices and the unpaired count.
// v33 block pairing. Rule: a swara block is a contiguous run of notation lines that each end in a bar (| or ||). It needs at least two lines. Below it, at most one blank line and any marker lines may sit before a lyric run:
// consecutive lines that pass blockLyricLine. Equal counts pair swara line k with lyric line k. Unequal counts pair nothing; the lyric run is
// consumed (never parsed as notation) and counted as unpaired. The lyric-like words of such a run are judged by position and count, not by
// their letters. A genuine swara-over-swara run (a second bar-ended swara run, or any line with a bar, digit, colon or punctuation) is not lyric.
const isBlockRunLine = text => { const t = String(text ?? '').trim(); return Boolean(t) && !isLyricMarkerLine(t) && looksLikeNotation(t); };
const endsWithBar = text => /\|\s*$/.test(String(text ?? '').trim());
const endsWithDoubleBar = text => /\|\|\s*$/.test(String(text ?? '').trim());
const isDoubleBarOnly = text => /^\|\|$/.test(String(text ?? '').trim());
// v34: a line whose tokens are only swara letters, swara clusters and sustain or rest marks is notation-like, never a lyric line ('S ; ; ;', 'P np pm').
const isSwaraLikeLine = text => { const tokens = String(text ?? '').replaceAll('|', ' ').trim().split(/\s+/).filter(Boolean); return tokens.length > 0 && tokens.every(t => /^(?:[SRGMPDNsrgmpdn][123]?['′.]*|[;,_-])+$/.test(t)); };
const isBlockLyricLine = text => !isSwaraLikeLine(text) && (blockLyricLine(text) || asWrittenLyricRow(text, true));
// v34 column tolerance: a lyric unit may sit at most this many characters from its swara tile (tier 2b).
const COLUMN_TOLERANCE = 2;
// v34 block pairing. A swara block is a run of notation rows that ends at a '||' row (a row ending in '||', or a line that is only '||'); its rows
// need not end in bars. A run without '||' is a block only when every row ends in a bar (v33 rule). A block needs two or more swara rows.
// Below it, the lyric block runs through contiguous lyric lines: marker lines may sit before them, a single blank line may sit between lyric
// lines, and a double blank, a swara-like line, a heading or other text ends it. Its line count need not equal the row count.
// The whole lyric block is consumed by the block (never parsed as notation) and is always shown beneath each row.
function swaraBlockAt(lines, index) {
  if (!isBlockRunLine(lines[index])) return null;
  // The run is bounded above by a lyric or non-swara line (a previous block's lyric separates it); a lone '||' line ends the previous run.
  let start = index;
  while (start > 0 && isBlockRunLine(lines[start - 1]) && !isDoubleBarOnly(lines[start - 1])) start--;
  // A '||' row marks the block end but swara rows may continue below it: the run ends at the last swara row before a non-swara line.
  let end = index, terminated = endsWithDoubleBar(lines[index]);
  for (;;) {
    const next = end + 1;
    if (next >= lines.length) break;
    if (isDoubleBarOnly(lines[next])) { end = next; terminated = true; break; }
    if (!isBlockRunLine(lines[next])) break;
    end = next;
    if (endsWithDoubleBar(lines[end])) terminated = true;
  }
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
  let rows;
  if (terminated) {
    rows = range(start, end).filter(k => isBlockRunLine(lines[k]));
  } else {
    if (!endsWithBar(lines[index])) return null;
    start = index;
    while (start > 0 && isBlockRunLine(lines[start - 1]) && endsWithBar(lines[start - 1])) start--;
    end = index;
    while (end + 1 < lines.length && isBlockRunLine(lines[end + 1]) && endsWithBar(lines[end + 1])) end++;
    rows = range(start, end);
  }
  if (rows.length < 2 || !rows.includes(index)) return null;
  const lyric = [], gap = [];
  let j = end + 1, blanks = 0, pending = [];
  while (j < lines.length) {
    const t = String(lines[j] ?? '').trim();
    if (!t) { blanks += 1; if (blanks > 1) break; pending.push(j); j += 1; continue; }
    if (isLyricMarkerLine(t)) { pending.push(j); j += 1; continue; }
    if (!isBlockLyricLine(lines[j])) break;
    lyric.push(j); gap.push(...pending); pending = []; blanks = 0; j += 1;
  }
  return { start, end, rows, lyric, gap };
}
// Columns of the swara tiles of one row: one entry per notation piece (cluster letters split), in event order. Expression tokens (~) have no tile.
function rowPieces(text) {
  const pieces = [];
  for (const m of String(text ?? '').matchAll(/[^\s|]+/g)) {
    if (m[0].startsWith('~')) continue;
    for (const p of m[0].matchAll(/[SRGMPDNsrgmpdn][123]?['′.]*|[;,_-]/g)) pieces.push({ col: m.index + p.index });
  }
  const expected = notationTokens(String(text ?? '')).filter(t => !t.startsWith('~')).length;
  return pieces.length === expected ? pieces : null;
}
// Columns of the lyric units of one raw lyric line. A trailing hyphen run is a sustain unit per hyphen; a sustain token is one unit per mark.
function columnUnits(line) {
  const out = [];
  for (const m of String(line ?? '').matchAll(/\S+/g)) {
    const tok = m[0], base = m.index;
    if (SAHITYA_SUSTAIN.test(tok)) { for (let i = 0; i < tok.length; i++) out.push({ sustain: true, col: base + i }); continue; }
    const trailing = tok.match(/-+$/)?.[0].length ?? 0;
    const body = tok.slice(0, tok.length - trailing);
    let off = 0;
    for (const piece of body.split('-')) { if (piece) out.push({ sustain: false, text: piece, col: base + off }); off += piece.length + 1; }
    for (let i = 0; i < trailing; i++) out.push({ sustain: true, col: base + body.length + i });
  }
  return out;
}
// Tier 2b: column proximity for one row and its own lyric line. Each syllable takes the nearest pitch tile (distinct tiles, within COLUMN_TOLERANCE);
// each sustain takes the nearest tile within tolerance. Any unit that cannot be placed fails the whole row (it is then phrase-aligned, not dropped).
function columnTiles(rowText, kinds, lyricLine) {
  const pieces = rowPieces(rowText);
  if (!pieces || pieces.length !== kinds.length) return null;
  const units = columnUnits(lyricLine);
  if (!units.some(u => !u.sustain)) return null;
  const tiles = new Array(kinds.length).fill(null), taken = new Set();
  const nearest = (col, ok) => {
    let best = -1, dist = Infinity;
    pieces.forEach((p, i) => { if (ok(i) && Math.abs(p.col - col) < dist) { dist = Math.abs(p.col - col); best = i; } });
    return { i: best, dist };
  };
  for (const u of units) {
    if (u.sustain) {
      const n = nearest(u.col, () => true);
      // v34b3: a sustain with no tile within tolerance (for example a dash run past the last tile) is absorbed as the continuation of the
      // syllable placed before it. Before any syllable it still fails the row.
      if (n.i < 0 || n.dist > COLUMN_TOLERANCE) { if (taken.size) continue; return null; }
      if (tiles[n.i] === null) tiles[n.i] = { sustain: true };
      continue;
    }
    const n = nearest(u.col, i => kinds[i] === 'pitch');
    if (n.i < 0 || n.dist > COLUMN_TOLERANCE || taken.has(n.i)) return null;
    taken.add(n.i);
    tiles[n.i] = { text: u.text };
  }
  return taken.size ? tiles : null;
}
// Tier 1 / 2 / 2b for one row against one lyric line. Tier 1: total (one syllable per pitch tile, one sustain per sustain tile). Tier 2: sounded
// (syllables per sounded tile, sustain continues). Split hyphenated syllables are tried first; the joined form ('Ta-ka' as one syllable) only when it matches.
function tileRowFrom(row, lineText) {
  if (!row.events || !row.kinds || !eventsMatchKinds(row.events, 0, row.kinds)) return null;
  const body = lyricBody(sahityaRowText(lineText));
  for (const joined of [false, true]) {
    const m = matchTiles(row.kinds, lyricUnits(body, joined));
    if (m) return { tiles: m.tiles, mode: m.mode, tier: m.mode === 'total' ? 1 : 2 };
  }
  const col = columnTiles(row.text, row.kinds, lineText);
  return col ? { tiles: col, mode: 'column', tier: '2b' } : null;
}
// Per-row tile plan for one block. Equal line and row counts: each row tries its own lyric line. Otherwise the whole block is matched as one stream
// (Tier 1 or 2, block scope). Returns one entry per row (or null for phrase-aligned).
function planBlockTiles(rows, lyricLines) {
  if (lyricLines.length === rows.length) return rows.map((row, k) => tileRowFrom(row, lyricLines[k]));
  if (!rows.every(r => r.events && r.kinds && eventsMatchKinds(r.events, 0, r.kinds))) return rows.map(() => null);
  const kinds = rows.flatMap(r => r.kinds);
  const joinedLine = lyricLines.map(l => lyricBody(sahityaRowText(l))).join(' ');
  for (const joined of [false, true]) {
    const m = matchTiles(kinds, lyricUnits(joinedLine, joined));
    if (!m) continue;
    let at = 0;
    return rows.map(r => { const part = m.tiles.slice(at, at + r.kinds.length); at += r.kinds.length; return { tiles: part, mode: m.mode, tier: m.mode === 'total' ? 1 : 2, scope: 'block' }; });
  }
  return rows.map(() => null);
}
// Pairs the swara row at `index` with its block's lyric block. `parse(text)` returns the playable events of a row (or null). Other rows are parsed
// here so the whole block is planned from the same input; only this row's events are changed.
function pairBlockBelow(swaraRow, events, lines, index, parse) {
  const block = swaraBlockAt(lines, index);
  if (!block) return null;
  const rows = block.rows.map(k => ({ index: k, text: lines[k], kinds: swaraKinds(lines[k]), events: k === index ? events : parse(lines[k]) }));
  // J1: an abandoned block leaves its lyric lines unconsumed; the lyric-like ones are counted here (same predicate as the UI counter at 1354).
  // J2: the caller invokes this once per valid row, so the block count is reported by the first valid row only (counted once per block).
  if (rows.some(r => !r.events)) {
    const firstValid = rows.find(r => r.events);
    return { sahitya: null, consumed: [], unpaired: firstValid?.index === index ? block.lyric.filter(k => isSahityaRow(lines[k])).length : 0 };
  }
  const consumed = [...block.gap, ...block.lyric];
  if (!block.lyric.length) return { sahitya: null, consumed: block.gap.slice(), unpaired: 0 };
  const lyricLines = block.lyric.map(k => lines[k]);
  // v33e inside a block: as-written lines are counted through their cleaned copy (parentheses unwrapped, '+' dropped); the stored text stays as written.
  const asWritten = lyricLines.some(l => !blockLyricLine(l));
  const countLines = lyricLines.map(l => (blockLyricLine(l) ? l : cleanLyricForCount(lyricBody(sahityaRowText(l)))));
  const plan = planBlockTiles(rows, countLines);
  const k = block.rows.indexOf(index);
  const mine = plan[k];
  const blockText = lyricLines.map(l => lyricBody(sahityaRowText(l))).join(' / ');
  const sourceText = lyricLines.join('\n');
  if (mine) {
    applyTiles(events, 0, rows[k].kinds, mine.tiles, mine.mode);
    const perLine = mine.scope !== 'block' && lyricLines.length === block.rows.length;
    const own = perLine ? lyricBody(sahityaRowText(lyricLines[k])) : blockText;
    return { sahitya: { lyricText: own, lyricAlignment: 'note', lyricBars: [{ start: 0, end: events.length, text: own, alignment: 'note' }], lyricInput: sourceText, lyricBlock: true, lyricTier: mine.tier, lyricTierScope: mine.scope ?? 'line', ...(asWritten ? { lyricAsWritten: true } : {}) }, consumed, unpaired: 0 };
  }
  return { sahitya: { lyricText: blockText, lyricAlignment: 'phrase', lyricBars: [{ start: 0, end: events.length, text: blockText, alignment: 'phrase' }], lyricInput: sourceText, lyricBlock: true, lyricTier: 3, ...(asWritten ? { lyricAsWritten: true } : {}) }, consumed, unpaired: 0 };
}
function pairSahityaBelow(swaraRow, events, lines, index, ctx = null) {
  const blockResult = ctx?.parse ? pairBlockBelow(swaraRow, events, lines, index, ctx.parse) : null;
  if (blockResult) return blockResult;
  const look = findLyricRow(lines, index);
  if (!look) return { sahitya: null, consumed: [], unpaired: 0 };
  const trial = text => {
    const copy = events.map(e => ({ ...e }));
    pairLyricRow(swaraRow, copy, text);
    return copy.filter(e => e.lyricAlignment === 'note').length;
  };
  let text = lines[look.lyricIndex];
  const consumed = [...look.gap, look.lyricIndex];
  let unpaired = 0;
  const next = look.lyricIndex + 1;
  if (next < lines.length && isSahityaRow(lines[next]) && !isLyricMarkerLine(lines[next])) {
    if (trial(`${text} ${lines[next]}`) > trial(text)) { text = `${text} ${lines[next]}`; consumed.push(next); }
    else unpaired += 1;
  }
  return { sahitya: pairLyricRow(swaraRow, events, text), consumed, unpaired };
}
function blockLyricLine(text) {
  if (sectionLabelOf(String(text ?? '').trim())) return false;
  const row = lyricBody(sahityaRowText(text));
  if (!row || /[:：=＝.!?()\[\]{}|~\d]/.test(row) || row.startsWith('#') || heading(row)) return false;
  const tokens = row.split(/\s+/).filter(Boolean);
  return tokens.some(t => /\p{L}/u.test(t)) && tokens.every(t => SAHITYA_SUSTAIN.test(t) || SAHITYA_WORD.test(t)) && lyricProseRatio(row) < LYRIC_PROSE_RATIO;
}
// v33e: as-written lyric lines. A line with inline parentheses or attached '+' count markers is paired at phrase level with its text kept as
// written (phrase-level pairing needs no token interpretation). Gates, in the user's rule set: not a section label or heading; not a whole
// line enclosed in parentheses or brackets; not a digit or marker line; not swara notation; a letter present; and the stopword/prose ratio
// below LYRIC_PROSE_RATIO. Structural marks (colon, equals, sentence marks, square and curly brackets) reject the line; in block mode pipes,
// tildes and digits reject it too. Tile alignment uses a cleaned copy (cleanLyricForCount: '+' dropped, parentheses unwrapped) only when its
// count matches exactly (matchTiles).
function cleanLyricForCount(text) {
  return String(text ?? '').replace(/\+/g, '').replace(/[()]/g, '').replace(/\s+/g, ' ').trim();
}
function asWrittenLyricRow(text, block = false) {
  const trimmed = String(text ?? '').trim();
  const raw = lyricBody(sahityaRowText(trimmed));
  if (!raw || sectionLabelOf(raw) || raw.startsWith('#') || !/[()+]/.test(raw)) return false;
  if (/^\([^()]*\)$/.test(raw.replace(/\+/g, '').trim())) return false;
  if (/[:：=＝.!?\[\]{}]/.test(raw) || (block && /[|~\d]/.test(raw))) return false;
  if (heading(raw) || isLyricMarkerLine(trimmed)) return false;
  const row = cleanLyricForCount(raw);
  if (!/\p{L}/u.test(row)) return false;
  if (looksLikeNotation(row) || containsUnsupportedNotation(row) || containsUnsupportedLatinSyllables(row)) return false;
  return lyricProseRatio(row) < LYRIC_PROSE_RATIO;
}
// v32c helpers. Status text for the UI, section labels for unaligned lyrics, and manual lyrics for one song row.
export const LYRIC_NONE_STATUS_TEXT = 'No paired lyric lines found in this notation source';
const SECTION_LABELS = [[/^pallavi$/, 'Pallavi'], [/^anu ?pallavi$/, 'Anupallavi'], [/^(?:charanam|caranam|charana)$/, 'Charanam'], [/^chitta ?swar(?:a|as|am|ams)$/, 'Chitta Swaras'], [/^(?:sahityam|sahithyam|sahitya)$/, 'Sahityam'], [/^lyrics?$/, 'Lyrics']];
// A recognised lyric section label (case, diacritic and trailing colon insensitive), or null.
function sectionLabelOf(line) {
  const t = String(line ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s*\(\s*lyrics?\s*\)\s*$/, '').replace(/\s*[:：]\s*$/, '').replace(/\s+/g, ' ').trim();
  const hit = SECTION_LABELS.find(([pattern]) => pattern.test(t));
  return hit ? hit[1] : null;
}
// Short, stable, non-reversible key part (FNV-1a, 32 bits). Stored keys hold no note text.
function shortHash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
const LYRIC_EVENT_FIELDS = ['lyric', 'lyricSustain', 'lyricAlignment', 'lyricMode'];
const withoutLyricFields = events => events.map(event => { const copy = { ...event }; for (const key of LYRIC_EVENT_FIELDS) delete copy[key]; return copy; });
// Lyric fields for one song row and one lyric line, computed on copies of the events. Null when the text is not a lyric row.
function lyricFieldsFor(phrase, lyricText, manual = false) {
  const events = withoutLyricFields(phrase.events);
  const fields = pairLyricRow(phrase.originalNotation, events, lyricText, manual, phrase.lyricBlock === true);
  return fields ? { ...fields, events } : null;
}
// Replaces the lyric of one single song row with typed text, using the same tile, sounded, bar and phrase rules as extracted lyrics.
// Returns {ok, phrase} with a new phrase object, or {ok:false, reason}. The extracted source row is kept so clearManualLyric can restore it.
export function applyManualLyric(phrase, text) {
  if (!phrase || phrase.activity !== 'song' || typeof phrase.originalNotation !== 'string' || phrase.originalNotation.includes('\n')) return { ok: false, reason: 'Manual lyrics apply to one song notation row.' };
  if (typeof text !== 'string' || text.length > 2000) return { ok: false, reason: 'Lyric text must be at most 2000 characters.' };
  const lyric = sahityaRowText(text);
  if (!lyric) return { ok: false, reason: 'Enter syllables for this row, or clear the manual lyric.' };
  if (!isManualSahityaRow(lyric)) return { ok: false, reason: 'Use words or syllables separated by spaces or hyphens; numbers, notation and punctuation are not lyric syllables.' };
  const fields = lyricFieldsFor(phrase, lyric, true);
  if (!fields) return { ok: false, reason: 'This text could not be aligned to the row.' };
  const previous = phrase.lyricSource === 'manual' ? phrase.extractedLyricSourceText : phrase.lyricSourceText;
  const next = { ...phrase, events: fields.events, lyricText: fields.lyricText, lyricBars: fields.lyricBars, lyricAlignment: fields.lyricAlignment, lyricStatus: 'paired', lyricSource: 'manual', manualLyric: lyric, lyricSourceText: lyric };
  if (previous === undefined) delete next.extractedLyricSourceText; else next.extractedLyricSourceText = previous;
  return { ok: true, phrase: next };
}
// Removes the manual lyric and restores the extracted lyric of the row (none when the row had no extracted lyric). Other phrases are returned unchanged.
export function clearManualLyric(phrase) {
  if (!phrase || phrase.lyricSource !== 'manual') return phrase;
  const { manualLyric, lyricSource, extractedLyricSourceText, lyricSourceText, lyricText, lyricBars, lyricAlignment, lyricStatus, ...rest } = phrase;
  const base = { ...rest, events: withoutLyricFields(phrase.events), lyricStatus: 'none' };
  if (extractedLyricSourceText === undefined) return base;
  const fields = lyricFieldsFor(base, extractedLyricSourceText);
  if (!fields) return base;
  return { ...base, events: fields.events, lyricText: fields.lyricText, lyricBars: fields.lyricBars, lyricAlignment: fields.lyricAlignment, lyricStatus: 'paired', lyricSourceText: extractedLyricSourceText };
}
// v32f: a combined phrase (song, alapana or kalpana rows of one document, joined by newlines) is built from its rows at preparation time.
// After one row's manual lyric is saved or cleared, copy that row state into the combined phrase in lockstep, using the same offsets and
// lyric-bar/alignment rules as prepareLesson. Returns a new array; a combined phrase whose rows no longer match is returned unchanged.
const isCombinedSongPhrase = p => Boolean(p) && typeof p.originalNotation === 'string' && p.originalNotation.includes('\n') && ['song', 'alapana', 'kalpanaSwara'].includes(p.activity) && typeof p.document === 'string';
export function refreshCombinedLyrics(phrases) {
  return phrases.map(combined => {
    if (!isCombinedSongPhrase(combined)) return combined;
    const lines = combined.originalNotation.split('\n');
    const rows = phrases.filter(p => p && p !== combined && !isCombinedSongPhrase(p) && p.activity === combined.activity && p.document === combined.document);
    if (rows.length !== lines.length || rows.some((row, i) => row.originalNotation !== lines[i])) return combined;
    if (rows.reduce((n, row) => n + row.events.length, 0) !== combined.events.length) return combined;
    const events = combined.events.map(event => { const copy = { ...event }; for (const key of LYRIC_EVENT_FIELDS) delete copy[key]; return copy; });
    const lyricBars = [];
    let offset = 0;
    for (const row of rows) {
      row.events.forEach((event, j) => { for (const key of LYRIC_EVENT_FIELDS) if (event[key] !== undefined) events[offset + j][key] = event[key]; });
      for (const bar of row.lyricBars ?? []) lyricBars.push({ ...bar, start: bar.start + offset, end: bar.end + offset });
      offset += row.events.length;
    }
    const next = { ...combined, events, ...(combined.activity === 'song' ? { lyricStatus: rows.some(r => r.lyricStatus === 'paired') ? 'paired' : 'none' } : {}) };
    delete next.lyricBars; delete next.lyricAlignment;
    if (lyricBars.length) { next.lyricBars = lyricBars; next.lyricAlignment = new Set(lyricBars.map(b => b.alignment)).size === 1 ? lyricBars[0].alignment : 'bar'; }
    return next;
  });
}
// v33 lowercase swara handling. 'display' (default): a lowercase or mixed-case swara letter is recognised structurally and shown as written,
// with no pitch (a silent display tile that still advances playback). 'twelve': in a row that contains lowercase letters, the standard
// 12-note ASCII convention applies: lowercase r g m d n read as R1 G2 M1 D1 N2, and the uppercase R G M D N in that row read as R2 G3 M2 D2 N3.
// Lowercase s and p have no stated mapping and stay display tiles in both modes. Uppercase-only rows never change.
// v34: 'auto' (default) plays lowercase letters when the raga profile resolves, else shows them only; 'display' shows only; 'twelve' plays (through the
// resolved profile when one resolves, otherwise the 12-note map). Stored v33 values without an explicit flag are read as 'auto' (see app/storage).
export const LOWERCASE_MODES = Object.freeze(['auto', 'display', 'twelve']);
const TWELVE_LOWERCASE = Object.freeze({ r: 'R1', g: 'G2', m: 'M1', d: 'D1', n: 'N2' });
const TWELVE_ROW_UPPER = Object.freeze({ R: 'R2', G: 'G3', M: 'M2', D: 'D2', N: 'N3' });
// A display tile: silent in playback (rest kind, not bridgeable by movement proposals), labelled with the letters as written.
const displayTile = (letter, beats, role) => ({ id: uuid(), kind: 'rest', beats, explicitRest: true, displayOnly: true, displayRole: role, displayLetter: letter });
// v36 helpers. Cluster sizes align with notationTokens output: a whitespace word of two or more swaras (pmgm, gm) is one cluster.
function clusterSizesOf(text) {
  const sizes = [];
  for (const word of String(text).replaceAll('|', ' ').trim().split(/\s+/).filter(Boolean)) {
    const pieces = notationTokens(word);
    const swaraOnly = pieces.length > 1 && pieces.every(p => /^[SRGMPDNsrgmpdn]/.test(p));
    for (let i = 0; i < pieces.length; i++) sizes.push(swaraOnly ? pieces.length : 1);
  }
  return sizes;
}
const swaraTextOf = token => String(token).replace(/:.*$/, '').replace(/['′.]+$/, '');
// tokenKey = sectionIndex:lineIndex:tokenIndex:swaraText. Token index counts non-expression tokens, which align one-to-one with events.
function assignTokenKeys(events, line, sectionIndex, lineIndex) {
  const tokens = notationTokens(line).filter(t => !t.startsWith('~'));
  if (tokens.length !== events.length) return;
  events.forEach((e, i) => { if (e.kind === 'pitch' || e.kind === 'hold') e.tokenKey = `${sectionIndex}:${lineIndex}:${i}:${swaraTextOf(tokens[i])}`; });
}
// Notation rows only: dot-only lines are attached to the swara line by column, then ASCII/Unicode octave marks are canonicalised.
function normalizeNotationOptions(o) {
  const style = ['auto', 'kriti', 'case-octave', 'equal'].includes(o?.notationStyle) ? o.notationStyle : 'auto';
  return { notationStyle: style, smartOctaveFlow: o?.smartOctaveFlow !== false, octaveOverrides: o?.octaveOverrides && typeof o.octaveOverrides === 'object' ? o.octaveOverrides : {} };
}
// Auto applies a detected dialect only at confidence 0.6 or more; below that, lowercase letters keep the v34 12-tone meaning.
function resolveDialect(sourceText, requested) {
  const detection = typeof sourceText === 'string' ? detectDialect(sourceText) : { style: 'plain', confidence: 0, reasons: [] };
  const applied = requested === 'auto' ? (detection.style !== 'plain' && detection.confidence >= 0.6 ? detection.style : 'plain') : requested;
  return { detected: detection.style, applied, confidence: detection.confidence, reasons: detection.reasons };
}
const notationFormula = events => events.map(e => e.kind === 'pitch' ? label(e) : e.kind === 'hold' ? '-' : '_').join(' ');
// Runs the register choice over all notation rows of one lesson. Section starts and double barlines are breaks; generated phrases are fixed.
function applyOctaveFlowToPhrases(phrases, rowBreaks, { smartOctaveFlow, octaveOverrides }) {
  const flat = [], breaks = new Set(), spans = [];
  for (const phrase of phrases) {
    const isRow = rowBreaks.has(phrase);
    if (!isRow || rowBreaks.get(phrase)) breaks.add(flat.length);
    const start = flat.length;
    for (const e of phrase.events) {
      const override = isRow && e.kind === 'pitch' && e.tokenKey !== undefined ? octaveOverrides[e.tokenKey] : undefined;
      flat.push(Number.isInteger(override) && override >= -2 && override <= 2 ? { ...e, octave: override, octaveSource: 'override' } : e);
    }
    spans.push({ phrase, start, end: flat.length, isRow });
    if (!isRow) breaks.add(flat.length);
  }
  const hasDefault = flat.some(e => e.kind === 'pitch' && e.octaveSource === 'default');
  const resolved = resolveOctaves(flat, { smartOctaveFlow, sectionBreaks: [...breaks] });
  let inferredCount = 0, explicitCount = 0;
  for (const span of spans) {
    if (!span.isRow) continue;
    const before = span.phrase.events, updated = resolved.slice(span.start, span.end);
    if (span.phrase.originalNotation === notationFormula(before)) span.phrase.originalNotation = notationFormula(updated);
    span.phrase.events = updated;
    for (const e of updated) { if (e.kind !== 'pitch') continue; if (e.octaveSource === 'inferred') inferredCount++; else if (e.octaveSource === 'explicit' || e.octaveSource === 'override') explicitCount++; }
  }
  return { applied: smartOctaveFlow && hasDefault, inferredCount, explicitCount };
}
export function parseNotation(text, profile = null, { sourceConvention = true, lowercaseMode = 'display', notationStyle = 'plain', caseOctave = false, unknownTokenPlaceholder = true } = {}) {
  // v34: 'twelve' plays lowercase letters. With a resolved profile a lowercase letter is the profile's unique swara with that letter (for example r in
  // a profile that defines only R3); a letter that resolves to none or to several stays a display tile. Without a profile the 12-note map applies.
  const mode = lowercaseMode === 'twelve' || caseOctave ? 'twelve' : 'display';
  const tokens = notationTokens(text), events = [], issues = [], notices = [], clusters = clusterSizesOf(text), unknownTokens = [];
  let previousEvent = null;
  const letterName = token => (token.match(/^([^:]+)/)?.[1] ?? '').replace(/['′.]+$/, '');
  // An honorific or title word ('Dr.' and similar) keeps the lowercase rejection: its letters are prose, not a display row (fail-closed control).
  const lowercaseAllowed = !/(?:^|\s)(?:Dr|Mr|Ms|Mrs|Prof|Smt|Shri)\.(?=\s|$)/.test(String(text));
  const hasLowercase = lowercaseAllowed && tokens.some(t => /^[srgmpdn]/.test(letterName(t)));
  const notes = profile?.swaras ?? Object.entries(SWARA_CENTS).map(([name, cents]) => ({ name, cents }));
  const lowercasePitch = letter => {
    if (mode !== 'twelve' || !/^[srgmpdn]$/.test(letter)) return null;
    if (profile) { const hits = notes.filter(n => n.name.startsWith(letter.toUpperCase())); return hits.length === 1 ? hits[0].name : null; }
    return TWELVE_LOWERCASE[letter] ?? null;
  };
  const twelveRow = mode === 'twelve' && !profile && hasLowercase;
  // A row with at least one lowercase letter that is not played by the active mode is a display row: its sustains become display tiles too.
  const displayRow = lowercaseAllowed && tokens.some(t => /^[srgmpdn]/.test(letterName(t)) && !lowercasePitch(letterName(t)));
  // F1: placeholder tiles only for a row that otherwise parses (at least two recognised swaras) and a Latin-letter-only token; source-study callers opt out.
  const recognisedSwaraTokens = tokens.filter(t => /^[SRGMPDNsrgmpdn][1-9]?['′.]*$/.test(letterName(t))).length;
  let previous = null;
  for (const [tokenIdx, token] of tokens.entries()) {
    const problem = message => { issues.push(`${token}: ${message}`); previous = null; };
    if (token.startsWith('~')) {
      if (!previous || !events.length || token.length < 2) { problem('Expression needs a preceding pitch; original mark is retained in source.'); continue; }
      (events.at(-1).expressions ??= []).push(token);
      continue;
    }
    const m = token.match(/^([^:]+)(?::(\d+)(?:\/(\d+))?)?$/);
    if (!m) { problem('Unsupported token; no partial row was played.'); continue; }
    const numerator = m[2] ? Number(m[2]) : 1, denominator = m[3] ? Number(m[3]) : 1, beats = numerator / denominator;
    if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator < 1 || denominator > 1_000_000 || !Number.isFinite(beats) || beats < 1 / 1024 || beats > 128) { problem('Duration must be 1/1024–128 beats with denominator at most 1000000.'); continue; }
    const suffix = m[1].match(/['′.]+$/)?.[0] ?? '';
    if (suffix.includes('.') && /['′]/.test(suffix)) { problem('Upper and lower register marks cannot be mixed.'); continue; }
    let name = suffix ? m[1].slice(0, -suffix.length) : m[1];
    // v36: S and P have no numbered variant; S1/P1 is read as S/P with a non-fatal notice instead of blocking the row.
    const numberedSP = name.match(/^([SP])[1-9]$/);
    if (numberedSP) { notices.push(`${token}: read as ${numberedSP[1]}; S and P have no numbered variant.`); name = numberedSP[1]; }
    let octave = suffix.includes('.') ? -suffix.length : suffix.length;
    // v36 sources: explicit marks (dot, apostrophe, or the Case-as-Octave letter case) are explicit; a bare swara is 'default' until the octave flow runs.
    let octaveSource = suffix ? 'explicit' : 'default';
    if (caseOctave && !suffix && /^[A-Z]/.test(m[1])) { octave = 1; octaveSource = 'explicit'; }
    if (caseOctave && !suffix && /^[a-z]/.test(m[1])) octaveSource = 'explicit';
    const dashSustain = name === '-';
    // v33: in a display row, ; , and - are sustain tiles (letters are not pitches, so no hold or rest bridging applies).
    if (displayRow && [';', ',', '-'].includes(name)) { if (octave) { problem('Sustain marks have no register.'); continue; } events.push({ ...displayTile(name, beats, 'sustain'), sustain: true }); continue; }
    // v33l/v33m: in the song convention ';' and ',' are sustains that hold the previous swara: a silent rest slot (for lyric alignment) that playback extends the previous pitch through.
    // Without a previous pitch it is an explicit rest, and the previous pitch is kept for a following hold.
    if (sourceConvention && (name === ';' || name === ',')) {
      if (octave) { problem('Rests have no register.'); continue; }
      // v36: the slot is kept for lyric alignment; its sustain (; = 2 units, , = 1 unit) is recorded on the sustained pitch.
      if (previous) { events.push({ id: uuid(), kind: 'rest', beats, sustain: true, holdsPrevious: true }); if (previousEvent && notationStyle !== 'equal') previousEvent.durationUnits += name === ';' ? 2 : 1; }
      else events.push({ id: uuid(), kind: 'rest', beats, explicitRest: true });
      continue;
    }
    if (sourceConvention && name === '-') name = '_';
    if (name === '_') {
      if (octave) { problem('Rests have no register.'); continue; }
      // A hyphen in the song convention stays a silent rest (playback unchanged). Its sustain flag lets movement proposals bridge it;
      // every other rest (_ ; ,) is marked explicitRest and is never bridged.
      // v36: each hyphen after a swara adds one unit to it and keeps that swara as the previous pitch, so a run of hyphens sustains it.
      const sustainsSwara = dashSustain && sourceConvention && previous && previousEvent;
      if (sustainsSwara && notationStyle !== 'equal') previousEvent.durationUnits += 1;
      events.push({ id: uuid(), kind: 'rest', beats, ...(dashSustain && sourceConvention ? { sustain: true } : { explicitRest: true }) }); if (!sustainsSwara) previous = null; continue;
    }
    if (name === '-') {
      if (!previous || octave) { problem('A hold needs a preceding pitch.'); continue; }
      events.push({ id: uuid(), kind: 'hold', beats, name: previous.name, cents: previous.cents, octave: previous.octave, octaveSource: previous.octaveSource }); continue;
    }
    if (/^[srgmpdn]/.test(name)) {
      if (!lowercaseAllowed) { problem('Lowercase register is ambiguous; use uppercase swaras and explicit dot/apostrophe registers.'); continue; }
      const played = lowercasePitch(name);
      if (played) name = played;
      // J1: the save validator caps a display letter at 8 characters. A longer lowercase word gets the same placeholder rules as an unrecognised Latin word, or is reported as unsupported.
      else if (m[1].length <= 8) { events.push(displayTile(m[1], beats, 'letter')); previous = null; continue; }
      else if (unknownTokenPlaceholder && recognisedSwaraTokens >= 2 && /^[A-Za-z]+$/.test(m[1])) { unknownTokens.push(tokenIdx); events.push({ id: uuid(), kind: 'rest', beats, explicitRest: true, unknownToken: true }); previous = null; continue; }
      else { problem('Display letter is longer than 8 characters; no partial row was played.'); continue; }
    }
    if (twelveRow && TWELVE_ROW_UPPER[name]) name = TWELVE_ROW_UPPER[name];
    else if (['R', 'G', 'M', 'D', 'N'].includes(name)) {
      const matches = profile ? notes.filter(n => n.name.startsWith(name)) : [];
      if (matches.length === 1) name = matches[0].name;
      else { problem('Choose an explicit swara variant or resolve the raga.'); continue; }
    }
    const matches = notes.filter(n => n.name === name);
    // Profiles are validated to define each swara name once, so the duplicate branch is kept only as a truthful fallback.
    // v36: an unrecognised Latin-letter token is a rest-like placeholder tile; the rest of the row still parses and plays (one notice counts it).
    if (matches.length === 0 && unknownTokenPlaceholder && recognisedSwaraTokens >= 2 && /^[A-Za-z]+$/.test(m[1])) { unknownTokens.push(tokenIdx); events.push({ id: uuid(), kind: 'rest', beats, explicitRest: true, unknownToken: true }); previous = null; continue; }
    if (matches.length === 0) { problem('Swara is not defined in the selected raga profile.'); continue; }
    if (matches.length > 1) { problem('Swara is defined more than once in the selected raga profile.'); continue; }
    if (octave < (profile?.minimumOctave ?? -8) || octave > (profile?.maximumOctave ?? 8)) { problem('Register is outside the selected profile.'); continue; }
    previous = { name, cents: matches[0].cents, octave, octaveSource };
    // Duration units: a cluster of n swaras shares one beat (speed 2 for n = 2, speed 3 for n >= 3); kriti gives upper-case swaras 2 units; equal gives 1.
    const cluster = clusters[tokenIdx] ?? 1;
    const durationUnits = notationStyle === 'equal' ? 1 : cluster > 1 ? 1 / cluster : (notationStyle === 'kriti' && /^[SRGMPDN]/.test(m[1]) ? 2 : 1);
    const speed = notationStyle === 'equal' || cluster < 2 ? 1 : cluster === 2 ? 2 : 3;
    previousEvent = { id: uuid(), kind: 'pitch', ...previous, beats, durationUnits, speed };
    events.push(previousEvent);
  }
  if (unknownTokens.length) notices.push(`${unknownTokens.length} unrecognised token${unknownTokens.length === 1 ? '' : 's'} shown as placeholder tile${unknownTokens.length === 1 ? '' : 's'}; the rest of the row plays. Token position${unknownTokens.length === 1 ? '' : 's'}: ${unknownTokens.slice(0, 3).map(i => i + 1).join(', ')}${unknownTokens.length > 3 ? ', ...' : ''}.`);
  return { events: issues.length ? [] : events, issues, notices, originalNotation: String(text), canPlay: !issues.length && events.some(e => e.kind === 'pitch'), displayRow };
}
// v36: ascent/descent path declarations. An alias-only declaration (ARO/AVA family) counts only as a complete pair; a lone alias line
// (for example an ARO line whose descent label is not recognised) falls back to the v35 handling, so the nominal profile still resolves.
function pathDeclarations(fields) {
  const up = fields.filter(f => ascentKeys.has(f.key)), down = fields.filter(f => descentKeys.has(f.key));
  if ([...up, ...down].some(f => V36_ALIAS_KEYS.has(f.key)) && (!up.length || !down.length)) return { up: [], down: [] };
  return { up, down };
}
function resolveSourceProfile(lines, nameOverride, explicit, catalog, issues) {
  const fields = lines.map(field).filter(Boolean);
  const names = fields.filter(f => ragaKeys.has(f.key)).map(f => f.value);
  if(!explicit&&!nameOverride&&names.some(name=>{const identity=ragaIdentityInfo(name);return identity.baseKey==='jaganmohini'&&identity.qualification==='unrecognized';})){
    issues.push(JAGAN_QUALIFIER_ISSUE);return null;
  }
  const melaLabels = fields.filter(f => melaKeys.has(f.key)).map(f => f.value);
  const sourceProfiles = names.map(n => findProfile(n, catalog));
  const melaProfiles = melaLabels.map(n => findProfile(n, catalog)).filter(p => p?.melakarta);
  const noticeBlockedOverride = () => { if (explicit || nameOverride) issues.push('Selected raga override was not applied because source Mela metadata is invalid or contradictory. Correct or remove that Mela declaration in the prepared-source review text, then reprepare; the original source remains retained.'); };
  if (melaLabels.length && (melaProfiles.length !== melaLabels.length || new Set(melaProfiles.map(p => p.name)).size !== 1)) {
    issues.push('Melakarta metadata is invalid or conflicting. Raga-dependent generation stopped; explicit numbered notes remain available.'); noticeBlockedOverride(); return null;
  }
  if (sourceProfiles.some(p => p && melaProfiles.some(m => p.melakarta ? m.melakarta !== p.melakarta : !p.swaras.every(n => m.swaras.some(parentNote => parentNote.name === n.name))))) {
    issues.push('Raga and Melakarta metadata conflict: the supplied parent is incompatible with the named nominal outline. Raga-dependent generation stopped; explicit numbered notes remain available.'); noticeBlockedOverride(); return null;
  }
  if (melaProfiles.length && sourceProfiles.some(p => p && !p.melakarta)) issues.push('Supplied Mela is compatible with the nominal swara set only; compatibility does not verify a unique janya parent or raga grammar.');
  if (names.some(n => !n.trim())) {
    issues.push('The imported raga name is blank. Select the intended profile before using declared paths; no named raga was invented.');
    if (!explicit && !nameOverride) return null;
  }
  const noticeBypassedPaths = () => { const d = pathDeclarations(fields); if (d.up.length || d.down.length) issues.push('Selected profile override bypassed imported ascending/descending path declarations. Selected saved/catalog paths were used; original path text remains retained and any difference is unverified.'); };
  if (explicit) {
    noticeBypassedPaths();
    if (!findProfile(explicit.name, catalog)) issues.push(explicitPathIdentityNotice(explicit.name));
    if (names.some(name=>ragaIdentityComparisonKey(name,catalog)!==ragaIdentityComparisonKey(explicit.name,catalog))) issues.push('Selected explicit profile overrides imported raga metadata; source remains unverified.');
    return clone(validateProfile(explicit));
  }
  if (nameOverride) {
    const p = findProfile(nameOverride, catalog);
    if (!p) { issues.push(`Selected raga “${nameOverride}” is not in the nominal catalog; provide explicit paths.`); return null; }
    noticeBypassedPaths();
    if (names.some(name=>ragaIdentityComparisonKey(name,catalog)!==ragaIdentityComparisonKey(p.name,catalog))) issues.push('Selected raga overrides imported metadata; compare it with your original source.');
    return clone(validateProfile(p));
  }
  if (new Set(names.map(name=>ragaIdentityComparisonKey(name,catalog))).size > 1) { issues.push('More than one raga is declared. Select the intended profile before generating exercises.'); return null; }
  let nominal = sourceProfiles[0] ?? null;
  if (!names.length && melaLabels.length) {
    if (melaProfiles.length !== melaLabels.length || new Set(melaProfiles.map(p => p.name)).size !== 1) issues.push('Melakarta metadata is invalid or conflicting.');
    else nominal = melaProfiles[0];
  }
  const { up, down } = pathDeclarations(fields);
  if (up.length || down.length) {
    if (!up.length || !down.length) { issues.push('Both ascending and descending paths are needed; none was guessed.'); return null; }
    function path(value, ascending) {
      const tokens = pathTokens(value); if (tokens.length > 256) return null;
      let normalized = tokens.map((t, i) => {
        if (t === 'S' && nominal && (i === 0 || i === tokens.length - 1)) return (ascending ? i === tokens.length - 1 : i === 0) ? "S'" : 'S';
        return t;
      }).join(' ');
      const parsed = parseNotation(normalized, nominal);
      if (!parsed.canPlay || parsed.events.some(e => e.kind !== 'pitch' || e.octave < -1 || e.octave > 1)) return null;
      return parsed.events.map(({ name, cents, octave }) => ({ name, cents, octave }));
    }
    const ups = up.map(f => path(f.value, true)), downs = down.map(f => path(f.value, false));
    if (ups.some(p => !p) || downs.some(p => !p) || new Set(ups.map(JSON.stringify)).size !== 1 || new Set(downs.map(JSON.stringify)).size !== 1) { issues.push('Declared paths are invalid or conflict; no path was silently discarded.'); return null; }
    const a = ups[0], d = downs[0];
    if (a[0].name !== 'S' || a[0].octave !== 0 || a.at(-1).name !== 'S' || a.at(-1).octave !== 1 || d[0].name !== 'S' || d[0].octave !== 1 || d.at(-1).name !== 'S' || d.at(-1).octave !== 0) { issues.push("Declare paths from S to S' and back; unknown-raga endpoint registers are not guessed."); return null; }
    const swaras = [...new Map([...a, ...d].map(({ name, cents }) => [name, { name, cents }])).values()];
    const p = { name: names[0] ?? nominal?.name ?? 'Imported declared raga', swaras, ascending: a, descending: d, minimumOctave: -1, maximumOctave: 1, provenance: 'Explicit imported paths; nominal anchors, unconfirmed source interpretation.' };
    if (!nominal) issues.push(explicitPathIdentityNotice(p.name));
    if (nominal && (JSON.stringify(a) !== JSON.stringify(nominal.ascending) || JSON.stringify(d) !== JSON.stringify(nominal.descending))) issues.push('Imported explicit paths differ from the named nominal outline; explicit paths are retained.');
    return validateProfile(p);
  }
  return nominal ? clone(validateProfile(nominal)) : null;
}
function createPhrase(title, activity, events, props = {}) {
  return { id: uuid(), title, activity, events, source: 'Unconfirmed source-entry draft; nominal pitches and provisional durations.', originalNotation: events.map(e => e.kind === 'pitch' ? label(e) : e.kind === 'hold' ? '-' : '_').join(' '), generated: false, ...props };
}
function varisai(profile, choice, settings) {
  validateGeneratedProfile(profile);
  const selected = VARISAI_CHOICES.find(c => c.id === choice);
  if (!selected) throw new Error('Choose a supported varisai.');
  const groups = [];
  for (const [index, path] of [profile.ascending, profile.descending].entries()) {
    if (choice === 'ascendingDescending') groups.push(path);
    else if (choice === 'jantai') groups.push(path.flatMap(n => [n, n]));
    else if (choice === 'sarali') {
      if (path.length === 1) groups.push(path);
      else for (let i = 0; i < path.length - 1; i++) groups.push(path.slice(i, i + 4));
    } else if (choice === 'dhattu' || choice === 'alankara') {
      const count = choice === 'dhattu' ? 3 : 4;
      if (path.length < count) throw new Error(`Both paths need at least ${count} positions.`);
      for (let i = 0; i <= path.length - count; i++) groups.push((choice === 'dhattu' ? [i, i + 2, i + 1, i + 2] : [i, i + 1, i + 2, i + 3, i + 2, i + 1, i]).map(j => path[j]));
    } else {
      const sa = profile.swaras.find(n => n.name === 'S'), pa = profile.swaras.find(n => n.name === 'P');
      if (!sa || !pa) throw new Error('This register exercise needs declared Sa and Pa; no substitute was inferred.');
      const upper = choice === 'upperRegister', ascending = index === 0, shift = upper ? 1 : -1;
      const shifted = path.map(n => ({ ...n, octave: n.octave + shift }));
      const low = upper ? sa.cents + 1200 : pa.cents - 1200, high = upper ? pa.cents + 1200 : sa.cents;
      const startName = upper === ascending ? 'S' : 'P', endName = upper === ascending ? 'P' : 'S';
      const startCents = ascending ? low : high, endCents = ascending ? high : low;
      let passage;
      for (let start = 0; start < shifted.length && !passage; start++) {
        if (shifted[start].name !== startName || position(shifted[start]) !== startCents) continue;
        for (let end = start + 1; end < shifted.length; end++) {
          if (shifted[end].name !== endName || position(shifted[end]) !== endCents) continue;
          const candidate = shifted.slice(start, end + 1);
          if (candidate.every(n => n.octave >= (profile.minimumOctave ?? -1) && n.octave <= (profile.maximumOctave ?? 1) && position(n) >= low && position(n) <= high)) { passage = candidate; break; }
        }
      }
      if (!passage) throw new Error('The declared path has no supported passage in this register.');
      groups.push(passage);
    }
  }
  const events = [], boundaryIndices = [];
  groups.forEach((group, i) => {
    events.push(...group.map(n => ({ id: uuid(), kind: 'pitch', ...n, beats: 1 })));
    if (i < groups.length - 1) { boundaryIndices.push(events.length - 1); events.at(-1).boundary = true; }
  });
  if (!events.length || events.length > 4096) throw new Error('Exercise exceeds the supported size.');
  if (settings.range && events.some(e => frequency(e, settings.tonicHz) < settings.range[0] || frequency(e, settings.tonicHz) > settings.range[1])) throw new Error('Complete exercise is outside your selected range; no notes were folded or shortened.');
  const phrase = createPhrase(`${profile.name} · ${selected.name}`, 'varisai', events, { generated: true, varisaiChoice: choice, boundaryIndices, bpm: settings.bpm, source: `App-generated ${selected.name} path exercise. ${selected.detail} Not a guru lesson transcription.` });
  const issue = generatedStudyIssue(phrase, profile);
  if (issue) throw new Error(issue);
  return phrase;
}
// Public entry: prepareLesson(source, catalog, options) or prepareLesson(source, options) (no raga catalog; declared raga profiles still resolve).
export function prepareLesson(source = {}, catalogOrOptions = [], optionsArg = undefined) {
  const optionsOnly = catalogOrOptions !== null && typeof catalogOrOptions === 'object' && !Array.isArray(catalogOrOptions);
  return prepareLessonCore(source, optionsOnly ? [] : catalogOrOptions, optionsOnly ? catalogOrOptions : (optionsArg ?? {}));
}
export function getVarisaiOptions(profile, inputSettings = {}) {
  const settings = normalizedSettings(inputSettings);
  return VARISAI_CHOICES.map(choice => {
    try { return { ...choice, available: true, phrase: varisai(profile, choice.id, settings) }; }
    catch (error) { return { ...choice, available: false, reason: error.message }; }
  });
}
function heading(text) {
  // Only separators outside descriptive parentheticals split a heading from notation.
  // A recognized same-line source is never dropped just because it uses a dash.
  let depth = 0, separator = -1, length = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '(') depth++; else if (char === ')') depth = Math.max(0, depth - 1);
    if (depth) continue;
    if (char === ':' || char === '：' || char === '—' || char === '–' || (char === '-' && /\s/.test(text[i - 1] ?? '') && /\s/.test(text[i + 1] ?? ''))) { separator = i; length = 1; break; }
  }
  const title = stripFootnoteMarkers((separator >= 0 ? text.slice(0, separator) : text).replace(/^[#\s]+|\s+$/g, ''));
  const head = title.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
  if (separator < 0 && !/^\s*#/.test(text) && !/^(?:song|notation|swaras|pallavi|anupallavi|charanam|chitta\s*swara(?:m|s)?|muktayi|ettugada|alapana(?:i)?|kalpana\s*swara(?:m|s)?|swara\s*kalpana|swarakalpana)(?:\s*\d+)?(?:\s*\([^)]*\))?$/.test(head)) return null;
  const inline = separator >= 0 ? text.slice(separator + length).trim() : null;
  if (/\?/.test(head) && /^(?:alapana(?:i)?|kalpana|swara\s*kalpana)/.test(head)) return null;
  if (/^(?:song|notation|swaras|pallavi|anupallavi|charanam|chitta\s*swara(?:m|s)?|muktayi|ettugada)(?=$|\s|\d|\()/.test(head)) return { activity: 'song', title, inline };
  if (/^alapana(?:i)?(?=$|\s|\d|\()/.test(head)) return { activity: 'alapana', title, inline };
  if (/^(?:kalpana\s*swara(?:m|s)?|swara\s*kalpana|swarakalpana)(?=$|\s|\d|\()/.test(head)) return { activity: 'kalpanaSwara', title, inline };
  return null;
}
function boundedIssues(issues) {
  const unique = [...new Set(issues)];
  if (unique.length <= 256) return unique;
  // The late warnings include source absence, exercise limits and the draft notice.
  const beginning = unique.slice(0, 239), ending = unique.slice(-16);
  return [...beginning, `${unique.length - beginning.length - ending.length} additional preparation notices are omitted from this summary. Original source is retained; complete coverage is not established.`, ...ending];
}
function prepareLessonCore({ title, sourceText = '', ragaName, profile: explicitProfile, settings: inputSettings = {}, unresolvedActivities = [], includeLegacyVarisais = true, manualLyrics = undefined, lowercaseMode = 'auto' } = {}, catalog = [], notation = {}) {
  // v34: lowercaseMode is 'auto' (default), 'display' or 'twelve'; an unknown value falls back to 'auto'. 'auto' plays lowercase letters when the profile resolves.
  const lowerMode = LOWERCASE_MODES.includes(lowercaseMode) ? lowercaseMode : 'auto';
  title = stripFootnoteMarkers(title);
  if (typeof title !== 'string' || !title.trim()) throw new Error('Enter a song title.');
  if (typeof sourceText !== 'string' || new TextEncoder().encode(sourceText).length > 2_000_000) throw new Error('Prepare up to 2 MB of extracted text at a time; original files remain retained.');
  // v36 notation: dialect, octave flow and overrides. Row bookkeeping is kept in rowBreaks (phrase -> starts a section or follows a double barline).
  const notationOptions = normalizeNotationOptions(notation), dialect = resolveDialect(stripFootnoteMarkers(sourceText), notationOptions.notationStyle);
  const notationStyle = dialect.applied, caseOctave = notationStyle === 'case-octave';
  const rowBreaks = new Map();
  let sectionIndex = 0, sectionBreakPending = false, prevEndsDouble = false, lastRowSourceKey = null;
  let sahityaUnpaired = 0;
  const settings = normalizedSettings(inputSettings), lines = alignDotLines(sourceLines(sourceText).map(stripFootnoteMarkers)).lines, issues = [], phrases = [], blocked = new Set(unresolvedActivities.filter(a => ['song', 'alapana', 'kalpanaSwara'].includes(a)));
  for (const activity of blocked) issues.push(`${activity}: imported source extraction is unresolved; no generated substitute will replace that material.`);
  const fields = lines.map(field).filter(Boolean);
  // v36: header section lines (Pallavi, Anupallavi, Charanam, Chitta Swaras) start a new section, which feeds the octave-flow section breaks.
  const headerSectionStarts = new Set(parseNotationHeader(lines.join('\n')).sections.map(section => section.startLine));
  const declaredTempos = fields.filter(f => ['bpm', 'tempo'].includes(f.key)).map(f => Number(f.value));
  const validTempos = declaredTempos.filter(n => Number.isFinite(n) && n >= 20 && n <= 400);
  if (validTempos.length === declaredTempos.length && new Set(validTempos).size === 1) {
    if (!settings.tempoOverride) settings.bpm = validTempos[0];
    else if (settings.bpm !== validTempos[0]) issues.push('Selected practice tempo overrides source tempo for listening; each source row retains its original BPM metadata.');
  }
  else if (declaredTempos.length) issues.push('Source tempos are conflicting or invalid; selected tempo retained provisionally.');
  const counts = fields.filter(f => ['tala', 'talam', 'thalam'].includes(f.key)).map(f => /^(?:rupaka[m]?|roopaka[m]?)(?:tala[m]?|6(?:counts)?)?$/.test(key(f.value)) ? 6 : ['adi', 'aditalam', 'aditala'].includes(key(f.value)) ? 8 : null);
  if (counts.length && counts.every(c => c !== null) && new Set(counts).size === 1) settings.count = counts[0];
  else if (counts.length) issues.push('Source tala is unresolved or conflicting; selected count retained.');
  const profile = resolveSourceProfile(lines, ragaName, explicitProfile, catalog, issues);
  const effectiveLower = lowerMode === 'auto' ? (profile ? 'twelve' : 'display') : lowerMode;
  if (!profile) issues.push('Raga unresolved. Explicit numbered swaras can play as nominal pitches; generic variants, varisais and missing-section studies need a resolved raga.');
  else issues.push(`${profile.name}: nominal pitch anchors and paths only; source-specific raga grammar and performance gamakas remain unconfirmed.`);
  let activity = 'song', section = title.trim(), source = 'Imported note', document = source, currentBPM = inputSettings.bpm ?? DEFAULT_SETTINGS.bpm, filenameHint = false, unclassified = false;
  const documentMetadata = new Map();
  let originalBPM = currentBPM, hasSourceHeader = false;
  let currentPhysicalSource = null, currentLogicalSource = null, currentImportedPage = null;
  // v33f: the source-role marker in force: null or 'auto' (existing heuristics), 'song' (file-level song; headings still route), 'kalpanaSwara' or 'alapana' (every row), 'varisai' (profile only, no phrases).
  let roleMode = null;
  const roleForcedActivity = () => roleMode === 'kalpanaSwara' || roleMode === 'alapana' ? roleMode : roleMode === 'song' || roleMode === 'varisai' ? 'song' : null;
  const physicalDocumentKey = () => 'Imported file ' + JSON.stringify([currentPhysicalSource, currentLogicalSource]);
  const physicalDocumentTitle = () => currentPhysicalSource + (currentLogicalSource ? ' · ' + currentLogicalSource : '');
  const physicalSourceCredit = () => currentPhysicalSource + (currentImportedPage === null ? '' : ' · page ' + currentImportedPage) + (currentLogicalSource ? ' | Source: ' + currentLogicalSource : '');
  // True when a later line in the same source block (up to the next file wrapper or source credit) is a section heading.
  const fileHasContentHeading = (start, file) => {
    for (let j = start + 1; j < lines.length; j++) {
      const text = lines[j].trim();
      // A repeated wrapper for the same physical file or document is a later page of it, not a new file: keep scanning. Any other wrapper ends the block.
      if (/^(?:imported file|source|document|file)\s*[:：]/i.test(text)) {
        const wrapped = (field(text)?.value ?? '').replace(/\s*(?:\(page\s+\d+\)|·\s*page\s+\d+)\s*$/i, '');
        if (wrapped === file) continue;
        break;
      }
      if (text && !/^imported page:/i.test(text) && heading(text)) return true;
    }
    return false;
  };
  const consumed = new Set();
  // v32c: the lyric section label in force for the following lines, and non-notation lines that may become unaligned lyric.
  let lyricLabel = null;
  const unalignedCandidates = [];
  for (let index = 0; index < lines.length; index++) {
    if (consumed.has(index)) continue;
    let line = lines[index].trim(); if (!line) continue;
    const sectionLabel = sectionLabelOf(line); if (sectionLabel) lyricLabel = sectionLabel;
    if (sectionLabel || headerSectionStarts.has(index)) { sectionIndex++; sectionBreakPending = true; }
    // Plain Notes/Markdown dividers carry no pitches; retain them in original text
    // without classifying the source activity as invalid musical notation.
    if (/^(?:-\s*){3,}$|^(?:_\s*){3,}$/.test(line)) continue;
    const roleLine = SOURCE_ROLE_MARKER_LINE.exec(line);
    if (roleLine) {
      // v33k: the engine marker (sentinel form only). 'auto' restores the heuristics; a forced role applies to the block that follows.
      const value = roleLine[1];
      if (!['auto', 'song', 'kalpana', 'alapana', 'varisai'].includes(value)) { issues.push(`${source}, line ${index + 1}: unknown source role marker; the source keeps its detected activity.`); roleMode = 'auto'; }
      else roleMode = value === 'kalpana' ? 'kalpanaSwara' : value;
      if (roleForcedActivity()) { activity = roleForcedActivity(); section = activity === 'song' ? title.trim() : activity === 'alapana' ? 'Alapana' : 'Kalpana swaram'; filenameHint = false; unclassified = false; }
      continue;
    }
    const f = field(line);
    if (f?.key === 'imported file') {
      if (!f.value) throw new Error('Imported file identity is missing; correct the extraction wrapper before preparing. Original source material is unchanged.');
      hasSourceHeader = true;
      if (f.value !== currentPhysicalSource) {
        currentPhysicalSource = f.value; currentLogicalSource = null; currentImportedPage = null;
        currentBPM = originalBPM; unclassified = false; if (!sectionLabel) lyricLabel = null;
        // Content headings in this file win over the filename; the filename is a weak fallback only when the file has none.
        const contentHeading = fileHasContentHeading(index, currentPhysicalSource);
        activity = roleForcedActivity() ?? (contentHeading ? 'song' : /alapana/i.test(currentPhysicalSource) ? 'alapana' : /kalpana/i.test(currentPhysicalSource) ? 'kalpanaSwara' : 'song');
        section = activity === 'song' ? title.trim() : activity === 'alapana' ? 'Alapana' : 'Kalpana swaram'; filenameHint = !contentHeading && activity !== 'song';
        document = physicalDocumentKey(); source = physicalSourceCredit();
      }
      // Repeated wrappers on later pages are the same physical file. Do not reset
      // its clock, section, unresolved-heading state or logical provenance credit.
      continue;
    }
    if (f?.key === 'imported page') {
      if (currentPhysicalSource === null) throw new Error('Imported page has no physical file wrapper; correct extraction metadata before preparing.');
      const page = Number(f.value);
      if (!Number.isSafeInteger(page) || page < 1) {
        currentImportedPage = null; issues.push(`${currentPhysicalSource}: imported page label is unresolved; original text is retained.`);
      } else currentImportedPage = page;
      source = physicalSourceCredit(); continue;
    }
    if (f && ['source', 'document', 'file'].includes(f.key) && currentPhysicalSource !== null) {
      if (!f.value) { issues.push(`${currentPhysicalSource}: logical source credit is blank; physical file identity and clock remain unchanged.`); continue; }
      if (currentLogicalSource !== f.value && !sectionLabel) lyricLabel = null;
      currentLogicalSource = f.value;
      document = physicalDocumentKey(); source = physicalSourceCredit();
      // Internal source/teacher credits label the original material; they cannot
      // override its physical revision namespace or silently retime/reclassify it.
      continue;
    }
    if (f && ['source', 'document', 'file'].includes(f.key) && f.value) {
      source = f.value; const nextDocument = source.replace(/\s*(?:\(page\s+\d+\)|·\s*page\s+\d+)\s*$/i, ''); hasSourceHeader = true;
      if (nextDocument !== document) {
        document = nextDocument; currentBPM = originalBPM; unclassified = false; if (!sectionLabel) lyricLabel = null;
        const contentHeading = fileHasContentHeading(index, document);
        activity = roleForcedActivity() ?? (contentHeading ? 'song' : /alapana/i.test(document) ? 'alapana' : /kalpana/i.test(document) ? 'kalpanaSwara' : 'song'); section = activity === 'song' ? title.trim() : activity === 'alapana' ? 'Alapana' : 'Kalpana swaram'; filenameHint = !contentHeading && activity !== 'song';
      }
      continue;
    }
    if (f && ['bpm', 'tempo'].includes(f.key)) { const n = Number(f.value); if (n >= 20 && n <= 400) { currentBPM = n; if (!hasSourceHeader) originalBPM = n; } else issues.push(`${source}, line ${index + 1}: unresolved source tempo.`); continue; }
    if (f && metadataKeys.has(f.key)) {
      if(['tonic','sruti'].includes(f.key))issues.push(`${source}, line ${index + 1}: source ${f.key} is retained but not applied automatically; confirm Sa in practice settings.`);
      if (['teacher', 'guru', 'bani', 'version', 'source version'].includes(f.key)) documentMetadata.set(document, [...(documentMetadata.get(document) ?? []), `${f.key}:${f.value}`]);
      continue;
    }
    const h = heading(line);
    if (h) {
      activity = h.activity; section = h.title; filenameHint = false; unclassified = false; if (!sectionLabel) lyricLabel = null;
      if (!h.inline) continue;
      line = h.inline;
      if (!looksLikeNotation(line) && !containsUnsupportedNotation(line) && !containsUnsupportedLatinSyllables(line)) {
        if(activity==='song'){issues.push(`${source}, line ${index + 1}: song heading text is retained as a title/comment, not played; following notation remains a source draft.`);continue;}
        blocked.add(activity); unclassified = true; issues.push(`${source}, line ${index + 1}: same-line section material needs classification; no source melody or generated substitute was invented.`); continue;
      }
    } else if (/^(?:alapana(?:i)?|kalpana\s*swara|swara\s*kalpana).*\?/i.test(line)) {
      activity = /^alapana/i.test(line) ? 'alapana' : 'kalpanaSwara'; blocked.add(activity); unclassified = true; issues.push(`${source}, line ${index + 1}: unresolved activity heading; no generated substitute.`); continue;
    } else if (activity==='song' && /^#\s+/.test(line) && key(title)!=='' && key(line.replace(/^#+\s*/,''))===key(title)){continue;
    } else if (line.startsWith('#') || (activity !== 'song' && /^[A-Z][A-Za-z]{2,63}\d*:?$/.test(line) && !looksLikeNotation(line) && key(line) !== key(title))) {
      unclassified = true; blocked.add(activity); issues.push(`${source}, line ${index + 1}: unknown source heading; following rows remain unclassified.`); continue;
    }
    // v33f: an explicit kalpana or alapana source keeps every row in its activity, including rows under headings inside that source; a Scale-only source creates no phrase (its declarations were read above).
    if (roleMode === 'kalpanaSwara' || roleMode === 'alapana') activity = roleMode;
    if (roleMode === 'song') { activity = 'song'; section = title.trim(); }
    // v36: song rows take explicit octave forms (dot, apostrophe, combining or precomposed marks) before classification; other activities and lyric text keep their source form.
    if (activity === 'song' && !unclassified) { const normalizedRow = normalizeOctaveMarkers(line, { underscoreMandra: caseOctave }); if (looksLikeNotation(normalizedRow)) line = normalizedRow; }
    if (roleMode === 'varisai') continue;
    if (/^[?_.\-\s]+$/.test(line) && line.includes('?')) { blocked.add(activity); issues.push(`${source}, line ${index + 1}: unresolved notation placeholder; no generated substitute.`); continue; }
    if (/^-\s+/.test(line) && looksLikeNotation(line)) issues.push(`${source}, line ${index + 1}: leading hyphen may be a Notes list marker or a source rest. It is retained as a one-beat silent gap under this import convention; review the source timing before relying on it.`);
    if (containsUnsupportedLatinSyllables(line)) { if (activity === 'song' && !unclassified && lyricLabel) unalignedCandidates.push({ index, label: lyricLabel, text: line }); blocked.add(activity); issues.push(`${source}, line ${index + 1}: Latin swara syllables need explicit numbered notation review; no variant or generated substitute was inferred.`); continue; }
    if (containsUnsupportedNotation(line)) { if (activity === 'song' && !unclassified && lyricLabel) unalignedCandidates.push({ index, label: lyricLabel, text: line }); blocked.add(activity); issues.push(`${source}, line ${index + 1}: non-Latin swaras or dotted register notation needs explicit transliteration; no register was guessed.`); continue; }
    if (!looksLikeNotation(line)) {
      // Non-notation lines are unaligned-lyric candidates for song rows only. A section label line is not lyric text.
      if (activity === 'song' && !unclassified && !sectionLabelOf(line)) unalignedCandidates.push({ index, label: lyricLabel, text: line });
      // L1: a swara row that the word-prose check rejects and that is not kept as a labelled lyric line is not played; it gets a row-level issue, not a silent drop. Generic text, no token echo.
      const keptAsLabelledLyric = activity === 'song' && !unclassified && !sectionLabelOf(line) && lyricLabel;
      if (!keptAsLabelledLyric) {
        const proseTokens = notationTokens(line);
        const swaraTokens = proseTokens.filter(t => /^(?:[SRGMPDN](?:[\d?]|['′.:]|$)|[srgmpdn][\d?'′.:])/.test(t)).length;
        if (swaraTokens >= 2 && isWordProseRow(line, proseTokens)) issues.push(`${source}, line ${index + 1}: row reads as words, not swara notation; it was not played. Review the source row.`);
      }
      continue;
    }
    // v32g: the section label stays in effect for the lines that follow its notation rows; a new label line replaces it (line 776).
    if (unclassified) { issues.push(`${source}, line ${index + 1}: notation retained under an unknown heading; not assigned.`); continue; }
    if (phrases.length >= 256) { issues.push('More than 256 source rows; remaining source retained without partial coverage.'); blocked.add(activity); continue; }
    const tokens = notationTokens(line);
    if (tokens.length > 4096) { blocked.add(activity); issues.push(`${source}, line ${index + 1}: row exceeds 4096 events.`); continue; }
    const parseText = normalizeOctaveMarkers(line, { underscoreMandra: caseOctave });
    const result = parseNotation(parseText, profile, { lowercaseMode: effectiveLower, notationStyle, caseOctave });
    assignTokenKeys(result.events, parseText, sectionIndex, index);
    // F3: a change of imported source, physical document or phrase title is a flow break too (not only a section label or a double barline).
    const rowSourceKey = [document, source, section, activity].join('\u0001');
    const sourceBoundary = rowSourceKey !== lastRowSourceKey;
    lastRowSourceKey = rowSourceKey;
    const rowBreak = sectionBreakPending || prevEndsDouble || sourceBoundary;

    sectionBreakPending = false;
    prevEndsDouble = /\|\|\s*$/.test(line);
    // v33: a display-only row (lowercase letters, no pitches) is a song row whose tiles show the letters as written; it plays silently.
    const displayOnlyRow = !result.canPlay && result.issues.length === 0 && result.events.some(e => e.displayRole === 'letter');
    if (!result.canPlay && !displayOnlyRow) { blocked.add(activity); issues.push(`${source}, line ${index + 1}: ${result.issues.slice(0, 3).join(' ') || 'No pitched notes.'}`); continue; }
    for (const notice of result.notices) issues.push(`${source}, line ${index + 1}: ${notice}`);
    if(tokens.some(t=>[',',';','-'].includes(t)))issues.push(`${source}, line ${index+1}: punctuation convention is unconfirmed. Hyphens currently play as gaps; commas and semicolons hold the previous swara; if your source lengthens the previous swara, use an explicit duration such as S:2 in the reviewed reading.`);
    if (result.events.some(e => e.expressions?.length)) issues.push(`${source}, line ${index + 1}: original expression marks retained; plain playback does not interpret them.`);
    if (filenameHint) issues.push(`${source}: activity label is provisional from the filename; check the actual heading.`);
    if (settings.range && result.events.some(e => e.kind === 'pitch' && (frequency(e, settings.tonicHz) < settings.range[0] || frequency(e, settings.tonicHz) > settings.range[1]))) issues.push(`${source}, line ${index + 1}: source register extends outside preferred range; original notes were retained.`);
    // Lyric rows (and the blank or marker lines before them) under a song swara row are consumed by that row; a lyric-like line that is not joined is counted, never attached.
    const pairParse = text => { const r = parseNotation(text, profile, { lowercaseMode: effectiveLower, notationStyle, caseOctave }); return r.issues.length ? null : r.events; };
    const { sahitya, consumed: lyricLines, unpaired } = activity === 'song' ? pairSahityaBelow(line, result.events, lines, index, { parse: pairParse }) : { sahitya: null, consumed: [], unpaired: 0 };
    sahityaUnpaired += unpaired;
    for (const c of lyricLines) consumed.add(c);
    phrases.push(createPhrase(`${section} · line ${index + 1}`, activity, result.events, { document, ...(currentPhysicalSource === null ? {} : { physicalSource: currentPhysicalSource, logicalSource: currentLogicalSource, sourcePage: currentImportedPage, documentTitle: physicalDocumentTitle() }), bpm: currentBPM, freeTime: activity === 'alapana', ...(displayOnlyRow ? { displayOnly: true } : {}), ...(sahitya ? { lyricText: sahitya.lyricText, lyricAlignment: sahitya.lyricAlignment, lyricBars: sahitya.lyricBars, lyricSourceText: sahitya.lyricInput, ...(sahitya.lyricBlock ? { lyricBlock: true } : {}), ...(sahitya.lyricTier !== undefined ? { lyricTier: sahitya.lyricTier, lyricTierScope: sahitya.lyricTierScope ?? 'line' } : {}), ...(sahitya.lyricAsWritten ? { lyricAsWritten: true } : {}) } : {}), ...(activity === 'song' ? { lyricStatus: sahitya ? 'paired' : 'none' } : {}), originalNotation: line, source: `${source} | line ${index + 1} | ${filenameHint ? 'Provisional filename classification. ' : ''}One beat per unmarked token; semicolon/comma/hyphen are source gaps. Nominal pitch draft, not performance transcription.` }));
    rowBreaks.set(phrases.at(-1), rowBreak);
  }
  // Unaligned lyric lines of this song: lines under a recognised section label, or lyric-like lines that were not paired. Never attached to events.
  // v32e: only lines under a recognised section label are surfaced. Unlabelled prose is counted internally (unlabelledLyricCount) and never returned as lyric text.
  const unalignedLyrics = [];
  let unlabelledLyricCount = 0, unalignedNotShown = 0, unpairedLyricLikeCount = 0;
  for (const candidate of unalignedCandidates) {
    if (consumed.has(candidate.index)) continue;
    const text = String(candidate.text).trim();
    if (!text || sectionLabelOf(text) || isLyricMarkerLine(text) || !/\p{L}/u.test(text)) continue;
    if (candidate.label === null) { unlabelledLyricCount++; if (isSahityaRow(text)) unpairedLyricLikeCount++; continue; }
    if (text.length > 400) { issues.push('A labelled lyric line longer than 400 characters was not kept as unaligned lyric text.'); continue; }
    if (unalignedLyrics.length >= 40) { unalignedNotShown++; continue; }
    unalignedLyrics.push({ label: candidate.label, text });
  }
  if (unalignedNotShown) issues.push(`More than 40 labelled unaligned lyric lines; ${unalignedNotShown} more not shown.`);
  // v36: octave flow runs on the rows before lyric keys and combined phrases are built, so combined phrases copy the resolved octaves.
  const octaveFlow = applyOctaveFlowToPhrases(phrases, rowBreaks, notationOptions);
  // Stable row keys for manual lyrics (a hash of document and notation row, plus occurrence). Phrase ids change on every preparation.
  const keyCounts = new Map();
  for (const phrase of phrases) {
    if (phrase.activity !== 'song' || String(phrase.originalNotation).includes('\n')) continue;
    const base = `${phrase.document}\u0001${phrase.originalNotation}`;
    const occurrence = keyCounts.get(base) ?? 0;
    keyCounts.set(base, occurrence + 1);
    phrase.lyricKey = `lyric-${shortHash(base)}-${occurrence}`;
  }
  // Saved manual lyrics replace the extracted lyric of their row before combined phrases are built from the rows.
  if (manualLyrics && typeof manualLyrics === 'object') {
    phrases.forEach((phrase, i) => {
      if (phrase.lyricKey === undefined || typeof manualLyrics[phrase.lyricKey] !== 'string') return;
      const applied = applyManualLyric(phrase, manualLyrics[phrase.lyricKey]);
      if (applied.ok) phrases[i] = applied.phrase;
      else issues.push('A saved manual lyric no longer fits its notation row; the extracted reading is shown and the saved text is kept.');
    });
  }
  const combined = [], duplicateOwners = new Map();
  for (const category of ['song', 'alapana', 'kalpanaSwara']) {
    const documents = [...new Set(phrases.filter(p => p.activity === category).map(p => p.document))];
    for (const document of documents) {
      const rows = phrases.filter(p => p.activity === category && p.document === document);
      const signature = category + JSON.stringify({ physicalSource: rows[0].physicalSource ?? null, metadata: [...new Set(documentMetadata.get(document) ?? [])].sort(), rows: rows.map(p => ({ bpm: p.bpm, events: p.events.map(({ id, ...e }) => e) })) });
      if (duplicateOwners.has(signature)) { issues.push(`${category}: equivalent prepared source documents use the first combined choice; originals and rows remain.`); continue; }
      duplicateOwners.set(signature, document);
      if (rows.length < 2) continue;
      if (new Set(rows.map(p => p.bpm)).size !== 1 || rows.reduce((n, p) => n + p.events.length, 0) > 4096) { issues.push(`${category}: rows remain separate because their clocks differ or combined size exceeds 4096.`); continue; }
      const events = [], boundaryIndices = [], lyricBars = [];
      rows.forEach((row, i) => { const offset = events.length; for (const bar of row.lyricBars ?? []) lyricBars.push({ ...bar, start: bar.start + offset, end: bar.end + offset }); events.push(...row.events.map(e => ({ ...clone(e), id: uuid() }))); if (i < rows.length - 1) { boundaryIndices.push(events.length - 1); events.at(-1).boundary = true; } });
      const documentTitle = rows[0].documentTitle ?? document;
      combined.push(createPhrase(`${category === 'kalpanaSwara' ? 'Kalpana swaram' : category === 'alapana' ? 'Alapana' : 'Song'} · ${documentTitle} · combined accepted rows`, category, events, { document, ...(rows[0].physicalSource ? { physicalSource: rows[0].physicalSource, logicalSource: rows[0].logicalSource, documentTitle } : {}), bpm: rows[0].bpm, freeTime: category === 'alapana', boundaryIndices, ...(category === 'song' ? { lyricStatus: rows.some(r => r.lyricStatus === 'paired') ? 'paired' : 'none' } : {}), ...(rows.some(r => r.lyricAsWritten) ? { lyricAsWritten: true } : {}), ...(lyricBars.length ? { lyricAlignment: new Set(lyricBars.map(b => b.alignment)).size === 1 ? lyricBars[0].alignment : 'bar', lyricBars } : {}), originalNotation: rows.map(p => p.originalNotation).join('\n'), source: `${documentTitle}: combined accepted source rows only, not proof of full coverage.${blocked.has(category) ? ' Some source rows are unresolved and omitted from this draft.' : ''}` }));
    }
  }
  phrases.unshift(...combined);
  if (!phrases.some(p => p.activity === 'song')) issues.push('No playable song notation was prepared from this reading. Your source text and original attachments remain available for reference; lyrics and audio were not converted into melody notes.');
  if (profile) {
    const choices = getVarisaiOptions(profile, settings);
    if(includeLegacyVarisais) for (const choice of choices) { if (choice.available) phrases.push(choice.phrase); else issues.push(`${choice.name}: ${choice.reason}`); }
    for (const category of ['alapana', 'kalpanaSwara']) if (!phrases.some(p => p.activity === category) && !blocked.has(category)) {
      const choice = choices.find(c => c.id === (category === 'alapana' ? 'sarali' : 'ascendingDescending') && c.available) ?? choices.find(c => c.id === 'ascendingDescending' && c.available);
      if (choice?.available) {
        const phrase = clone(choice.phrase); phrase.id = uuid(); phrase.activity = category; delete phrase.varisaiChoice;
        phrase.title = `${category === 'alapana' ? 'Alapana' : 'Kalpana swaram'} · generated path study`;
        phrase.source = 'App-generated timed path study; not guru-authored, not an authentic improvised performance, not a source transcription.';
        if (category === 'alapana') {
          const oldBoundaries = new Set(phrase.boundaryIndices), events = [], boundaryIndices = [];
          phrase.events.forEach((event, i) => { events.push(event); if (oldBoundaries.has(i)) { boundaryIndices.push(events.length - 1); events.push({ id: uuid(), kind: 'rest', beats: 0.5, explicitRest: true }); } });
          phrase.events = events; phrase.boundaryIndices = boundaryIndices;
        }
        phrases.push(phrase);
      } else issues.push(`${category}: ${choices.find(c => c.id === (category === 'alapana' ? 'sarali' : 'ascendingDescending'))?.reason ?? 'selected range does not support a complete generated study.'}`);
    }
  }
  issues.push('Prepared music is an editable draft. Confirm source register, timing and expression before relying on it.');
  return { profile, phrases, issues: boundedIssues(issues), settings, sourceText, sahityaUnpaired, unalignedLyrics, unalignedNotShown, unlabelledLyricCount, unpairedLyricLikeCount, lowercaseMode: lowerMode, dialect: { detected: dialect.detected, applied: dialect.applied, confidence: dialect.confidence, reasons: dialect.reasons }, octaveFlow: { applied: octaveFlow.applied, inferredCount: octaveFlow.inferredCount, explicitCount: octaveFlow.explicitCount } };
}
// A stored rest can be bridged by movement proposals unless it is marked explicitRest (real rests _ ; , written by parseNotation or
// the native mapping). Sustain dashes carry sustain:true; legacy saved rests carry no flag and are bridged too. The rule reads only the
// stored events: no re-parse of originalNotation, so saved and combined-source phrases behave the same. Playback is unchanged: rests stay silent.
const isBridgeableRest = event => event?.kind === 'rest' && event.explicitRest !== true;
// Index of the nearest event before `index` that is not a bridgeable rest; -1 when none.
function soundedPredecessorIndex(events, index) {
  let j = index - 1;
  while (j >= 0 && isBridgeableRest(events[j])) j--;
  return j;
}
// True when any boundary index lies in [from, to] (inclusive).
function boundaryWithin(boundaries, from, to) {
  for (let k = from; k <= to; k++) if (boundaries.has(k)) return true;
  return false;
}
// Indices of `length` consecutive sounded events starting at `start`, skipping sustain runs; null when a boundary or the end of the phrase intervenes.
function soundedChainIndices(events, boundaries, start, length) {
  const chain = [start];
  for (let n = 1; n < length; n++) {
    const from = chain.at(-1);
    let next = from + 1;
    while (next < events.length && isBridgeableRest(events[next])) next++;
    if (next >= events.length || boundaryWithin(boundaries, from, next - 1)) return null;
    chain.push(next);
  }
  return chain;
}
function contextualRulesFor(profile) {
  const name = key(profile.name);
  if (['dheerasankarabharanam', 'shankarabharanam', 'sankarabharanam', 'sankarabharana'].includes(name)) return [{ id: 's-r-g-m-nokku-proposal', context: ['S', 'R2', 'G3', 'M1'], cents: [0, 200, 400, 500], target: 1, min: 0.12, points: [[0, 0], [0.25, 70], [0.6, 0], [1, 0]] }];
  if (['hanumatodi', 'todi', 'thodi'].includes(name)) return [{ id: 'g-m-d-upper-anchor-example', context: ['G2', 'M1', 'D1'], cents: [300, 500, 800], target: 0, min: 0.25, forbidden: ['R1', 'R2'], points: [[0, 200], [0.25, 0], [0.55, 200], [0.8, 0], [1, 0]] }];
  if (name === 'bhairavi') return [{ id: 'g-g-r-s-odukkal-proposal', context: ['G2', 'G2', 'R2', 'S'], cents: [300, 300, 200, 0], target: 2, min: 0.12, points: [[0, 0], [0.3, 60], [0.65, 0], [1, 0]] }];
  return [];
}
/**
 * Pitch movement availability for one phrase (pure: same inputs give the same output; inputs are not mutated; no UI, toast or storage).
 * Contract: describeMovementAvailability(phrase, profile, mode = 'connectedPath', inputSettings = {}) -> { available: boolean, reason: string }.
 * It runs proposeContours on the same inputs, so availability cannot drift from the applied draft; invalid mode, tempo or profile throw as proposeContours does.
 * 'plain' is always available (no movement) with reason ''. Unavailable reasons: no profile, free-time alapana, 'connectedPath' with no eligible
 * consecutive-swara transition, 'contextual' with no app-designed study for the raga, or a study with no matching phrase context.
 */
export function describeMovementAvailability(phrase, profile, mode = 'connectedPath', inputSettings = {}) {
  const outcome = proposeContours(phrase, profile, mode, inputSettings);
  if (outcome.appliedRuleIDs.length || !mode || mode === 'plain') return { available: true, reason: '' };
  if (!profile) return { available: false, reason: 'Resolve the raga paths before proposing movement.' };
  if (phrase.freeTime) return { available: false, reason: 'Source alapana is free-time: exact contour timing needs a separate explicit timing draft.' };
  if (mode === 'connectedPath') return { available: false, reason: 'No eligible consecutive-swara transitions in this phrase.' };
  if (contextualRulesFor(profile).length) return { available: false, reason: 'No eligible contextual phrase match in this phrase; notes remain plain.' };
  return { available: false, reason: 'No app-designed contextual study for this raga; no universal oscillation is invented.' };
}
export function proposeContours(phrase, profile, mode = 'connectedPath', inputSettings = {}) {
  const result = clone(phrase), appliedRuleIDs = [], issues = [], settings = normalizedSettings(inputSettings);
  const playbackBPM = inputSettings.bpm ?? phrase.bpm ?? settings.bpm;
  if (!Number.isFinite(playbackBPM) || playbackBPM < 20 || playbackBPM > 400) throw new Error('Choose a finite supported playback tempo.');
  result.id = uuid(); result.title = phrase.title + ' · movement study';
  if (!profile) return { phrase: result, appliedRuleIDs, issues: ['Resolve the raga paths before proposing movement.'] };
  validateProfile(profile);
  if (phrase.freeTime) return { phrase: result, appliedRuleIDs, issues: ['Source alapana is free-time: exact contour timing needs a separate explicit timing draft.'] };
  if (mode === 'plain' || !mode) return { phrase: result, appliedRuleIDs, issues };
  const boundaries = new Set([...(phrase.boundaryIndices ?? []), ...phrase.events.flatMap((e, i) => e.boundary ? [i] : [])]);
  // Scan the stored events directly (see isBridgeableRest). Destinations are still written to result.events.
  const scan = phrase.events;
  if (mode === 'connectedPath') {
    const pairs = new Set([profile.ascending, profile.descending].flatMap(path => path.slice(1).map((n, i) => `${path[i].name}:${n.name}:${path[i].octave - n.octave}`)));
    for (let i = 1; i < result.events.length; i++) {
      const b = scan[i], destination = result.events[i];
      if (b.kind !== 'pitch') continue;
      // The sounded predecessor is the nearest event before b that is not a sustain run; a real rest, hold or boundary in between still blocks.
      const j = soundedPredecessorIndex(scan, i), a = scan[j];
      if (j < 0 || a.kind !== 'pitch' || a.expressions?.length || b.expressions?.length || a.nativeExpressions?.length || b.nativeExpressions?.length || b.contour?.length || a.contour?.length || boundaryWithin(boundaries, j, i - 1)) continue;
      const delta = position(a) - position(b);
      if (!delta || Math.abs(delta) > 1200 || !pairs.has(`${a.name}:${b.name}:${a.octave - b.octave}`)) continue;
      destination.contour = [{ position: 0, cents: delta }, { position: 0.35, cents: 0 }, { position: 1, cents: 0 }];
      destination.contourSource = `App-designed connected-path contour: the 35%-duration glide is a prototype choice, not a source/guru transcription or raga prescription.`;
      appliedRuleIDs.push(`connected-path-${a.name}-${b.name}`);
    }
  } else if (mode === 'contextual') {
    const rules = contextualRulesFor(profile);
    for (const rule of rules) for (let start = 0; start < scan.length; start++) {
      // Context notes are consecutive sounded swaras; sustain runs may sit between them, and the forbidden predecessor is the nearest sounded note before start.
      const chain = soundedChainIndices(scan, boundaries, start, rule.context.length);
      if (!chain) continue;
      const target = result.events[chain[rule.target]], predecessor = soundedPredecessorIndex(scan, start), previous = result.events[predecessor];
      if (rule.forbidden?.includes(previous?.name) && !boundaryWithin(boundaries, predecessor, start - 1)) continue;
      const segment = chain.map(index => result.events[index]);
      if (segment.some((e, j) => e.kind !== 'pitch' || e.name !== rule.context[j] || e.cents !== rule.cents[j] || e.octave !== target.octave || e.expressions?.length || e.nativeExpressions?.length || e.contour?.length)) continue;
      if (target.beats * 60 / playbackBPM / settings.speed < rule.min) continue;
      target.contour = rule.points.map(([position, cents]) => ({ position, cents }));
      target.contourSource = `App-designed contextual study ${rule.id}: this selected pattern, cents and timing are prototype choices, not verified source/guru transcription.`;
      appliedRuleIDs.push(rule.id);
    }
    if (!rules.length) issues.push('No app-designed contextual study is available for this raga; no universal oscillation was invented.');
  } else throw new Error('Choose plain, connectedPath or contextual movement.');
  if (appliedRuleIDs.length) issues.push('Movement is an experimental listening draft; compare with the original performance.');
  else if (!issues.length) issues.push('No eligible phrase context matched; notes remain plain.');
  return { phrase: result, appliedRuleIDs, issues };
}

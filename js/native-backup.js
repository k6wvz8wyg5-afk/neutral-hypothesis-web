/* Read-only migration of checksummed native NHBACKUP3/4 archives.
 * Nothing is committed until every archive byte and reference is checked.
 * Raw native metadata is retained: projection is not full native-feature parity.
 */
import { STORAGE_LIMITS, canonicalJSON, validateImportPlanShape } from './storage.js';
import { convertLPCMCAF, CAFConversionError } from './caf.js';
import { stripFootnoteMarkers, removeSourceRoleSentinels } from './music.js';
import { prepareLesson } from './music.js';

const MAX_ARCHIVE = Math.min(64 * 1024 * 1024, STORAGE_LIMITS.backupBytes);
const MAX_HEADER = 32 * 1024 * 1024;
const MAX_METADATA = 8 * 1024 * 1024;
const MAX_FILES = 2000;
const MAX_LESSONS = 500;
export const NATIVE_MIGRATION_LIMITS = Object.freeze({archiveBytes: MAX_ARCHIVE, headerBytes: MAX_HEADER, nativeMetadataBytes: MAX_METADATA, fileBytes: STORAGE_LIMITS.fileBytes, projectedMediaBytes: STORAGE_LIMITS.batchBytes, projectedMetadataBytes: STORAGE_LIMITS.metadataBytes, projectedLessonBytes: STORAGE_LIMITS.lessonBytes, mediaEntries: MAX_FILES, nativeLessons: MAX_LESSONS});
const UTF8 = new TextEncoder();
const TEXT = new TextDecoder('utf-8', { fatal: true });
const DIGEST = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PITCH_NAME = /^[^\s.'′:\-_~?\[\]]{1,64}$/u;
const ACTIVITIES = new Set(['varisai', 'song', 'alapana', 'kalpanaSwara']);
const ownObject = value => value && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const copy = value => JSON.parse(JSON.stringify(value));
function validateJSON(value, depth = 0, budget = {remaining: 1000000}) {
  requireThat(depth <= 128 && --budget.remaining >= 0, 'metadata nesting/size exceeds web limits.');
  if (typeof value === 'number') requireThat(Number.isFinite(value), 'metadata contains nonfinite numbers.');
  if (value && typeof value === 'object') for (const child of Object.values(value)) validateJSON(child, depth + 1, budget);
}
function requireThat(ok, message) { if (!ok) throw new Error(`Native backup: ${message}`); }
function boundedText(value, maximum, label, optional = false) {
  requireThat((optional && value === undefined) || (typeof value === 'string' && UTF8.encode(value).length <= maximum), `invalid ${label}.`);
}
function safeName(name) {
  requireThat(typeof name === 'string' && name && name !== '.' && name !== '..' && UTF8.encode(name).length <= 255 && !/[\\/:\x00-\x1f\x7f-\x9f]/u.test(name), 'unsafe or oversized media filename.');
  return name.normalize('NFC').toLowerCase();
}
async function hash(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('');
}
function json(bytes, label) {
  try { return JSON.parse(TEXT.decode(bytes)); }
  catch { throw new Error(`Native backup: invalid UTF-8/JSON in ${label}.`); }
}
function strictBase64(value) {
  requireThat(typeof value === 'string' && value.length <= Math.ceil(MAX_METADATA / 3) * 4 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value), 'invalid legacy metadata encoding.');
  let binary;
  try { binary = atob(value); } catch { throw new Error('Native backup: invalid legacy metadata encoding.'); }
  requireThat(binary.length <= MAX_METADATA && btoa(binary) === value, 'noncanonical or oversized legacy metadata.');
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
function rational(value, label, allowNegative = false) {
  requireThat(ownObject(value) && Number.isSafeInteger(value.numerator) && Number.isSafeInteger(value.denominator) && value.denominator > 0 && value.denominator <= 1000000, `invalid ${label} rational.`);
  const result = value.numerator / value.denominator;
  requireThat(finite(result) && (allowNegative || result > 0) && Math.abs(result) <= 128, `unsupported ${label} rational.`);
  return result;
}
function pitch(value, label) {
  requireThat(ownObject(value) && typeof value.name === 'string' && PITCH_NAME.test(value.name) && finite(value.cents) && Math.abs(value.cents) <= 24000 && Number.isInteger(value.octave) && value.octave >= -8 && value.octave <= 8, `invalid ${label} pitch.`);
  return {name: value.name, cents: value.cents, octave: value.octave};
}
function sourceDescription(source) {
  if (!ownObject(source)) return 'Imported native backup; original interpretation retained.';
  return [source.source, source.teacher, source.version].filter(v => typeof v === 'string').join(' · ');
}
function mapProfile(profile, issues, location) {
  if (profile === undefined || profile === null) return null;
  requireThat(ownObject(profile) && typeof profile.id === 'string' && UUID.test(profile.id), `invalid ${location} profile identity.`);
  boundedText(profile.name, 512, 'raga name');
  requireThat(Array.isArray(profile.swaras) && profile.swaras.length > 0 && profile.swaras.length <= 64, 'unsupported profile note count.');
  const notes = profile.swaras.map(n => pitch(n, 'profile'));
  requireThat(notes.every(n => n.octave === 0) && new Set(notes.map(n => n.name)).size === notes.length, 'duplicate or shifted base swaras.');
  const byName = new Map(notes.map(n => [n.name, n]));
  requireThat(Number.isInteger(profile.minimumOctave) && Number.isInteger(profile.maximumOctave) && profile.minimumOctave >= -8 && profile.maximumOctave <= 8 && profile.minimumOctave <= profile.maximumOctave, 'invalid profile register.');
  const path = (names, octaves, direction) => {
    requireThat(Array.isArray(names) && names.length > 0 && names.length <= 256 && names.every(n => byName.has(n)), `invalid ${direction} raga path.`);
    if (octaves === undefined || octaves === null) {
      issues.push(`${location}: ${direction} path octaves were not saved. Original profile retained; varisais from this path need register review.`);
      return [];
    }
    requireThat(Array.isArray(octaves) && octaves.length === names.length && octaves.every(o => Number.isInteger(o) && o >= profile.minimumOctave && o <= profile.maximumOctave), `invalid ${direction} path octaves.`);
    return names.map((name, index) => ({...byName.get(name), octave: octaves[index]}));
  };
  if ((profile.contextRules ?? []).length) issues.push(`${location}: native context rules are preserved, but web enforcement must be checked before generating new exercises.`);
  return {id: profile.id, name: profile.name, swaras: notes, ascending: path(profile.ascending, profile.ascendingOctaves, 'ascending'), descending: path(profile.descending, profile.descendingOctaves, 'descending'), minimumOctave: profile.minimumOctave, maximumOctave: profile.maximumOctave, aliases: [], provenance: sourceDescription(profile.provenance), contextRules: copy(profile.contextRules ?? [])};
}
function mapSettings(settings, issues, location) {
  requireThat(ownObject(settings), `missing ${location} settings.`);
  requireThat(finite(settings.tonicHz) && settings.tonicHz >= 40 && settings.tonicHz <= 1000 && finite(settings.bpm) && settings.bpm >= 20 && settings.bpm <= 300 && finite(settings.speed) && settings.speed > 0 && settings.speed <= 16, `invalid ${location} tonic/tempo/speed.`);
  requireThat(ownObject(settings.tala) && Array.isArray(settings.tala.groups) && settings.tala.groups.length > 0 && settings.tala.groups.length <= 32 && settings.tala.groups.every(g => Number.isInteger(g) && g > 0 && g <= 128), 'invalid tala groups.');
  requireThat(Number.isInteger(settings.countInBeats ?? 0) && (settings.countInBeats ?? 0) >= 0 && (settings.countInBeats ?? 0) <= 128 && Number.isInteger(settings.repetitions ?? 1) && (settings.repetitions ?? 1) >= 1 && (settings.repetitions ?? 1) <= 1000 && finite(settings.pauseBeats ?? 0) && (settings.pauseBeats ?? 0) >= 0 && (settings.pauseBeats ?? 0) <= 128 && Number.isInteger(settings.guideOctaveShift ?? 0) && Math.abs(settings.guideOctaveShift ?? 0) <= 8, 'invalid saved count-in/repeats/pause/register.');
  const count = settings.tala.groups.reduce((n, g) => n + g, 0);
  requireThat(count > 0 && count <= 128, 'invalid tala cycle count.');
  let range = [277.18 * 2 ** (-5 / 12), 277.18 * 2 ** (19 / 12)];
  if(!settings.singingRange)issues.push(`${location}: no native singing range was saved; the app's G♯3–G♯5 default is used for generated exercises, not presented as a source range.`);
  if (settings.singingRange) {
    const {lowHz, highHz} = settings.singingRange;
    requireThat(finite(lowHz) && finite(highHz) && lowHz > 0 && highHz >= lowHz, 'invalid preferred singing range.');
    range = [lowHz, highHz];
  }
  if (settings.sessionTemplate || settings.speedLadder || settings.vowelOrder || settings.savedRhythmPresets) issues.push(`${location}: saved queues/templates/rhythm choices are retained in native metadata; the web practice controls do not reproduce every native queue.`);
  const speed=settings.speed>=0.25&&settings.speed<=4?settings.speed:1;
  if(speed!==settings.speed)issues.push(`${location}: native speed ${settings.speed}× is retained in original metadata; web playback uses 1× because this trial supports 0.25×–4×.`);
  if(range && (range[0]<1||range[1]>8000||range[0]>=range[1])){issues.push(`${location}: native singing range is retained in original metadata; web range checks are disabled for unsupported bounds.`);range=null;}
  return {tonicHz: settings.tonicHz, bpm: settings.bpm, speed, count, countInBeats: settings.countInBeats ?? 0, repetitions: settings.repetitions ?? 1, pauseBeats: settings.pauseBeats ?? 0, guideOctaveShift: settings.guideOctaveShift ?? 0, range, gamakaMode: settings.gamakaExperiment ?? 'plain', timingConfirmed: false};
}
// v31 lyric (sahitya) fields. Backups from builds before v31 carry none, so every field is optional. A present field is kept only when it
// matches the same limits storage enforces; an invalid field is dropped and reported, never copied.
const LYRIC_ALIGNMENT_VALUES = ['note', 'bar', 'phrase'];
function lyricEventFields(event, location, issues) {
  const out = {};
  if (event.lyric !== undefined) { if (typeof event.lyric === 'string' && event.lyric.length <= 500) out.lyric = event.lyric; else issues.push(`${location}: invalid event lyric dropped.`); }
  if (event.lyricSustain !== undefined) { if (typeof event.lyricSustain === 'boolean') out.lyricSustain = event.lyricSustain; else issues.push(`${location}: invalid event lyric sustain dropped.`); }
  if (event.lyricAlignment !== undefined) { if (LYRIC_ALIGNMENT_VALUES.includes(event.lyricAlignment)) out.lyricAlignment = event.lyricAlignment; else issues.push(`${location}: invalid event lyric alignment dropped.`); }
  if (event.lyricMode !== undefined) { if (['total', 'sounded', 'column'].includes(event.lyricMode)) out.lyricMode = event.lyricMode; else issues.push(`${location}: invalid event lyric mode dropped.`); }
  // v33 display tiles are copied with the same limits storage enforces.
  if (event.displayLetter !== undefined) { if (typeof event.displayLetter === 'string' && event.displayLetter.length >= 1 && event.displayLetter.length <= 8) out.displayLetter = event.displayLetter; else issues.push(`${location}: invalid display letter dropped.`); }
  if (event.displayRole !== undefined) { if (['letter', 'sustain'].includes(event.displayRole)) out.displayRole = event.displayRole; else issues.push(`${location}: invalid display role dropped.`); }
  if (event.displayOnly !== undefined) { if (typeof event.displayOnly === 'boolean') out.displayOnly = event.displayOnly; else issues.push(`${location}: invalid display tile flag dropped.`); }
  return out;
}
function lyricPhraseFields(phrase, eventCount, location, issues) {
  const out = {};
  if (phrase.lyricBlock !== undefined) { if (typeof phrase.lyricBlock === 'boolean') out.lyricBlock = phrase.lyricBlock; else issues.push(`${location}: invalid lyric block flag dropped.`); }
  if (phrase.lyricAsWritten !== undefined) { if (typeof phrase.lyricAsWritten === 'boolean') out.lyricAsWritten = phrase.lyricAsWritten; else issues.push(`${location}: invalid lyric as-written flag dropped.`); }
  if (phrase.displayOnly !== undefined) { if (typeof phrase.displayOnly === 'boolean') out.displayOnly = phrase.displayOnly; else issues.push(`${location}: invalid display-only flag dropped.`); }
  if (phrase.lyricAlignment !== undefined) { if (LYRIC_ALIGNMENT_VALUES.includes(phrase.lyricAlignment)) out.lyricAlignment = phrase.lyricAlignment; else issues.push(`${location}: invalid lyric alignment dropped.`); }
  if (phrase.lyricText !== undefined) { if (typeof phrase.lyricText === 'string' && phrase.lyricText.length <= 20000) out.lyricText = phrase.lyricText; else issues.push(`${location}: invalid lyric text dropped.`); }
  if (phrase.lyricBars !== undefined) {
    const bars = phrase.lyricBars;
    const valid = Array.isArray(bars) && bars.length <= 4096 && bars.every(bar => ownObject(bar) && Number.isSafeInteger(bar.start) && Number.isSafeInteger(bar.end) && bar.start >= 0 && bar.end > bar.start && bar.end <= eventCount && typeof bar.text === 'string' && bar.text.length <= 20000 && LYRIC_ALIGNMENT_VALUES.includes(bar.alignment));
    if (valid) out.lyricBars = bars.map(bar => ({start: bar.start, end: bar.end, text: bar.text, alignment: bar.alignment}));
    else issues.push(`${location}: invalid lyric bars dropped.`);
  }
  if (phrase.lyricStatus !== undefined) { if (phrase.lyricStatus === 'paired' || phrase.lyricStatus === 'none') out.lyricStatus = phrase.lyricStatus; else issues.push(`${location}: invalid lyric status dropped.`); }
  if (phrase.lyricSourceText !== undefined) { if (typeof phrase.lyricSourceText === 'string' && phrase.lyricSourceText.length <= 20000) out.lyricSourceText = phrase.lyricSourceText; else issues.push(`${location}: invalid lyric source text dropped.`); }
  if (phrase.extractedLyricSourceText !== undefined) { if (typeof phrase.extractedLyricSourceText === 'string' && phrase.extractedLyricSourceText.length <= 20000) out.extractedLyricSourceText = phrase.extractedLyricSourceText; else issues.push(`${location}: invalid extracted lyric source text dropped.`); }
  if (phrase.lyricKey !== undefined) { if (typeof phrase.lyricKey === 'string' && /^lyric-[0-9a-f]{8}-\d+$/.test(phrase.lyricKey)) out.lyricKey = phrase.lyricKey; else issues.push(`${location}: invalid lyric row key dropped.`); }
  if (phrase.manualLyric !== undefined) { if (typeof phrase.manualLyric === 'string' && phrase.manualLyric.length <= 2000) out.manualLyric = phrase.manualLyric; else issues.push(`${location}: invalid manual lyric dropped.`); }
  if (phrase.lyricSource !== undefined) { if (phrase.lyricSource === 'manual' && typeof phrase.manualLyric === 'string') out.lyricSource = phrase.lyricSource; else issues.push(`${location}: invalid lyric source dropped.`); }
  return out;
}
// v32f: unaligned song lyric lines and their overflow count for a migrated lesson, derived from its original note text.
// Lines the lesson validator would reject are dropped and reported, never copied; a derivation failure is reported and leaves both fields absent.
export function unalignedFromOriginalText(title, originalText, issues, location) {
  let result;
  try { result = prepareLesson({ title: String(title ?? ''), sourceText: removeSourceRoleSentinels(String(originalText ?? '')) }); }
  catch (error) { issues.push(`${location}: song lyric lines could not be derived from the original note (${String(error?.message ?? error).slice(0, 200)}). Re-prepare the lesson to restore the Song lyrics panel.`); return {}; }
  const lines = Array.isArray(result.unalignedLyrics) ? result.unalignedLyrics : [];
  const kept = lines.filter(l => typeof l?.label === 'string' && l.label.length > 0 && l.label.length <= 80 && typeof l.text === 'string' && l.text.length > 0 && l.text.length <= 400).map(l => ({label: l.label, text: l.text}));
  if (kept.length < lines.length) issues.push(`${location}: ${lines.length - kept.length} song lyric line(s) exceed the lyric-line limits and were not kept.`);
  const out = {};
  if (kept.length) out.unalignedLyrics = kept;
  if (Number.isInteger(result.unalignedNotShown) && result.unalignedNotShown > 0) out.unalignedLyricsNotShown = result.unalignedNotShown;
  if (Number.isInteger(result.unpairedLyricLikeCount) && result.unpairedLyricLikeCount > 0) out.unpairedLyricLikeCount = result.unpairedLyricLikeCount;
  return out;
}
export function mapPhrase(phrase, variantID, issues, location) {
  requireThat(ownObject(phrase) && typeof phrase.id === 'string' && UUID.test(phrase.id) && Array.isArray(phrase.events) && phrase.events.length <= 4096, 'invalid native phrase.');
  boundedText(phrase.title, 1024, 'phrase title');
  boundedText(phrase.originalNotation, 2000000, 'phrase original notation');
  requireThat(Array.isArray(phrase.phraseBoundaryEventIDs ?? []) && (phrase.phraseBoundaryEventIDs ?? []).length <= 4096 && (phrase.phraseBoundaryEventIDs ?? []).every(id => typeof id === 'string' && UUID.test(id)), 'invalid phrase boundaries.');
  const boundaries = new Set((phrase.phraseBoundaryEventIDs ?? []).map(id => id.toLowerCase()));
  const boundaryIndices = [];
  let hasPitch = false;
  const eventIDs = new Set();
  const events = phrase.events.map((e, index) => {
    requireThat(ownObject(e) && typeof e.id === 'string' && UUID.test(e.id) && !eventIDs.has(e.id.toLowerCase()) && ['pitch', 'hold', 'rest'].includes(e.kind), 'invalid or duplicate event.');
    eventIDs.add(e.id.toLowerCase());
    requireThat(['draft', 'confirmed', 'needsReview'].includes(e.confirmation), 'invalid native event confirmation.');
    const mapped = {id: e.id.toLowerCase(), kind: e.kind, beats: rational(e.duration, 'event duration'), nativeConfirmation: e.confirmation};
    // A native rest is an explicit silence (not a sustain dash), so movement proposals must not bridge it.
    if (e.kind === 'rest') mapped.explicitRest = true;
    Object.assign(mapped, lyricEventFields(e, location, issues));
    if (e.kind === 'pitch') { Object.assign(mapped, pitch(e.swara, 'event')); hasPitch = true; }
    else { requireThat(e.swara === undefined || e.swara === null, 'nonpitch event contains a swara.'); if (e.kind === 'hold') requireThat(hasPitch, 'hold follows no active pitch.'); else hasPitch = false; }
    requireThat(Array.isArray(e.expressions ?? []) && (e.expressions ?? []).length <= 256, 'invalid expression array.');
    const expressions = e.expressions ?? [];
    const contours = expressions.filter(x => ownObject(x) && x.pitchContour);
    mapped.nativeExpressions = copy(expressions);
    for (const expression of contours) {
      const c = expression.pitchContour;
      requireThat(ownObject(c) && Array.isArray(c.points) && c.points.length >= 2 && c.points.length <= 256 && ownObject(c.points[0]) && ownObject(c.points.at(-1)) && c.points[0].position === 0 && c.points.at(-1).position === 1 && c.points.every((p, i, all) => ownObject(p) && finite(p.position) && p.position >= 0 && p.position <= 1 && finite(p.cents) && Math.abs(p.cents) <= 1200 && (!i || p.position > all[i - 1].position)), 'invalid saved pitch contour.');
      boundedText(c.teacher, 8192, 'contour teacher'); boundedText(c.sourceAnchor, 8192, 'contour source');
    }
    if (contours.length === 1 && e.kind === 'pitch') mapped.contour = copy(contours[0].pitchContour.points);
    else if (contours.length) issues.push(`${location}: multiple/nonpitch contours are preserved as native expression data; no combined curve was invented.`);
    if (expressions.length && contours.length === 0) issues.push(`${location}: a saved expression mark has no playable contour. The mark is retained, but the web guide cannot infer its gamaka.`);
    if (boundaries.has(e.id.toLowerCase())) boundaryIndices.push(index);
    return mapped;
  });
  requireThat([...boundaries].every(id => typeof id === 'string' && eventIDs.has(id.toLowerCase())), 'phrase boundary references missing event.');
  if ((phrase.unplacedExpressions ?? []).length || (phrase.unplacedPhraseBoundaryEventIDs ?? []).length) issues.push(`${location}: unplaced native expressions/boundaries remain unresolved and preserved.`);
  let activity = phrase.practiceActivity;
  if (!ACTIVITIES.has(activity)) {
    const workspace = phrase.manodharmaWorkspace;
    activity = workspace === 'Alapana' ? 'alapana' : workspace === 'Kalpana swara' ? 'kalpanaSwara' : 'song';
    issues.push(`${location}: no saved four-activity label; mapped provisionally to ${activity}.`);
  }
  const profile = mapProfile(phrase.practiceProfile, issues, location);
  const mapped = {id: phrase.id.toLowerCase(), nativeVariantID: variantID.toLowerCase(), title: stripFootnoteMarkers(phrase.title), activity, nativeWorkspace: phrase.manodharmaWorkspace ?? null, events, source: sourceDescription(phrase.practiceSource ?? phrase.foundationSource), originalNotation: phrase.originalNotation, generated: Boolean(phrase.varisaiChoice || phrase.practiceSource?.teacher === 'App-generated exercise; not guru-authored' || (phrase.foundationSource?.source ?? '').startsWith('App-generated ')), varisaiChoice: phrase.varisaiChoice ?? null, freeTime: phrase.freeTime === true, boundaryIndices, profile};
  Object.assign(mapped, lyricPhraseFields(phrase, events.length, location, issues));
  if (phrase.practiceBPM !== undefined) { requireThat(finite(phrase.practiceBPM) && phrase.practiceBPM >= 20 && phrase.practiceBPM <= 400, 'invalid source phrase tempo.'); mapped.bpm = phrase.practiceBPM; }
  if (phrase.eduppu) { mapped.eduppu = rational(phrase.eduppu, 'eduppu', true); if (mapped.eduppu !== 0) issues.push(`${location}: native eduppu is retained; check pickup/count-in before using the web guide.`); }
  if(phrase.practiceTala)issues.push(`${location}: native phrase-specific tala is retained in original metadata; web cycle display uses the lesson setting. Confirm pulses before listening.`);
  if (phrase.freeTime) issues.push(`${location}: native free-time source is preserved; saved unit durations are only a reference, not a metered alapana performance.`);
  if ((phrase.alignments ?? []).length || (phrase.syllables ?? []).length) issues.push(`${location}: lyric alignment is retained in native metadata; web highlighting is event-based, not a restored lyric alignment.`);
  return mapped;
}
function mediaType(name) {
  const ext = name.split('.').at(-1).toLowerCase();
  return {pdf: 'application/pdf',txt: 'text/plain',json: 'application/json',png: 'image/png',jpg: 'image/jpeg',jpeg: 'image/jpeg',heic: 'image/heic',wav: 'audio/wav',m4a: 'audio/mp4',mp3: 'audio/mpeg',aac: 'audio/aac',caf: 'audio/x-caf',sf2: 'application/octet-stream'}[ext] ?? 'application/octet-stream';
}
function nativeDate(value) {
  if (finite(value)) return new Date((value + 978307200) * 1000).toISOString();
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  return null;
}

export async function previewNativeBackup(input) {
  let bytes;
  if (input instanceof Blob) { requireThat(input.size <= MAX_ARCHIVE, `archive is ${input.size} bytes; the web migration limit is ${MAX_ARCHIVE} bytes. Native data was not changed; retain this backup and import smaller original files separately.`); bytes = new Uint8Array(await input.arrayBuffer()); }
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  else throw new Error('Native backup: choose an NHBACKUP3/4 file. Legacy JSON archives require a native re-export.');
  requireThat(bytes.byteLength >= 50, 'empty or truncated archive.');
  requireThat(bytes.byteLength <= MAX_ARCHIVE, `archive is ${bytes.byteLength} bytes; the web migration limit is ${MAX_ARCHIVE} bytes. Native data was not changed.`);
  const magic = TEXT.decode(bytes.subarray(0, 10));
  requireThat(magic === 'NHBACKUP3\n' || magic === 'NHBACKUP4\n', 'unsupported archive. Choose a current native .nhbackup export, not a web JSON backup.');
  const headerSizeBig = new DataView(bytes.buffer, bytes.byteOffset + 10, 8).getBigUint64(0, true);
  requireThat(headerSizeBig > 0n && headerSizeBig <= BigInt(MAX_HEADER), 'invalid or oversized archive header.');
  const headerSize = Number(headerSizeBig), headerEnd = 18 + headerSize;
  requireThat(headerEnd + 32 <= bytes.length, 'truncated header.');
  const headerBytes = bytes.subarray(18, headerEnd);
  const actualHeaderHash = await hash(headerBytes);
  const storedHeaderHash = Array.from(bytes.subarray(headerEnd, headerEnd + 32), n => n.toString(16).padStart(2, '0')).join('');
  requireThat(actualHeaderHash === storedHeaderHash, 'header checksum mismatch.');
  const header = json(headerBytes, 'header');
  requireThat(ownObject(header) && Array.isArray(header.files) && header.files.length <= MAX_FILES, 'invalid header or more than 2,000 media entries.');
  let offset = headerEnd + 32, metadataBytes;
  if (magic === 'NHBACKUP3\n') { requireThat(header.version === 3, 'header version mismatch.'); metadataBytes = strictBase64(header.metadata); }
  else {
    requireThat(header.version === 4 && integer(header.metadataLength) && DIGEST.test(header.metadataSHA256), 'invalid metadata declaration.');
    requireThat(header.metadataLength <= MAX_METADATA, `native metadata is ${header.metadataLength} bytes; the migration limit is ${MAX_METADATA} bytes. Retain the original backup; no partial import was prepared.`);
    requireThat(offset + header.metadataLength <= bytes.length, 'truncated metadata.');
    metadataBytes = bytes.subarray(offset, offset + header.metadataLength); offset += header.metadataLength;
    requireThat(await hash(metadataBytes) === header.metadataSHA256, 'metadata checksum mismatch.');
  }
  const entries = new Map(), portableNames = new Set();
  for (const entry of header.files) {
    requireThat(ownObject(entry) && integer(entry.length) && DIGEST.test(entry.sha256), 'invalid media manifest.');
    requireThat(entry.length <= STORAGE_LIMITS.fileBytes, `media ${entry.name ?? '(unnamed)'} is ${entry.length} bytes; the web limit is ${STORAGE_LIMITS.fileBytes} bytes per file. Native data was not changed; retain the backup and import a smaller copy separately.`);
    const nameKey = safeName(entry.name);
    requireThat(!portableNames.has(nameKey), 'case/Unicode-colliding media names.'); portableNames.add(nameKey);
    requireThat(offset + entry.length <= bytes.length, `truncated media ${entry.name}.`);
    entries.set(entry.name, {...entry, offset}); offset += entry.length;
  }
  requireThat(offset === bytes.length, 'unexpected trailing payload.');
  for (const entry of entries.values()) requireThat(await hash(bytes.subarray(entry.offset, entry.offset + entry.length)) === entry.sha256, `media checksum mismatch for ${entry.name}.`);
  const metadata = json(metadataBytes, 'native metadata');
  validateJSON(metadata);
  requireThat(ownObject(metadata) && metadata.format === 'NeutralHypothesisStreamingBackup' && metadata.schemaVersion === 3 && ownObject(metadata.library), 'unsupported native library schema.');
  const library = metadata.library;
  requireThat(library.schemaVersion === 1 && Array.isArray(library.lessons) && library.lessons.length <= MAX_LESSONS && Array.isArray(library.takes) && library.takes.length <= 10000, 'invalid library or too many lessons/takes for web migration.');
  const nativeLessonIDs = new Set(), references = new Set();
  for (const lesson of library.lessons) {
    requireThat(ownObject(lesson) && typeof lesson.id === 'string' && UUID.test(lesson.id) && !nativeLessonIDs.has(lesson.id.toLowerCase()), 'invalid or duplicate lesson identity.'); nativeLessonIDs.add(lesson.id.toLowerCase());
    requireThat(Array.isArray(lesson.attachments) && lesson.attachments.length <= 10000, 'invalid attachment list.');
    const attachmentIDs = new Set();
    for (const attachment of lesson.attachments) { requireThat(ownObject(attachment) && typeof attachment.id === 'string' && UUID.test(attachment.id) && !attachmentIDs.has(attachment.id.toLowerCase()), 'invalid or duplicate attachment.'); attachmentIDs.add(attachment.id.toLowerCase()); safeName(attachment.filename); references.add(attachment.filename); }
  }
  const takeIDs = new Set();
  for (const take of library.takes) {
    requireThat(ownObject(take) && typeof take.id === 'string' && UUID.test(take.id) && !takeIDs.has(take.id.toLowerCase()) && typeof take.lessonID === 'string' && nativeLessonIDs.has(take.lessonID.toLowerCase()), 'invalid, duplicate or orphaned take identity.'); takeIDs.add(take.id.toLowerCase());
    safeName(take.filename); references.add(take.filename);
  }
  requireThat(references.size === entries.size && [...references].every(name => entries.has(name)), 'media membership differs from attachment/take references.');
  const archiveSHA256 = await hash(bytes), metadataSHA256 = await hash(metadataBytes);
  const prefix = `native-${archiveSHA256.slice(0, 24)}`;
  // Reserve every original source plus one exact metadata envelope before any
  // optional playback copies. A derived format must not block source retention.
  let preservedSourceBytes = metadataBytes.length, preservedSourceRecords = 1;
  for (const native of library.lessons) {
    const ownedNames = new Set(native.attachments.map(a => a.filename));
    for (const take of library.takes) if (take.lessonID.toLowerCase() === native.id.toLowerCase()) ownedNames.add(take.filename);
    preservedSourceRecords += ownedNames.size;
    for (const name of ownedNames) preservedSourceBytes += entries.get(name).length;
  }
  requireThat(preservedSourceBytes <= STORAGE_LIMITS.batchBytes, `original sources and native metadata require ${preservedSourceBytes} bytes; the web library limit is ${STORAGE_LIMITS.batchBytes} bytes. No original was omitted and no partial migration was prepared; retain the native backup.`);
  requireThat(preservedSourceRecords <= STORAGE_LIMITS.totalFiles, `original sources require ${preservedSourceRecords} file records; the web limit is ${STORAGE_LIMITS.totalFiles}. No partial migration was prepared.`);
  let derivedMediaBytes = 0, derivedFileCount = 0;
  const migrationIssues = ['Imported native source data is preserved. Web projection does not establish full native-feature, musical or on-phone qualification.'];
  const lessons = [], files = [];
  for (const native of library.lessons) {
    const issues = [];
    requireThat(typeof native.title === 'string' && native.title.length <= 500, `lesson title exceeds the web limit of 500 characters (${String(native.title).slice(0, 80)}).`); boundedText(native.originalText, 2000000, 'lesson source text');
    requireThat(Array.isArray(native.variants) && native.variants.length <= 256, 'invalid variant list.');
    const id = `${prefix}-${native.id}`, location = native.title.trim() || 'Untitled lesson';
    const variantIDs = new Set(), variants = [];
    for (const variant of native.variants) {
      requireThat(ownObject(variant) && typeof variant.id === 'string' && UUID.test(variant.id) && !variantIDs.has(variant.id.toLowerCase()) && Array.isArray(variant.phrases) && variant.phrases.length <= 512, 'invalid/duplicate variant or oversized phrase list.'); variantIDs.add(variant.id.toLowerCase());
      boundedText(variant.name, 1024, 'variant name'); boundedText(variant.version, 256, 'variant version');
      const profile = mapProfile(variant.profile, issues, `${location} / ${variant.name}`);
      const phraseIDs = new Set();
      const phrases = variant.phrases.map(p => { requireThat(ownObject(p) && typeof p.id === 'string' && !phraseIDs.has(p.id.toLowerCase()), 'invalid or duplicate phrase identity in variant.'); phraseIDs.add(p.id.toLowerCase()); return mapPhrase(p, variant.id, issues, `${location} / ${p.title}`); });
      variants.push({id: variant.id.toLowerCase(), name: variant.name, profile, phrases, source: sourceDescription(variant.provenance), version: variant.version});
    }
    requireThat(native.activeVariantID==null||typeof native.activeVariantID==='string','invalid native active variant identity.');
    const active = variants.find(v => v.id === native.activeVariantID?.toLowerCase()) ?? variants[0];
    if (native.activeVariantID && !variants.some(v => v.id === native.activeVariantID?.toLowerCase())) issues.push(`${location}: saved active variant is absent; first retained variant selected provisionally.`);
    const settings = mapSettings(native.settings, issues, location);
    const selections = {};
    for (const [activity, phraseID] of Object.entries(native.settings.lastActivityPhraseIDs ?? {})) {
      if (ACTIVITIES.has(activity) && typeof phraseID === 'string' && UUID.test(phraseID) && (active?.phrases ?? []).some(p => p.id === phraseID.toLowerCase())) selections[activity] = phraseID.toLowerCase();
      else issues.push(`${location}: a saved activity selection cannot be resolved in the selected variant; original settings retained.`);
    }
    const takes = library.takes.filter(t => t.lessonID.toLowerCase() === native.id.toLowerCase()).map(t => {
      // Large captured guide/calibration payloads stay in the exact native
      // envelope source, not repeated inside every active/history projection.
      const {generatedGuidePreview, packagedGuideTrial, referenceTuning, settings: nativeSettings, ...retained} = copy(t);
      return {...retained, nativeLessonID: t.lessonID, lessonID: id, settings: mapSettings(nativeSettings, issues, `${location} / take ${t.filename}`), nativeFileID: `${id}-media-${entries.get(t.filename).sha256.slice(0, 20)}-${UTF8.encode(t.filename).length}`};
    });
    const lesson = {id, title: stripFootnoteMarkers(native.title.trim()) || 'Untitled native lesson', originalText: typeof native.originalText === 'string' ? removeSourceRoleSentinels(native.originalText) : native.originalText, phrases: active?.phrases ?? [], profile: active?.profile ?? null, settings, selections, variants, activeVariantID: active?.id ?? null, currentActivity: ACTIVITIES.has(native.settings.selectedPracticeActivity) ? native.settings.selectedPracticeActivity : 'varisai', nativeTakes: takes, originalNative: {format:'NeutralHypothesisNativeMetadataReference',nativeMetadataFileID:`${prefix}-${library.lessons[0].id}-native-metadata`,metadataSHA256,nativeLessonID:native.id}, nativeArchiveSHA256: archiveSHA256, nativeMetadataSHA256: metadataSHA256, createdAt: nativeDate(metadata.createdAt) ?? new Date(0).toISOString(), updatedAt: nativeDate(metadata.createdAt) ?? new Date(0).toISOString(), fileIDs: []};
    // v33: the lowercase swara convention is kept when valid; lessons saved before v33 carry none (default 'display').
    if (['auto', 'display', 'twelve'].includes(native.lowercaseMode)) lesson.lowercaseMode = native.lowercaseMode;
    // v34: a stored v33 'display' without an explicit flag migrates to the 'auto' default; an explicit choice is kept.
    if (native.lowercaseExplicit === true) lesson.lowercaseExplicit = true;
    if (lesson.lowercaseMode === 'display' && lesson.lowercaseExplicit !== true) lesson.lowercaseMode = 'auto';
    // v33f: explicit source roles pass through when every key and value is valid; any other entry is dropped (the native file keys its sources differently, so a bad entry must not fail the import).
    if (native.sourceRoles && typeof native.sourceRoles === 'object' && !Array.isArray(native.sourceRoles)) {
      const roles = Object.fromEntries(Object.entries(native.sourceRoles).filter(([key, role]) => (key === 'note' || /^[a-f0-9]{64}$/.test(key)) && ['song', 'kalpana', 'alapana', 'varisai', 'reference'].includes(role)));
      if (Object.keys(roles).length) lesson.sourceRoles = roles;
    }
    const owners = new Map();
    for (const attachment of native.attachments) {
      const originalName = attachment.originalFilename ?? attachment.filename, prior = owners.get(attachment.filename);
      if (prior) { prior.originalNames = [...new Set([...prior.originalNames, originalName])]; prior.nativeAttachments.push(copy(attachment)); }
      else owners.set(attachment.filename, {originalName, originalNames: [originalName], role: attachment.role ?? 'other', nativeAttachment: copy(attachment), nativeAttachments: [copy(attachment)]});
    }
    for (const take of takes) if (!owners.has(take.filename)) owners.set(take.filename, {originalName: take.filename, originalNames: [take.filename], nativeAttachments: [], role: 'personalTake', nativeTake: take});
    let fileIndex = 0;
    for (const [name, ownership] of owners) {
      requireThat(typeof ownership.originalName === 'string' && ownership.originalName.length > 0 && ownership.originalName.length <= 1024 && !/[\u0000-\u001f]/u.test(ownership.originalName), `invalid original filename for ${name}; use 1–1024 characters without control characters.`);
      requireThat(ownership.originalNames.length <= 100 && ownership.originalNames.every(n => typeof n === 'string' && n.length > 0 && n.length <= 1024 && !/[\u0000-\u001f]/u.test(n)), `original filename aliases for ${name} exceed the web limits (100 names, 1–1024 characters without control characters).`);
      const entry = entries.get(name), fileID = `${id}-file-${fileIndex++}`;
      const blob = new Blob([bytes.subarray(entry.offset, entry.offset + entry.length)], {type: mediaType(name)});
      const sourceRecord = {id: fileID, lessonID: id, originalName: ownership.originalName, originalNames: ownership.originalNames, nativeAttachments: ownership.nativeAttachments.map(a => ({id:a.id})), nativeFilename: name, role: ownership.role, bytes: entry.length, sha256: entry.sha256, type: blob.type, blob, nativeAttachment: ownership.nativeAttachment ? {id:ownership.nativeAttachment.id} : null, nativeTake: ownership.nativeTake ? {id:ownership.nativeTake.id} : null};
      files.push(sourceRecord); lesson.fileIDs.push(fileID);
      const matchingTakes = takes.filter(t => t.filename === name);
      for (const take of matchingTakes) take.nativeFileID = fileID;
      if (/\.caf$/i.test(name)) {
        sourceRecord.playbackSupported = false;
        try {
          const remainingBytes = STORAGE_LIMITS.batchBytes - preservedSourceBytes - derivedMediaBytes;
          if (remainingBytes <= 0 || preservedSourceRecords + derivedFileCount >= STORAGE_LIMITS.totalFiles) throw new CAFConversionError('Optional WAV copy does not fit alongside all retained originals in this web library.', 'capacity');
          const converted = await convertLPCMCAF(bytes.subarray(entry.offset, entry.offset + entry.length), {maximumBytes: Math.min(STORAGE_LIMITS.fileBytes, 16 * 1024 * 1024), maximumOutputBytes: Math.min(STORAGE_LIMITS.fileBytes, remainingBytes, 16 * 1024 * 1024)});
          const stem = Array.from(ownership.originalName.replace(/\.caf$/i, ''));
          const wavID = `${fileID}-wav`, wavName = stem.slice(0, 300).join('') + (stem.length > 300 ? '…' : '') + ' — web playback.wav';
          const wavRecord = {id: wavID, lessonID: id, originalName: wavName, type: 'audio/wav', bytes: converted.blob.size, sha256: converted.metadata.wavSHA256, blob: converted.blob, role: ownership.role, derivedFromFileID: fileID, sourceSHA256: entry.sha256, conversion: converted.metadata};
          files.push(wavRecord); lesson.fileIDs.push(wavID); derivedMediaBytes += wavRecord.bytes; derivedFileCount += 1;
          sourceRecord.derivedAudioFileID = wavID;
          sourceRecord.playbackIssue = 'Original CAF retained; use the separate WAV playback copy.';
          for (const take of matchingTakes) take.audioFileID = wavID;
        } catch (error) {
          if (!(error instanceof CAFConversionError)) throw new Error(`Native backup: ${name}: ${error.message}. No partial migration was prepared; original native backup is unchanged.`);
          sourceRecord.playbackIssue = error.message;
          issues.push(`${location}: ${name}: ${error.message} Original CAF retained without a WAV playback copy; browser playback is unavailable for this source.`);
        }
      } else if (blob.type.startsWith('audio/')) for (const take of matchingTakes) take.audioFileID = fileID;
    }
    // One whole-envelope source is sufficient; copying it per lesson can multiply
    // a large metadata payload into unbounded mobile-memory usage.
    const metaFileID = `${prefix}-${library.lessons[0].id}-native-metadata`;
    lesson.nativeMetadataFileID = metaFileID;
    if (lessons.length === 0) {
      const metaBlob = new Blob([metadataBytes], {type: 'application/json'});
      files.push({id: metaFileID, lessonID: id, originalName: 'Native-original-metadata.json', type: metaBlob.type, bytes: metaBlob.size, sha256: metadataSHA256, blob: metaBlob, role: 'preservedNativeMetadata'}); lesson.fileIDs.push(metaFileID);
    }
    // v32f: the native archive has no unaligned-lyric fields, so the lesson-level lines come from the same rule as a web preparation.
    Object.assign(lesson, unalignedFromOriginalText(lesson.title, lesson.originalText, issues, location));
    lesson.issues = [...new Set(issues)];
    migrationIssues.push(...lesson.issues);
    // v32: manual lyrics live on the phrases; keep the lesson-level map so a later re-preparation re-applies them by row key.
    const manualLyrics = {};
    for (const phrase of lesson.phrases ?? []) if (phrase.lyricSource === 'manual' && typeof phrase.lyricKey === 'string' && typeof phrase.manualLyric === 'string') manualLyrics[phrase.lyricKey] = phrase.manualLyric;
    if (Object.keys(manualLyrics).length) lesson.manualLyrics = manualLyrics;
    // v33k: a native restore carries the Song source when an explicit song role names it (the note, or an attachment by its file sha256).
    // Auto-detected song sources are not in the native file, so such a lesson keeps no recorded source (shown as not recorded).
    if (lesson.sourceRoles) {
      const songKeys = Object.keys(lesson.sourceRoles).filter(key => lesson.sourceRoles[key] === 'song');
      const songKey = songKeys.includes('note') ? 'note' : songKeys[0];
      if (songKey) {
        // v33n: the label names every explicit Song source, including the note when it is one of them (same rule as songSourceFor).
        const labelOf = key => { if (key === 'note') return 'Note text'; const match = [...owners].find(([name]) => entries.get(name)?.sha256 === key); return String(match?.[1].originalName ?? 'Attachment'); };
        lesson.songSource = {id: songKey, label: songKeys.map(labelOf).join(' + ').slice(0, 500), role: 'song', reason: 'user'};
      }
    }
    lessons.push(lesson);
  }
  // A valid zero-lesson backup contains no media but still gets an evidence lesson.
  if (lessons.length === 0) {
    const id = `${prefix}-empty`, fileID = `${id}-native-metadata`, blob = new Blob([metadataBytes], {type:'application/json'});
    lessons.push({id,title:'Imported empty native library',originalText:'This native backup contains no lessons or takes. Original metadata is retained.',sourceText:'',phrases:[],profile:null,settings:{tonicHz:277.18,bpm:60,speed:1,count:6,range:[207.65,830.61]},selections:{},fileIDs:[fileID],originalNative:{format:'NeutralHypothesisNativeMetadataReference',nativeMetadataFileID:fileID,metadataSHA256,nativeLessonID:null},nativeMetadataFileID:fileID,nativeMetadataSHA256:metadataSHA256,nativeArchiveSHA256:archiveSHA256});
    files.push({id:fileID,lessonID:id,originalName:'Native-original-metadata.json',type:blob.type,bytes:blob.size,sha256:metadataSHA256,blob,role:'preservedNativeMetadata'});
  }
  const uniqueIssues = [...new Set(migrationIssues)];
  const projectedLessonBytes = lessons.map(lesson => {
    const length = UTF8.encode(canonicalJSON(lesson)).length;
    requireThat(length <= STORAGE_LIMITS.lessonBytes, `projected lesson metadata for “${lesson.title.slice(0, 80)}” is ${length} bytes; the web limit is ${STORAGE_LIMITS.lessonBytes} bytes per lesson. Original backup remains untouched; use a smaller source/preparation batch.`);
    return {id: lesson.id, bytes: length};
  });
  let checked;
  try { checked = validateImportPlanShape({lessons, files}); }
  catch (error) { throw new Error(`Native backup: web projection cannot be imported: ${error.message} No partial migration was prepared; the original backup is unchanged.`); }
  return {lessons: checked.lessons, files: checked.files, issues: uniqueIssues, summary:{format:magic.trim(),createdAt:nativeDate(metadata.createdAt),nativeLessonCount:library.lessons.length,lessonCount:lessons.length,nativeTakeCount:library.takes.length,nativeMediaCount:entries.size,preservedFileRecords:files.length,archiveBytes:bytes.length,archiveSHA256,metadataSHA256,allChecksumsVerified:true,allReferencedMediaPreserved:true,optionalPlaybackCopies:derivedFileCount,optionalPlaybackBytes:derivedMediaBytes,preservedSourceBytes,webShapeAndCapacityVerified:true,combinedLibraryCapacityChecked:false,storageCommitted:false,projectedLessonBytes,projection:'native-to-web-draft-3',scope:'Read-only preview: selected native library bytes and standalone projected web data shape/capacity verified; combined capacity with an existing library is checked only at commit. Storage commit pending. Raw original metadata/variants/takes retained. No native user-data or app mutation.'}};
}

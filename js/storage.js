/* Browser-local library. Writes resolve only after their complete transaction commits. */
export const STORAGE_LIMITS = Object.freeze({
  fileBytes: 96 * 1024 * 1024, batchBytes: 256 * 1024 * 1024, filesPerBatch: 20,
  backupBytes: 64 * 1024 * 1024, archiveBytes: 288 * 1024 * 1024, archiveMetadataBytes: 20 * 1024 * 1024, lessonBytes: 4 * 1024 * 1024,
  historyBytes: 8 * 1024 * 1024, metadataBytes: 16 * 1024 * 1024,
  totalFiles: 2000, totalLessons: 1000, totalHistories: 10000,
  recordJSONNodes: 1_000_000, backupJSONNodes: 8_500_000, backupJSONDepth: 130,
});
const encoder = new TextEncoder(), FORMAT = 'NeutralHypothesisOfflineWebBackup', ARCHIVE_FORMAT = 'NeutralHypothesisOfflineWebArchiveBackup', DB_VERSION = 2;
const ACTIVITIES = new Set(['varisai', 'song', 'alapana', 'kalpanaSwara']);
const FILE_KEYS = new Set(['fileID', 'nativeFileID', 'nativeMetadataFileID', 'sourceFileID', 'recordingFileID', 'assetFileID', 'audioFileID', 'derivedFromFileID', 'derivedAudioFileID']);
const FILE_ARRAY_KEYS = new Set(['fileIDs', 'sourceFileIDs', 'recordingFileIDs']);
const RAW_KEYS = new Set(['originalNative', 'legacyOriginal', 'nativeExpressions', 'nativeAttachments', 'nativeAttachment', 'nativeTake']);
const plain = value => Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);
const validID = id => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\u0000-\u001f]/u.test(id);
const finite = (value, low, high) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
const fail = (ok, message) => { if (!ok) throw new Error(message); };
const cachedBytes = source => source.offline === false ? 0 : source.bytes;
const nativeMetadataReference = value => plain(value) && value.format === 'NeutralHypothesisNativeMetadataReference';

export function canonicalJSON(value) {
  const budget = { remaining: STORAGE_LIMITS.recordJSONNodes };
  function encode(item, depth) {
    fail(depth <= 128 && --budget.remaining >= 0, 'Library metadata nesting or item count exceeds supported limits.');
    if (item === null || typeof item === 'boolean' || typeof item === 'string') return JSON.stringify(item);
    if (typeof item === 'number' && Number.isFinite(item)) return JSON.stringify(item);
    if (Array.isArray(item)) return '[' + item.map(v => encode(v, depth + 1)).join(',') + ']';
    if (plain(item)) return '{' + Object.keys(item).sort().map(k => JSON.stringify(k) + ':' + encode(item[k], depth + 1)).join(',') + '}';
    throw new Error('Library metadata must contain only finite JSON values.');
  }
  return encode(value, 0);
}
// Same sorted-key canonical bytes as canonicalJSON, with explicit envelope
// bounds and independent per-record guards. A library is not a single record.
export function canonicalBackupJSON(envelope) {
  fail(plain(envelope), 'Invalid backup envelope.');
  const allowed = new Set(['format', 'version', 'createdAt', 'lessons', 'histories', 'files', 'manifestSHA256']);
  fail(Object.keys(envelope).every(key => allowed.has(key)), 'Unsupported backup envelope field.');
  let remaining = STORAGE_LIMITS.backupJSONNodes;
  function count(value, depth = 0) {
    fail(depth <= STORAGE_LIMITS.backupJSONDepth && --remaining >= 0, 'Backup JSON item/depth budget exceeded.');
    if (Array.isArray(value)) value.forEach(child => count(child, depth + 1));
    else if (plain(value)) Object.values(value).forEach(child => count(child, depth + 1));
  }
  count(envelope);
  return '{' + Object.keys(envelope).sort().map(key => {
    const value = envelope[key];
    if (['lessons', 'histories', 'files'].includes(key)) {
      const limit = key === 'lessons' ? STORAGE_LIMITS.totalLessons : key === 'histories' ? STORAGE_LIMITS.totalHistories : STORAGE_LIMITS.totalFiles;
      fail(Array.isArray(value) && value.length <= limit, 'Backup record count exceeds its supported limit.');
      return JSON.stringify(key) + ':[' + value.map(canonicalJSON).join(',') + ']';
    }
    return JSON.stringify(key) + ':' + canonicalJSON(value);
  }).join(',') + '}';
}
export function assertBackupEncodedSize(envelope, limit = STORAGE_LIMITS.backupBytes) {
  fail(Number.isSafeInteger(limit) && limit > 0 && limit <= STORAGE_LIMITS.backupBytes, 'Invalid backup size limit.');
  const bytes = encoder.encode(canonicalBackupJSON(envelope)).length;
  fail(bytes <= limit, 'Backup including its manifest exceeds the encoded size limit. No incomplete backup was returned.');
  return bytes;
}
const cloneJSON = value => JSON.parse(canonicalJSON(value));
export async function sha256(data) {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data instanceof Blob ? await data.arrayBuffer() : data;
  if (!globalThis.crypto?.subtle) throw new Error('Open the app over HTTPS to save and verify its library.');
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
}
function checkSettings(settings) {
  if (settings === undefined) return;
  fail(plain(settings), 'Invalid practice settings.');
  const limits = { tonicHz: [20, 2000], bpm: [20, 400], speed: [0.25, 16], count: [1, 128], countInBeats: [0, 128], repetitions: [1, 1000], pauseBeats: [0, 128], guideOctaveShift: [-8, 8], volume: [0, 1] };
  for (const [key, [low, high]] of Object.entries(limits)) if (settings[key] !== undefined) fail(finite(settings[key], low, high), 'Invalid numeric practice setting: ' + key + '.');
  for (const key of ['count', 'countInBeats', 'repetitions', 'guideOctaveShift']) if (settings[key] !== undefined) fail(Number.isInteger(settings[key]), 'Practice setting must be an integer: ' + key + '.');
  for (const key of ['timingConfirmed', 'tempoOverride']) if (settings[key] !== undefined) fail(typeof settings[key] === 'boolean', 'Invalid Boolean practice setting: ' + key + '.');
  if (settings.range !== undefined && settings.range !== null) fail(Array.isArray(settings.range) && settings.range.length === 2 && settings.range.every(n => finite(n, 1, 8000)) && settings.range[0] < settings.range[1], 'Invalid preferred pitch range.');
  if (settings.gamakaMode !== undefined) fail(['plain', 'connected', 'connectedPath', 'contextual'].includes(settings.gamakaMode), 'Invalid pitch-movement mode.');
}
function checkPitch(note) {
  fail(plain(note) && typeof note.name === 'string' && note.name.length > 0 && note.name.length <= 64 && finite(note.cents, -24000, 24000) && Number.isInteger(note.octave ?? 0) && Math.abs(note.octave ?? 0) <= 8, 'Invalid note pitch or register.');
}
function checkProfile(profile) {
  if (profile === undefined || profile === null) return;
  fail(plain(profile) && typeof profile.name === 'string' && profile.name.trim() && profile.name.length <= 512 && Array.isArray(profile.swaras) && profile.swaras.length > 0 && profile.swaras.length <= 64, 'Invalid saved raga profile.');
  profile.swaras.forEach(checkPitch);
  for (const path of [profile.ascending, profile.descending]) { fail(Array.isArray(path) && path.length <= 256, 'Invalid saved raga path.'); path.forEach(checkPitch); }
}
// Optional sahitya (lyric) fields written by v31. Lessons saved before v31 carry none of them, so every check is skipped when absent.
const LYRIC_ALIGNMENTS = ['note', 'bar', 'phrase'];
function checkLyrics(phrase) {
  if (phrase.lyricAlignment !== undefined) fail(LYRIC_ALIGNMENTS.includes(phrase.lyricAlignment), 'Invalid lyric alignment.');
  if (phrase.lyricText !== undefined) fail(typeof phrase.lyricText === 'string' && phrase.lyricText.length <= 20000, 'Invalid lyric text.');
  // v32 lyric status, source text, stable row key and manual lyric. Phrases saved before v32 carry none of these fields.
  if (phrase.lyricStatus !== undefined) fail(phrase.lyricStatus === 'paired' || phrase.lyricStatus === 'none', 'Invalid lyric status.');
  if (phrase.lyricSourceText !== undefined) fail(typeof phrase.lyricSourceText === 'string' && phrase.lyricSourceText.length <= 20000, 'Invalid lyric source text.');
  if (phrase.extractedLyricSourceText !== undefined) fail(typeof phrase.extractedLyricSourceText === 'string' && phrase.extractedLyricSourceText.length <= 20000, 'Invalid extracted lyric source text.');
  if (phrase.lyricKey !== undefined) fail(typeof phrase.lyricKey === 'string' && /^lyric-[0-9a-f]{8}-\d+$/.test(phrase.lyricKey), 'Invalid lyric row key.');
  if (phrase.manualLyric !== undefined) fail(typeof phrase.manualLyric === 'string' && phrase.manualLyric.length <= 2000, 'Invalid manual lyric.');
  if (phrase.lyricSource !== undefined) fail(phrase.lyricSource === 'manual' && typeof phrase.manualLyric === 'string', 'Invalid lyric source.');
  // v33: a lyric paired by block position (lyricBlock) and a display-only song row (displayOnly). Earlier phrases carry neither.
  if (phrase.lyricBlock !== undefined) fail(typeof phrase.lyricBlock === 'boolean', 'Invalid lyric block flag.');
  // v33e: a lyric kept as written (inline parentheses or '+' markers) and paired at phrase level.
  if (phrase.lyricAsWritten !== undefined) fail(typeof phrase.lyricAsWritten === 'boolean', 'Invalid lyric as-written flag.');
  if (phrase.displayOnly !== undefined) fail(typeof phrase.displayOnly === 'boolean', 'Invalid display-only flag.');

  if (phrase.lyricBars !== undefined) {
    fail(Array.isArray(phrase.lyricBars) && phrase.lyricBars.length <= 4096, 'Invalid lyric bars.');
    for (const bar of phrase.lyricBars) fail(plain(bar) && Number.isSafeInteger(bar.start) && Number.isSafeInteger(bar.end) && bar.start >= 0 && bar.end > bar.start && bar.end <= phrase.events.length && typeof bar.text === 'string' && bar.text.length <= 20000 && LYRIC_ALIGNMENTS.includes(bar.alignment), 'Invalid lyric bar.');
  }
  for (const event of phrase.events) {
    if (event.lyric !== undefined) fail(typeof event.lyric === 'string' && event.lyric.length <= 500, 'Invalid event lyric.');
    if (event.lyricSustain !== undefined) fail(typeof event.lyricSustain === 'boolean', 'Invalid event lyric sustain.');
    if (event.lyricAlignment !== undefined) fail(LYRIC_ALIGNMENTS.includes(event.lyricAlignment), 'Invalid event lyric alignment.');
    if (event.lyricMode !== undefined) fail(['total', 'sounded', 'column'].includes(event.lyricMode), 'Invalid event lyric mode.');
    // v33 display tiles: the letters as written (at most 8 characters), a role, and the display-only flag.
    if (event.displayLetter !== undefined) fail(typeof event.displayLetter === 'string' && event.displayLetter.length >= 1 && event.displayLetter.length <= 8, 'Invalid display letter.');
    if (event.displayRole !== undefined) fail(['letter', 'sustain'].includes(event.displayRole), 'Invalid display role.');
    if (event.displayOnly !== undefined) fail(typeof event.displayOnly === 'boolean', 'Invalid display tile flag.');
    // v36 B2: where the octave came from (explicit marker, inferred by the octave flow, default, or a saved override).
    if (event.octaveSource !== undefined) fail(['explicit', 'inferred', 'default', 'override'].includes(event.octaveSource), 'Invalid event octave source.');
  }
}
function checkPhrases(phrases) {
  if (phrases === undefined) return;
  fail(Array.isArray(phrases) && phrases.length <= 512, 'Invalid or oversized prepared phrase list.');
  const ids = new Set();
  for (const phrase of phrases) {
    fail(plain(phrase) && validID(phrase.id) && !ids.has(phrase.id) && typeof phrase.title === 'string' && phrase.title.length <= 1024 && ACTIVITIES.has(phrase.activity) && Array.isArray(phrase.events) && phrase.events.length <= 4096, 'Invalid prepared phrase.'); ids.add(phrase.id);
    if (phrase.bpm !== undefined) fail(finite(phrase.bpm, 20, 400), 'Invalid phrase tempo.');
    checkProfile(phrase.profile);
    checkLyrics(phrase);
    for (const event of phrase.events) {
      fail(plain(event) && ['pitch', 'rest', 'hold'].includes(event.kind) && finite(event.beats, 1 / 1024, 128), 'Invalid musical event or duration.');
      if (event.kind === 'pitch' || event.name !== undefined) checkPitch(event);
      if (event.contour !== undefined) {
        fail(Array.isArray(event.contour) && event.contour.length >= 2 && event.contour.length <= 256, 'Invalid pitch contour.');
        event.contour.forEach((point, index, all) => fail(plain(point) && finite(point.position, 0, 1) && finite(point.cents, -1200, 1200) && (!index || point.position > all[index - 1].position), 'Invalid pitch contour point.'));
        fail(event.contour[0].position === 0 && event.contour.at(-1).position === 1, 'Pitch contour needs explicit start and end anchors.');
      }
    }
  }
}
function activeLesson(lesson) {
  const { preparationHistory, preparationHistoryCount, ...active } = lesson;
  return active;
}
export function validateLesson(lesson) {
  fail(plain(lesson) && validID(lesson.id), 'A lesson needs a valid ID.');
  fail(typeof lesson.title === 'string' && lesson.title.trim() && lesson.title.length <= 500, 'Enter a song title (up to 500 characters).');
  fail(typeof lesson.originalText === 'string' && encoder.encode(lesson.originalText).length <= 2_000_000, 'A lesson original must be text of at most 2 MB.');
  // v33k: reserved source-role sentinel characters are never stored in lesson text (they are removed at the input boundary).
  fail(![lesson.originalText, lesson.sourceText, lesson.readingBaseText].some(text => typeof text === 'string' && text.includes('\u2063')), 'Saved lesson text must not contain reserved source-role characters.');
  if (lesson.sourceText !== undefined) fail(typeof lesson.sourceText === 'string' && encoder.encode(lesson.sourceText).length <= 2_000_000, 'A prepared source reading must be text of at most 2 MB.');
  checkSettings(lesson.settings); checkPhrases(lesson.phrases); checkProfile(lesson.profile);
  // v33: the lowercase swara convention used to prepare this lesson. Lessons saved before v33 carry none; the default is 'display'.
  if (lesson.lowercaseMode !== undefined) fail(['auto', 'display', 'twelve'].includes(lesson.lowercaseMode), 'Invalid lowercase swara mode.');
  // v36 B2: notation options and octave overrides (token key to integer octave from -2 to 2).
  if (lesson.notationStyle !== undefined) fail(['auto', 'kriti', 'case-octave', 'equal'].includes(lesson.notationStyle), 'Invalid notation style.');
  if (lesson.smartOctaveFlow !== undefined) fail(typeof lesson.smartOctaveFlow === 'boolean', 'Invalid smart octave flow setting.');
  if (lesson.octaveOverrides !== undefined) fail(plain(lesson.octaveOverrides) && Object.keys(lesson.octaveOverrides).length <= 4096 && Object.entries(lesson.octaveOverrides).every(([key, value]) => key.length <= 1000 && Number.isInteger(value) && value >= -2 && value <= 2), 'Invalid octave overrides.');
  // v33f: explicit source roles keyed by 'note' or a file sha256; 'auto' is never stored. songSource is the derived Song source shown in the UI.
  // v33j: the saved reading carries no marker lines; its roles layout (marker value, kept-line position, anchor hash) is stored instead.
  if (lesson.sourceRoleLayout !== undefined) fail(Array.isArray(lesson.sourceRoleLayout) && lesson.sourceRoleLayout.length <= 500 && lesson.sourceRoleLayout.every(entry => plain(entry) && ['auto', 'song', 'kalpana', 'alapana', 'varisai', 'reference'].includes(entry.value) && Number.isSafeInteger(entry.before) && entry.before >= 0 && (entry.anchor === null || /^[0-9a-f]{8}$/.test(entry.anchor))), 'Invalid saved reading role layout.');
  if (lesson.sourceRoles !== undefined) fail(plain(lesson.sourceRoles) && Object.entries(lesson.sourceRoles).every(([key, role]) => (key === 'note' || /^[a-f0-9]{64}$/.test(key)) && ['song', 'kalpana', 'alapana', 'varisai', 'reference'].includes(role)), 'Invalid source role.');
  if (lesson.songSource !== undefined && lesson.songSource !== null) fail(plain(lesson.songSource) && (lesson.songSource.id === 'note' || /^[a-f0-9]{64}$/.test(lesson.songSource.id)) && typeof lesson.songSource.label === 'string' && lesson.songSource.label.length <= 500 && lesson.songSource.role === 'song' && ['user', 'auto-default', 'auto-detect'].includes(lesson.songSource.reason), 'Invalid song source.');
  if (lesson.readingBaseText !== undefined) fail(typeof lesson.readingBaseText === 'string' && encoder.encode(lesson.readingBaseText).length <= 2_000_000, 'Invalid saved reading base.');
  if (lesson.variants !== undefined) {
    fail(Array.isArray(lesson.variants) && lesson.variants.length <= 256, 'Invalid saved variant list.');
    for (const variant of lesson.variants) { fail(plain(variant) && validID(variant.id) && typeof variant.name === 'string', 'Invalid saved variant.'); checkPhrases(variant.phrases); checkProfile(variant.profile); }
  }
  if (lesson.currentActivity !== undefined) fail(ACTIVITIES.has(lesson.currentActivity), 'Invalid selected practice activity.');
  if (lesson.preparationHistory !== undefined) fail(Array.isArray(lesson.preparationHistory), 'Invalid embedded preparation history.');
  // v32: song-level unaligned lyric lines [{label (at most 80 characters), text (at most 400 characters)}] and manual lyrics keyed by row key. Earlier lessons carry neither.
  if (lesson.unalignedLyrics !== undefined) fail(Array.isArray(lesson.unalignedLyrics) && lesson.unalignedLyrics.length <= 64 && lesson.unalignedLyrics.every(l => plain(l) && typeof l.label === 'string' && l.label.length <= 80 && typeof l.text === 'string' && l.text.length <= 400), 'Invalid unaligned lyric list.');
  if (lesson.unalignedLyricsNotShown !== undefined) fail(Number.isInteger(lesson.unalignedLyricsNotShown) && lesson.unalignedLyricsNotShown >= 0 && lesson.unalignedLyricsNotShown <= 100000, 'Invalid unaligned lyric overflow count.');
  // v33b: count of lyric-like lines that could not be paired (generic count; no text).
  if (lesson.unpairedLyricLikeCount !== undefined) fail(Number.isInteger(lesson.unpairedLyricLikeCount) && lesson.unpairedLyricLikeCount >= 0 && lesson.unpairedLyricLikeCount <= 100000, 'Invalid unpaired lyric count.');
  if (lesson.manualLyrics !== undefined) fail(plain(lesson.manualLyrics) && Object.keys(lesson.manualLyrics).length <= 512 && Object.entries(lesson.manualLyrics).every(([key, value]) => /^lyric-[0-9a-f]{8}-\d+$/.test(key) && typeof value === 'string' && value.length <= 2000), 'Invalid manual lyric map.');

  // Attachments from a note import that were not kept offline: {name (at most 60 characters, no control characters), sizeBytes, reason ('file', 'total' or 'damaged')}. Earlier builds had no skippedAttachments handling, so this field was absent there; this build reads it.
  if (lesson.skippedAttachments !== undefined) fail(Array.isArray(lesson.skippedAttachments) && lesson.skippedAttachments.length <= 2000 && lesson.skippedAttachments.every(s => plain(s) && typeof s.name === 'string' && s.name.length > 0 && s.name.length <= 60 && !/[\u0000-\u001f\u007f-\u009f]/u.test(s.name) && Number.isSafeInteger(s.sizeBytes) && s.sizeBytes >= 0 && (s.reason === 'file' || s.reason === 'total' || s.reason === 'damaged')), 'Invalid skipped attachment list.');
  const text = canonicalJSON(activeLesson(lesson));
  fail(encoder.encode(text).length <= STORAGE_LIMITS.lessonBytes, 'Active lesson metadata exceeds 4 MiB. Use a smaller source/preparation batch; prior snapshots remain separately retained.');
  return JSON.parse(text);
}
export function validateFileRecord(file) {
  fail(plain(file) && validID(file.id) && validID(file.lessonID) && typeof file.originalName === 'string' && file.originalName && file.originalName.length <= 1024 && !/[\u0000-\u001f]/u.test(file.originalName), 'Invalid backup source metadata.');
  fail(Number.isSafeInteger(file.bytes) && file.bytes >= 0 && file.bytes <= STORAGE_LIMITS.fileBytes && typeof file.type === 'string' && file.type.length <= 200 && /^[a-f0-9]{64}$/.test(file.sha256), `Invalid source size/type/checksum; this version supports ${STORAGE_LIMITS.fileBytes / 1048576} MiB per file.`);
  if (file.offline !== undefined) fail(typeof file.offline === 'boolean', 'Invalid source offline status.');
  if(file.externalLocation!==undefined)fail(typeof file.externalLocation==='string'&&file.externalLocation.length<=2048,'Invalid external source location label.');
  if(file.offline===false)fail(!Object.hasOwn(file,'blob')&&!Object.hasOwn(file,'base64')&&!Object.hasOwn(file,'archivePath')&&file.role!=='preservedNativeMetadata','External source must have no local Blob; native metadata must stay offline.');
  if (file.originalNames !== undefined) fail(Array.isArray(file.originalNames) && file.originalNames.length <= 100 && file.originalNames.every(n => typeof n === 'string' && n.length > 0 && n.length <= 1024 && !/[\u0000-\u001f]/u.test(n)), 'Invalid backup source aliases.');
  if (file.sourceRelativePath !== undefined) fail(validSourceRelativePath(file.sourceRelativePath), 'Invalid original note source path.');
  if (file.sourceRelativePaths !== undefined) fail(Array.isArray(file.sourceRelativePaths) && file.sourceRelativePaths.length <= 100 && file.sourceRelativePaths.every(validSourceRelativePath), 'Invalid original note source paths.');
  return file;
}
function validSourceRelativePath(path) { return typeof path === 'string' && path.length > 0 && path.length <= 2048 && !/[\u0000-\u001f]/u.test(path) && !path.startsWith('/') && !path.includes('\\') && path.split('/').every(part => part && part !== '.' && part !== '..'); }
function fileMetadata(file) { const { blob, ...metadata } = file; return cloneJSON(metadata); }
function validateHistory(history) {
  fail(plain(history) && validID(history.id) && validID(history.lessonID), 'Invalid preparation history identity.');
  if (history.occurrences !== undefined) fail(Array.isArray(history.occurrences) && history.occurrences.length <= STORAGE_LIMITS.totalHistories && history.occurrences.every(o => plain(o) && typeof o.savedAt === 'string' && o.savedAt.length <= 200 && (o.revision === null || validID(o.revision)) && (o.updatedAt === null || typeof o.updatedAt === 'string' && o.updatedAt.length <= 200)), 'Invalid historical occurrence list.');
  if (history.snapshot !== undefined) {
    if (history.sourceReferenceID !== undefined) fail(validID(history.sourceReferenceID), 'Invalid historical source reference.');
    if (history.activeVariantReferenceID !== undefined) fail(validID(history.activeVariantReferenceID), 'Invalid historical active-version reference.');
    if (history.variantIDs !== undefined) fail(Array.isArray(history.variantIDs) && history.variantIDs.length <= 256 && new Set(history.variantIDs).size === history.variantIDs.length && history.variantIDs.every(validID), 'Invalid historical version list.');
    validateLesson(history.sourceReferenceID === undefined ? history.snapshot : { ...history.snapshot, originalText: '' });
  }
  else { checkSettings(history.settings); checkPhrases(history.phrases); checkProfile(history.profile); if (history.originalText !== undefined) fail(typeof history.originalText === 'string', 'Invalid historical original text.'); }
  const text = canonicalJSON(history);
  fail(encoder.encode(text).length <= STORAGE_LIMITS.historyBytes, 'A historical snapshot exceeds the 8 MiB retention limit.');
  return JSON.parse(text);
}
const HISTORY_SOURCE_FIELDS = ['originalText', 'sourceText', 'extraction', 'originalNative', 'readingBaseText', 'sourceRoles', 'sourceRoleLayout', 'songSource'];
function pickSource(snapshot) { return Object.fromEntries(HISTORY_SOURCE_FIELDS.filter(key => Object.hasOwn(snapshot, key)).map(key => [key, snapshot[key]])); }
function materializeHistory(history, histories, lesson) {
  if (!history.snapshot) return history;
  const snapshot = { ...history.snapshot };
  let source = history, seen = new Set();
  while (source.sourceReferenceID !== undefined) {
    fail(!seen.has(source.id), 'Historical source references contain a cycle.'); seen.add(source.id);
    source = histories.get(source.sourceReferenceID);
    fail(source && source.lessonID === history.lessonID, 'A historical source reference is missing or belongs to another lesson.');
  }
  if (history.sourceReferenceID !== undefined) Object.assign(snapshot, pickSource(source.snapshot || source));
  const byVariant = new Map((lesson?.variants || []).map(v => [v.id, v]));
  if (history.variantIDs !== undefined) snapshot.variants = history.variantIDs.map(id => { fail(byVariant.has(id), 'A historical version is absent from its retained lesson.'); return byVariant.get(id); });
  if (history.activeVariantReferenceID !== undefined) {
    const variant = byVariant.get(history.activeVariantReferenceID); fail(variant, 'A historical active version is absent from its retained lesson.');
    snapshot.phrases = variant.phrases || []; snapshot.profile = variant.profile ?? null;
  }
  validateLesson(snapshot);
  return { ...history, snapshot };
}
function comparableSnapshot(snapshot) {
  const { revision, updatedAt, preparationHistoryCount, ...content } = snapshot;
  return canonicalJSON(content);
}
export function materializePreparationHistory(records, lesson) {
  const map = new Map(records.map(record => [record.id, record]));
  return records.map(record => materializeHistory(record, map, lesson));
}
async function preserveReferencedVersions(tx, previous, next) {
  if (!previous) return;
  const records = await request(tx.objectStore('history').index('lessonID').getAll(previous.id));
  const map = new Map(records.map(r => [r.id, r])), nextVariants = new Map((next.variants || []).map(v => [v.id, canonicalJSON(v)]));
  for (const record of records) {
    const needed = [...(record.variantIDs || []), ...(record.activeVariantReferenceID ? [record.activeVariantReferenceID] : [])];
    if (!needed.length) continue;
    const previousVariants = new Map((previous.variants || []).map(v => [v.id, v]));
    if (needed.every(id => previousVariants.has(id) && nextVariants.get(id) === canonicalJSON(previousVariants.get(id)))) continue;
    const materialized = materializeHistory(record, map, previous), updated = { ...record, snapshot: materialized.snapshot };
    delete updated.variantIDs; delete updated.activeVariantReferenceID;
    // Source fields may still be referenced; preserve the exact existing representation.
    if (updated.sourceReferenceID !== undefined) for (const field of HISTORY_SOURCE_FIELDS) delete updated.snapshot[field];
    await request(tx.objectStore('history').put(validateHistory(updated)));
  }
}
export function prepareHistoryRetention(candidate, records, previous, next) {
  const map = new Map(records.map(r => [r.id, r]));
  const wanted = comparableSnapshot(candidate.snapshot);
  for (const record of records) {
    const resolved = materializeHistory(record, map, previous);
    if (!resolved.snapshot || comparableSnapshot(resolved.snapshot) !== wanted) continue;
    const occurrences = [...(record.occurrences || []), { savedAt: candidate.savedAt, revision: previous.revision || null, updatedAt: previous.updatedAt || null }];
    return { record: validateHistory({ ...record, occurrences }), reused: true };
  }
  const compact = { ...candidate, snapshot: { ...candidate.snapshot } }, sourceText = canonicalJSON(pickSource(candidate.snapshot));
  for (const record of records) {
    const resolved = materializeHistory(record, map, previous), sourceData = resolved.snapshot || resolved;
    if (canonicalJSON(pickSource(sourceData)) !== sourceText) continue;
    let owner = record; while (owner.sourceReferenceID !== undefined) owner = map.get(owner.sourceReferenceID);
    compact.sourceReferenceID = owner.id; for (const key of HISTORY_SOURCE_FIELDS) delete compact.snapshot[key]; break;
  }
  const nextVariants = new Map((next.variants || []).map(v => [v.id, canonicalJSON(v)]));
  if (previous.variants?.length && previous.variants.every(v => nextVariants.get(v.id) === canonicalJSON(v))) {
    compact.variantIDs = previous.variants.map(v => v.id); delete compact.snapshot.variants;
    const active = previous.variants.find(v => v.id === previous.activeVariantID);
    if (active && Object.hasOwn(previous, 'phrases') && Object.hasOwn(previous, 'profile') && canonicalJSON(active.phrases || []) === canonicalJSON(previous.phrases || []) && canonicalJSON(active.profile ?? null) === canonicalJSON(previous.profile ?? null)) {
      compact.activeVariantReferenceID = active.id; delete compact.snapshot.phrases; delete compact.snapshot.profile;
    }
  }
  return { record: validateHistory(compact), reused: false };
}
async function retainSnapshot(tx, candidate, previous, next) {
  if (!candidate) return;
  const store = tx.objectStore('history'), records = await request(store.index('lessonID').getAll(candidate.lessonID));
  const retained = prepareHistoryRetention(candidate, records, previous, next);
  await request(store.put(retained.record));
}
function embeddedHistories(input) {
  fail(input.preparationHistory === undefined || Array.isArray(input.preparationHistory), 'Invalid embedded preparation history.');
  return (input.preparationHistory || []).map((entry, index) => { fail(plain(entry), 'Invalid historical snapshot.'); return validateHistory({ ...entry, id: validID(entry.id) ? entry.id : input.id + '-legacy-' + index, lessonID: input.id }); });
}
function walkReferences(value, visit, key = '') {
  if (RAW_KEYS.has(key)) {
    if (nativeMetadataReference(value)) {
      fail(validID(value.nativeMetadataFileID) && /^[a-f0-9]{64}$/.test(value.metadataSHA256), 'Invalid native metadata reference descriptor.');
      visit(value.nativeMetadataFileID, 'nativeMetadataFileID', value.metadataSHA256);
    }
    return;
  }
  if (value === null || value === undefined) return;
  if (FILE_KEYS.has(key)) { fail(validID(value), 'Invalid source-file reference.'); visit(value, key); return; }
  if (FILE_ARRAY_KEYS.has(key)) { fail(Array.isArray(value) && value.length <= STORAGE_LIMITS.totalFiles && new Set(value).size === value.length && value.every(validID), 'Invalid source-file reference list.'); value.forEach(id => visit(id, key)); return; }
  if (Array.isArray(value)) value.forEach(item => walkReferences(item, visit));
  else if (plain(value)) for (const [name, child] of Object.entries(value)) walkReferences(child, visit, name);
}
// Deletion scans only dependency identities and does not validate the fields it walks, so a legacy-invalid value
// (for example a non-string fileID) is not visited and does not stop a deletion. The scan refuses only when its node
// budget (STORAGE_LIMITS.backupJSONNodes) is exhausted, because an incomplete dependency scan could delete a shared source.
export function collectDeletionReferences(value, visit) {
  const stack=[{value,key:''}],seen=new WeakSet();let remaining=STORAGE_LIMITS.backupJSONNodes;
  while(stack.length){
    fail(--remaining>=0,'Source dependency scan exceeds its safe limit. No imports were deleted.');
    const {value:item,key}=stack.pop();
    if(RAW_KEYS.has(key)){
      if(item&&typeof item==='object'&&item.format==='NeutralHypothesisNativeMetadataReference'&&typeof item.nativeMetadataFileID==='string')visit(item.nativeMetadataFileID);
      continue;
    }
    if(FILE_KEYS.has(key)&&typeof item==='string'){visit(item);continue;}
    if(FILE_ARRAY_KEYS.has(key)&&Array.isArray(item))for(const id of item)if(typeof id==='string')visit(id);
    if(!item||typeof item!=='object'||item instanceof Blob||seen.has(item))continue;
    seen.add(item);
    if(Array.isArray(item)){for(const child of item)stack.push({value:child,key:''});}
    else for(const [name,child] of Object.entries(item))if(name!=='blob')stack.push({value:child,key:name});
  }
}
export function remapFileReferences(value, fileMap, lessonMap = new Map(), key = '') {
  if (RAW_KEYS.has(key)) return nativeMetadataReference(value) ? { ...cloneJSON(value), nativeMetadataFileID: fileMap.get(value.nativeMetadataFileID) || value.nativeMetadataFileID } : cloneJSON(value);
  if (FILE_KEYS.has(key)) return fileMap.get(value) || value;
  if (FILE_ARRAY_KEYS.has(key)) return value.map(id => fileMap.get(id) || id);
  if (key === 'lessonID' && typeof value === 'string') return lessonMap.get(value) || value;
  if (Array.isArray(value)) return value.map(v => remapFileReferences(v, fileMap, lessonMap));
  if (plain(value)) return Object.fromEntries(Object.entries(value).map(([name, child]) => [name, remapFileReferences(child, fileMap, lessonMap, name)]));
  return value;
}
export function validateImportPlanShape(plan) {
  fail(plain(plan) && Array.isArray(plan.lessons) && Array.isArray(plan.files) && plan.lessons.length <= STORAGE_LIMITS.totalLessons && plan.files.length <= STORAGE_LIMITS.totalFiles, 'Invalid or oversized library migration plan. Current library is unchanged.');
  fail(plan.histories === undefined || Array.isArray(plan.histories), 'Invalid preparation history list.');
  const lessons = plan.lessons.map(validateLesson), histories = [...(plan.histories || []).map(validateHistory), ...plan.lessons.flatMap(embeddedHistories)];
  const ids = new Set(lessons.map(l => l.id)), fileIDs = new Set(), historyIDs = new Set();
  fail(ids.size === lessons.length && histories.length <= STORAGE_LIMITS.totalHistories, 'Migration repeats a lesson ID or exceeds the history limit.');
  let total = 0, metadata = lessons.reduce((n, lesson) => n + encoder.encode(canonicalJSON(lesson)).length, 0);
  const files = plan.files.map(source => {
    validateFileRecord(source); fail(ids.has(source.lessonID) && !fileIDs.has(source.id) && (source.offline===false||source.blob instanceof Blob && source.blob.size === source.bytes), 'Migration source is unreadable, duplicated, or has no lesson. Current library is unchanged.');
    fileIDs.add(source.id); total += cachedBytes(source); metadata += encoder.encode(canonicalJSON(fileMetadata(source))).length;
    return source.offline===false?fileMetadata(source):{ ...fileMetadata(source), blob: source.blob };
  });
  const byFile = new Map(files.map(f => [f.id, f]));
  for (const source of files) walkReferences(fileMetadata(source), id => { const target = byFile.get(id); fail(target && target.lessonID === source.lessonID, 'A derived media reference is absent or belongs to another lesson.'); });
  for (const lesson of lessons) walkReferences(lesson, (id, key, descriptorHash) => {
    const target = byFile.get(id); fail(target, 'A lesson references source material absent from this import.');
    if (descriptorHash !== undefined) {
      fail(target.role === 'preservedNativeMetadata' && target.sha256 === descriptorHash && descriptorHash === lesson.nativeMetadataSHA256, 'Invalid native metadata descriptor source/hash.'); return;
    }
    if (key === 'nativeMetadataFileID' && target.lessonID !== lesson.id) fail(target.role === 'preservedNativeMetadata' && target.sha256 === lesson.nativeMetadataSHA256, 'Invalid shared native metadata reference.');
    else fail(target.lessonID === lesson.id, 'A lesson source reference points to another lesson.');
  });
  const historyMap = new Map(histories.map(h => [h.id, h])), lessonMap = new Map(lessons.map(l => [l.id, l]));
  for (const history of histories) {
    fail(ids.has(history.lessonID) && !historyIDs.has(history.id), 'Invalid or duplicate historical snapshot link.'); historyIDs.add(history.id);
    const materialized = materializeHistory(history, historyMap, lessonMap.get(history.lessonID));
    walkReferences(materialized, (id, key, descriptorHash) => { const target = byFile.get(id); fail(target, 'A historical snapshot references source material absent from this import.'); if (descriptorHash !== undefined) fail(target.role === 'preservedNativeMetadata' && target.sha256 === descriptorHash, 'Invalid historical native metadata descriptor.'); });
    metadata += encoder.encode(canonicalJSON(history)).length;
  }
  fail(total <= STORAGE_LIMITS.batchBytes, 'Library media exceeds the 256 MiB library limit. Current library is unchanged.');
  fail(metadata <= STORAGE_LIMITS.metadataBytes, 'Library metadata/history exceeds the 16 MiB mobile-library limit. Current library is unchanged.');
  // Mirrors final backup structure, including the digest field, before writes.
  canonicalBackupJSON({ format: FORMAT, version: 2, createdAt: '', lessons, histories, files: files.map(source => source.offline===false?fileMetadata(source):({ ...fileMetadata(source), base64: '' })), manifestSHA256: '' });
  return { lessons, files, histories };
}
// Binary archive backup keeps media as Blobs instead of embedding large Base64 strings.
// Source SHA-256 still reads one bounded file at a time; ZIP I/O never needs the whole archive buffer.
export async function buildArchiveBackup(plan, options = {}) {
  const checked = validateImportPlanShape(plan);
  const sources = [...checked.files].sort((a, b) => a.id.localeCompare(b.id));
  const files = [], entries = [];
  let mediaBytes = 0;
  for (let index = 0; index < sources.length; index++) {
    const source = sources[index];
    if(source.offline===false){files.push(fileMetadata(source));continue;}
    fail(await sha256(source.blob) === source.sha256, 'Stored source integrity failed: ' + source.originalName + '. No archive backup was returned.');
    const archivePath = 'media/' + String(index).padStart(6, '0') + '.bin';
    const metadata = fileMetadata(source);
    fail(!Object.hasOwn(metadata, 'base64') && !Object.hasOwn(metadata, 'archivePath'), 'Stored source uses a reserved archive field. No backup was returned.');
    files.push({ ...metadata, archivePath });
    entries.push({ name: archivePath, blob: source.blob });
    mediaBytes += source.bytes;
  }
  const createdAt = options.createdAt ?? new Date().toISOString();
  fail(typeof createdAt === 'string' && createdAt.length <= 200, 'Invalid archive creation date.');
  const payload = { format: ARCHIVE_FORMAT, version: sources.some(f=>f.offline===false)?2:1, createdAt, lessons: [...checked.lessons].sort((a, b) => a.id.localeCompare(b.id)), histories: [...checked.histories].sort((a, b) => a.id.localeCompare(b.id)), files };
  const canonical = canonicalBackupJSON(payload);
  const backup = { ...payload, manifestSHA256: await sha256(canonical) };
  const metadataBytes = encoder.encode(JSON.stringify(backup));
  fail(metadataBytes.length <= STORAGE_LIMITS.archiveMetadataBytes, 'Archive metadata exceeds its 20 MiB limit. No incomplete backup was returned.');
  entries.unshift({ name: 'library.json', blob: new Blob([metadataBytes], { type: 'application/json' }) });
  const { writeZip } = await import('./zip.js');
  const blob = await writeZip(entries, { maxFileBytes: STORAGE_LIMITS.fileBytes, maxTotalBytes: STORAGE_LIMITS.archiveBytes, maxEntries: STORAGE_LIMITS.totalFiles + 1 });
  fail(blob instanceof Blob && blob.size <= STORAGE_LIMITS.archiveBytes, 'Archive backup exceeds its supported size. No incomplete backup was returned.');
  return { backup, blob, summary: { lessonCount: checked.lessons.length, fileCount: sources.length, historyCount: checked.histories.length, mediaBytes, externalSourceCount:sources.filter(f=>f.offline===false).length }, verification: { externalSourceCount:sources.filter(f=>f.offline===false).length, sourceHashesChecked: sources.filter(f=>f.offline!==false).length, manifestSHA256: backup.manifestSHA256, archiveBytes: blob.size, scope: 'Bounded source hashes and exact archive construction; filesystem save and physical-device restore are separate.' } };
}
export async function decodeArchiveBackup(input) {
  fail(input instanceof Blob && input.size <= STORAGE_LIMITS.archiveBytes, 'Archive backup exceeds the 288 MiB limit or is unreadable. Current library is unchanged.');
  const { readZip } = await import('./zip.js');
  let entries;
  try { entries = await readZip(input, { maxFileBytes: STORAGE_LIMITS.fileBytes, maxTotalBytes: STORAGE_LIMITS.archiveBytes, maxEntries: STORAGE_LIMITS.totalFiles + 1 }); }
  catch (error) { if (typeof error?.problem === 'string') throw new Error([error.problem, error.action, 'Current library is unchanged.'].filter(Boolean).join(' ')); throw error; }
  const byName = new Map(entries.map(entry => [entry.name, entry.blob]));
  fail(byName.size === entries.length && byName.has('library.json'), 'Archive backup has duplicate or missing metadata. Current library is unchanged.');
  const metadata = byName.get('library.json');
  fail(metadata instanceof Blob && metadata.size <= STORAGE_LIMITS.archiveMetadataBytes, 'Archive metadata exceeds the 20 MiB limit. Current library is unchanged.');
  let backup;
  try { backup = JSON.parse(await metadata.text()); } catch { throw new Error('Archive metadata is not valid JSON. Current library is unchanged.'); }
  fail(plain(backup) && backup.format === ARCHIVE_FORMAT && [1,2].includes(backup.version) && typeof backup.createdAt === 'string' && backup.createdAt.length <= 200 && Array.isArray(backup.lessons) && Array.isArray(backup.histories) && Array.isArray(backup.files) && /^[a-f0-9]{64}$/.test(backup.manifestSHA256 || ''), 'Unsupported or malformed archive backup. Current library is unchanged.');
  const { manifestSHA256, ...payload } = backup;
  fail(await sha256(canonicalBackupJSON(payload)) === manifestSHA256, 'Archive manifest checksum failed. Current library is unchanged.');
  const names = new Set(['library.json']), files = [];
  for (const source of backup.files) {
    if(source?.offline===false){fail(backup.version===2,'External source metadata needs archive version 2.');fail(!Object.hasOwn(source,'archivePath')&&!Object.hasOwn(source,'base64'),'External source must not contain archived media.');validateFileRecord(source);files.push(source);continue;}
    fail(plain(source) && !Object.hasOwn(source, 'base64') && typeof source.archivePath === 'string' && /^media\/[0-9]{6}\.bin$/.test(source.archivePath) && !names.has(source.archivePath), 'Invalid or repeated archive source path. Current library is unchanged.');
    names.add(source.archivePath);
    const { archivePath, ...record } = source;
    validateFileRecord(record);
    const blob = byName.get(archivePath);
    fail(blob instanceof Blob && blob.size === record.bytes && await sha256(blob) === record.sha256, 'Archive source checksum/size failed: ' + record.originalName + '. Current library is unchanged.');
    files.push({ ...record, blob: blob.slice(0, blob.size, record.type) });
  }
  fail(names.size === byName.size && [...byName.keys()].every(name => names.has(name)), 'Archive contains unreferenced or missing members. Current library is unchanged.');
  return { backup, plan: validateImportPlanShape({ lessons: backup.lessons, files, histories: backup.histories }) };
}
function request(req) { return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error || new Error('Storage request failed.')); }); }
function completed(tx) { const done = new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error || new Error('Library transaction aborted; no partial changes were saved.')); tx.onerror = () => {}; }); done.catch(() => {}); return done; }
function transaction(db, stores, mode) { try { return db.transaction(stores, mode, { durability: 'strict' }); } catch { return db.transaction(stores, mode); } }
async function atomic(db, names, fn) {
  const tx = transaction(db, names, 'readwrite'), done = completed(tx);
  try { const result = await fn(tx); await done; return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); if (error?.name === 'QuotaExceededError') throw new Error('Device storage is full. No partial changes were saved; export an independent backup before clearing space.'); throw error; }
}
function base64(bytes) { let text = ''; for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384)); return btoa(text); }
function unbase64(text, expected) {
  fail(typeof text === 'string' && text.length === 4 * Math.ceil(expected / 3) && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text), 'Invalid backup file encoding.');
  let raw; try { raw = atob(text); } catch { throw new Error('Invalid backup file encoding.'); }
  fail(raw.length === expected, 'Backup file length mismatch.'); return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function revisedLesson(next, previous) {
  if (previous && next.revision !== previous.revision) throw new Error('This lesson changed in another tab. Reopen it before saving; your draft has not replaced it.');
  const now = new Date().toISOString();
  const saved = validateLesson({ ...next, createdAt: previous?.createdAt || next.createdAt || now, updatedAt: now, revision: crypto.randomUUID() });
  // Rebuilding disposable song-raga exercises is not a new source preparation.
  // Source/raga/version changes still retain the entire previous snapshot.
  const changed = previous && (previous.originalText !== next.originalText || previous.sourceText !== next.sourceText ||
    canonicalJSON((previous.phrases || []).filter(p=>p.songExercise!==true)) !== canonicalJSON((next.phrases || []).filter(p=>p.songExercise!==true)) || canonicalJSON(previous.profile || null) !== canonicalJSON(next.profile || null) ||
    canonicalJSON(previous.extraction || null) !== canonicalJSON(next.extraction || null) || canonicalJSON(previous.variants || []) !== canonicalJSON(next.variants || []) || previous.activeVariantID !== next.activeVariantID);
  const snapshot = changed ? validateHistory({ id: crypto.randomUUID(), lessonID: next.id, savedAt: now, snapshot: activeLesson(previous) }) : null;
  return { saved, snapshot };
}
async function prepareFiles(lessonID, inputs) {
  fail(validID(lessonID) && Array.isArray(inputs) && inputs.length <= STORAGE_LIMITS.filesPerBatch, `Choose at most ${STORAGE_LIMITS.filesPerBatch} source files in one import.`);
  let total = 0; const prepared = [];
  for (const input of inputs) {
    if(input?.offline===false&&!(input.blob instanceof Blob)) {
      const record={...cloneJSON(input),id:crypto.randomUUID(),lessonID,addedAt:new Date().toISOString(),offline:false};
      delete record.blob;
      validateFileRecord(record);prepared.push(record);continue;
    }
    const blob = input instanceof Blob ? input : input?.blob; fail(blob instanceof Blob, 'A source file could not be read. No files were added.'); total += input.offline===false?0:blob.size;
    fail(blob.size <= STORAGE_LIMITS.fileBytes && total <= STORAGE_LIMITS.batchBytes, `Source files must be at most ${STORAGE_LIMITS.fileBytes / 1048576} MiB each and ${STORAGE_LIMITS.batchBytes / 1048576} MiB per library. No files were added.`);
    const originalName = input.name || input.originalName || 'Untitled source';
    fail(input.originalNames === undefined || Array.isArray(input.originalNames), 'Invalid source aliases.');
    fail(input.sourceRelativePaths === undefined || Array.isArray(input.sourceRelativePaths), 'Invalid original note source paths.');
    const originalNames = [...new Set([originalName, ...(input.originalNames ?? [])])];
    const record = { id: crypto.randomUUID(), lessonID, originalName, originalNames, type: blob.type || input.type || '', bytes: blob.size, sha256: await sha256(blob), addedAt: new Date().toISOString(), blob };
    if (input.sourceRelativePath !== undefined) record.sourceRelativePath = input.sourceRelativePath;
    if (input.sourceRelativePaths !== undefined) record.sourceRelativePaths = [...input.sourceRelativePaths];
    if (input.role !== undefined) { fail(typeof input.role === 'string' && input.role.length <= 100, 'Invalid source role.'); record.role = input.role; }
    if(input.offline===false){record.offline=false;delete record.blob;}
    validateFileRecord(record); prepared.push(record);
  }
  return prepared;
}
// v35 R1: identical bytes reuse one record only when no system role is involved. A recording or preserved native metadata keeps its own record.
// A source role on the dropped copy moves to the kept record when the kept record has none; when both differ the kept record keeps its role and the result reports it.
const SYSTEM_FILE_ROLES = new Set(['personalTake', 'preservedNativeMetadata']);
export function identicalSourceDecision(kept, incoming) {
  if (SYSTEM_FILE_ROLES.has(kept.role) || SYSTEM_FILE_ROLES.has(incoming.role)) return { collapse: false, roleAction: 'separate' };
  if (incoming.role === undefined || incoming.role === kept.role) return { collapse: true, roleAction: 'none' };
  if (kept.role === undefined) return { collapse: true, roleAction: 'moved' };
  return { collapse: true, roleAction: 'kept-own' };
}
async function putSources(tx, lessonID, prepared) {
  const store = tx.objectStore('files'), existing = await request(store.index('lessonID').getAll(lessonID)), results = [];
  for (const source of prepared) {
    const identical = existing.find(f => f.sha256 === source.sha256 && f.bytes === source.bytes && identicalSourceDecision(f, source).collapse);
    if (identical) {
      const decision = identicalSourceDecision(identical, source);
      if (decision.roleAction === 'moved') identical.role = source.role;
      const names = [...new Set([...(identical.originalNames || [identical.originalName]), ...(source.originalNames || [source.originalName])])]; fail(names.length <= 100, 'Too many names for identical source material. No files were added.');
      identical.originalNames = names;
      if(identical.offline===false&&source.offline!==false){identical.blob=source.blob;delete identical.offline;}
      const paths = [...new Set([...(identical.sourceRelativePaths || []), ...(source.sourceRelativePaths || []), identical.sourceRelativePath, source.sourceRelativePath].filter(Boolean))];
      if (paths.length) { identical.sourceRelativePath ||= paths[0]; identical.sourceRelativePaths = paths; }
      validateFileRecord(identical); await request(store.put(identical));
      results.push({ ...fileMetadata(identical), reused: true, ...(decision.roleAction === 'kept-own' ? { roleNotice: `${source.originalName}: same content as an existing source; the kept copy keeps its own role.` } : {}) });
    } else { await request(store.put(source)); existing.push(source); results.push({ ...fileMetadata(source), reused: false }); }
  }
  return results;
}
async function checkBudget(tx) {
  const [lessons, files, histories] = await Promise.all(['lessons', 'files', 'history'].map(name => request(tx.objectStore(name).getAll())));
  fail(lessons.length <= STORAGE_LIMITS.totalLessons && files.length <= STORAGE_LIMITS.totalFiles && histories.length <= STORAGE_LIMITS.totalHistories, 'Local library exceeds its lesson/source/history count limit. No changes were saved.');
  const mediaBytes=files.reduce((total,f)=>total+cachedBytes(f),0);
  fail(mediaBytes<=STORAGE_LIMITS.batchBytes, `Saving would use ${(mediaBytes/1048576).toFixed(1)} MiB, exceeding the 256 MiB library limit by ${((mediaBytes-STORAGE_LIMITS.batchBytes)/1048576).toFixed(1)} MiB. No changes were saved. Open Your songs and delete an unneeded import, or reopen the existing song to update its sources instead of importing another copy.`);
  let total = 0;
  for (const record of [...lessons, ...histories, ...files.map(fileMetadata)]) { total += encoder.encode(canonicalJSON(record)).length; fail(total <= STORAGE_LIMITS.metadataBytes, 'Local metadata/history exceeds the 16 MiB limit. No changes were saved; existing material is retained.'); }
  // Validate the combined result, including remapped references, before committing it.
  validateImportPlanShape({ lessons, files, histories });
}

export async function openStore(options = {}) {
  if (!globalThis.indexedDB) throw new Error('This browser does not provide local library storage. Use Safari in a normal browsing window.');
  const opened = indexedDB.open(options.name || 'neutral-hypothesis-web', DB_VERSION);
  opened.onupgradeneeded = () => {
    const db = opened.result, tx = opened.transaction;
    if (!db.objectStoreNames.contains('lessons')) db.createObjectStore('lessons', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('files')) { const files = db.createObjectStore('files', { keyPath: 'id' }); files.createIndex('lessonID', 'lessonID'); }
    if (!db.objectStoreNames.contains('history')) {
      const history = db.createObjectStore('history', { keyPath: 'id' }); history.createIndex('lessonID', 'lessonID');
      const cursor = tx.objectStore('lessons').openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result; if (!row) return;
        try { for (const entry of embeddedHistories(row.value)) history.put(entry); row.update(activeLesson(row.value)); row.continue(); }
        catch { tx.abort(); }
      };
    }
  };
  opened.onblocked = () => options.onBlocked?.('Close older app tabs so the local library can upgrade.');
  const db = await request(opened); db.onversionchange = () => { db.close(); options.onVersionChange?.(); };
  async function all(store, index, key) { const tx = transaction(db, [store], 'readonly'), done = completed(tx); const source = index ? tx.objectStore(store).index(index) : tx.objectStore(store); const result = await request(source.getAll(key)); await done; return result; }
  async function get(store, id) { const tx = transaction(db, [store], 'readonly'), done = completed(tx); const result = await request(tx.objectStore(store).get(id)); await done; return result; }
  async function viewLesson(lesson, tx) { return lesson ? { ...lesson, preparationHistoryCount: await request(tx.objectStore('history').index('lessonID').count(lesson.id)) } : null; }
  async function verifiedCurrentFiles(files) {
    const records = new Map((await all('files')).map(f => [f.id, f])), integrity = new Map();
    for (const source of files) { const current = records.get(source.id); if (current) integrity.set(source.id, { metadata: canonicalJSON(fileMetadata(current)), valid: current.offline===false||current.blob instanceof Blob && current.blob.size === current.bytes && await sha256(current.blob) === current.sha256 }); }
    return integrity;
  }
  async function commitPlan(plan) {
    const checked = validateImportPlanShape(plan);
    for (const source of checked.files) if(source.offline!==false)fail(await sha256(source.blob) === source.sha256, 'Migration source checksum failed: ' + source.originalName + '. Current library is unchanged.');
    const integrity = await verifiedCurrentFiles(checked.files);
    return atomic(db, ['lessons', 'files', 'history'], async tx => {
      const ls = tx.objectStore('lessons'), fs = tx.objectStore('files'), hs = tx.objectStore('history');
      const currentLessons = new Map((await request(ls.getAll())).map(l => [l.id, l]));
      const currentFiles = new Map((await request(fs.getAll())).map(f => [f.id, f]));
      const lessonMap = new Map(), fileMap = new Map(), allocated = new Map();
      for (const lesson of checked.lessons) { const current = currentLessons.get(lesson.id); lessonMap.set(lesson.id, current && canonicalJSON(current) !== canonicalJSON(lesson) ? crypto.randomUUID() : lesson.id); }
      // Fork reused lessons when a source must be remapped; propagate shared metadata references.
      let changed = true;
      while (changed) {
        changed = false;
        for (const source of checked.files) {
          const current = currentFiles.get(source.id), candidate = { ...source, lessonID: lessonMap.get(source.lessonID) }, verified = integrity.get(source.id);
          const reusable = current && verified?.valid && verified.metadata === canonicalJSON(fileMetadata(current)) && verified.metadata === canonicalJSON(fileMetadata(candidate));
          if (current && !reusable) { if (!allocated.has(source.id)) allocated.set(source.id, crypto.randomUUID()); fileMap.set(source.id, allocated.get(source.id)); }
          else fileMap.set(source.id, source.id);
        }
        for (const lesson of checked.lessons) {
          if (!currentLessons.has(lesson.id) || lessonMap.get(lesson.id) !== lesson.id) continue;
          let remapped = checked.files.some(f => f.lessonID === lesson.id && fileMap.get(f.id) !== f.id);
          walkReferences(lesson, id => { if (fileMap.get(id) !== id) remapped = true; });
          if (remapped) { lessonMap.set(lesson.id, crypto.randomUUID()); changed = true; }
        }
      }
      const result = { restoredLessonIDs: [], reusedLessonIDs: [], restoredFiles: 0, reusedFiles: 0, restoredHistories: 0, reusedHistories: 0 };
      for (const lesson of checked.lessons) {
        const id = lessonMap.get(lesson.id), mapped = remapFileReferences(lesson, fileMap, lessonMap);
        mapped.id = id;
        if (id !== lesson.id) { mapped.restoredFromID = lesson.id; mapped.restoredAt = new Date().toISOString(); }
        const existing = currentLessons.get(id);
        if (existing && canonicalJSON(existing) === canonicalJSON(mapped)) result.reusedLessonIDs.push(id);
        else { await request(ls.put(validateLesson(mapped))); result.restoredLessonIDs.push(id); }
      }
      for (const source of checked.files) {
        const id = fileMap.get(source.id), candidate = { ...remapFileReferences(fileMetadata(source), fileMap, lessonMap), ...(source.offline===false?{}:{blob:source.blob}), id, lessonID: lessonMap.get(source.lessonID) };
        if (id === source.id && currentFiles.has(id)) result.reusedFiles++;
        else { await request(fs.put(candidate)); result.restoredFiles++; }
      }
      const currentHistories = new Map((await request(hs.getAll())).map(h => [h.id, h])), mappedHistories = [], historyIDs = new Map();
      for (const history of checked.histories) {
        const mapped = remapFileReferences(history, fileMap, lessonMap); mapped.lessonID = lessonMap.get(history.lessonID);
        if (mapped.snapshot?.id === history.lessonID) mapped.snapshot.id = mapped.lessonID;
        mappedHistories.push(mapped); const current = currentHistories.get(mapped.id);
        historyIDs.set(mapped.id, current && canonicalJSON(current) !== canonicalJSON(mapped) ? crypto.randomUUID() : mapped.id);
      }
      let historyChanged = true;
      while (historyChanged) {
        historyChanged = false;
        for (const mapped of mappedHistories) {
          const current = currentHistories.get(mapped.id);
          if (!current || historyIDs.get(mapped.id) !== mapped.id) continue;
          const candidate = { ...mapped, ...(mapped.sourceReferenceID === undefined ? {} : { sourceReferenceID: historyIDs.get(mapped.sourceReferenceID) }) };
          if (canonicalJSON(current) !== canonicalJSON(candidate)) { historyIDs.set(mapped.id, crypto.randomUUID()); historyChanged = true; }
        }
      }
      for (const mapped of mappedHistories) {
        const id = historyIDs.get(mapped.id), candidate = { ...mapped, id, ...(mapped.sourceReferenceID === undefined ? {} : { sourceReferenceID: historyIDs.get(mapped.sourceReferenceID) }) };
        const current = currentHistories.get(id);
        if (current && canonicalJSON(current) === canonicalJSON(candidate)) result.reusedHistories++;
        else { await request(hs.put(validateHistory(candidate))); result.restoredHistories++; }
      }
      await checkBudget(tx); return result;
    });
  }
  async function decodeBackup(input) {
    if (input instanceof Blob) {
      fail(input.size <= STORAGE_LIMITS.backupBytes, 'Backup exceeds the 64 MiB encoded mobile limit. Current library is unchanged.');
      const prefix = new TextDecoder().decode(await input.slice(0, 10).arrayBuffer());
      if (prefix.startsWith('NHBACKUP')) throw new Error('This is a native-app backup. Use the native backup converter, not web restore.');
      input = await input.text();
    }
    let backup;
    if (typeof input === 'string') {
      if (input.startsWith('NHBACKUP')) throw new Error('This is a native-app backup. Use the native backup converter, not web restore.');
      fail(encoder.encode(input).length <= STORAGE_LIMITS.backupBytes, 'Backup exceeds the 64 MiB encoded mobile limit. Current library is unchanged.');
      try { backup = JSON.parse(input); } catch { throw new Error('Backup is not valid web-library JSON. Current library is unchanged.'); }
    } else backup = input;
    fail(plain(backup) && backup.format === FORMAT && [1, 2, 3].includes(backup.version) && Array.isArray(backup.lessons) && Array.isArray(backup.files) && /^[a-f0-9]{64}$/.test(backup.manifestSHA256 || ''), 'Unsupported or malformed web backup. Current library is unchanged.');
    const { manifestSHA256, ...payload } = backup, canonical = canonicalBackupJSON(payload);
    assertBackupEncodedSize(backup);
    fail(await sha256(canonical) === manifestSHA256, 'Backup manifest checksum failed. Current library is unchanged.');
    const files = []; let total = 0;
    for (const source of backup.files) {
      validateFileRecord(source); total += cachedBytes(source); fail(total <= STORAGE_LIMITS.batchBytes, 'Backup media exceeds the 256 MiB library limit. Current library is unchanged.');
      if(source.offline===false){fail(backup.version===3,'External source metadata needs web backup version 3.');fail(!Object.hasOwn(source,'base64'),'External source must not contain encoded media.');files.push(fileMetadata(source));continue;}
      const bytes = unbase64(source.base64, source.bytes); fail(await sha256(bytes) === source.sha256, 'Backup source checksum failed: ' + source.originalName + '. Current library is unchanged.');
      const { base64: ignored, ...metadata } = source; files.push({ ...metadata, blob: new Blob([bytes], { type: source.type }) });
    }
    return { backup, plan: validateImportPlanShape({ lessons: backup.lessons, files, histories: backup.histories || [] }) };
  }
  async function makeBackupObject() {
    const tx = transaction(db, ['lessons', 'files', 'history'], 'readonly'), done = completed(tx);
    const [lessons, records, histories] = await Promise.all(['lessons', 'files', 'history'].map(name => request(tx.objectStore(name).getAll()))); await done;
    const checked = validateImportPlanShape({ lessons, files: records, histories });
    // Base64 adds only ASCII characters, so empty-media metadata plus encoded
    // lengths gives the exact final JSON size before allocating media strings.
    const createdAt = new Date().toISOString();
    const estimatedMedia = checked.files.reduce((sum, source) => sum + Math.ceil((source.offline===false?0:source.bytes) / 3) * 4, 0);
    const emptyEnvelope = { format: FORMAT, version: 2, createdAt, lessons: checked.lessons, histories: checked.histories, files: checked.files.map(source => source.offline===false?fileMetadata(source):({ ...fileMetadata(source), base64: '' })), manifestSHA256: '0'.repeat(64) };
    const estimatedMetadata = encoder.encode(canonicalBackupJSON(emptyEnvelope)).length;
    if (estimatedMedia + estimatedMetadata > STORAGE_LIMITS.backupBytes) { const error = new Error('This library is too large for a 64 MiB JSON backup. Use the binary archive backup; no incomplete backup was returned.'); error.code = 'legacy-json-too-large'; throw error; }
    const files = [];
    for (const source of checked.files.sort((a, b) => a.id.localeCompare(b.id))) {
      if(source.offline===false){files.push(fileMetadata(source));continue;}
      fail(await sha256(source.blob) === source.sha256, 'Stored source integrity failed: ' + source.originalName + '. No backup was returned.');
      files.push({ ...fileMetadata(source), base64: base64(new Uint8Array(await source.blob.arrayBuffer())) });
    }
    const payload = { format: FORMAT, version: checked.files.some(f=>f.offline===false)?3:2, createdAt, lessons: checked.lessons.sort((a, b) => a.id.localeCompare(b.id)), histories: checked.histories.sort((a, b) => a.id.localeCompare(b.id)), files };
    const backup = { ...payload, manifestSHA256: await sha256(canonicalBackupJSON(payload)) };
    assertBackupEncodedSize(backup);
    return backup;
  }
  const api = {
    async mediaUsage() { const files=await all('files');const byLesson={};for(const f of files)byLesson[f.lessonID]=(byLesson[f.lessonID]??0)+cachedBytes(f);return {bytes:files.reduce((n,f)=>n+cachedBytes(f),0),limit:STORAGE_LIMITS.batchBytes,byLesson}; },
    async listLessons() { const tx = transaction(db, ['lessons', 'history'], 'readonly'), done = completed(tx), lessons = await request(tx.objectStore('lessons').getAll()); const result = await Promise.all(lessons.map(l => viewLesson(l, tx))); await done; return result.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))); },
    async deleteLesson(id, expectedRevision) {
      fail(validID(id) && (expectedRevision===null||validID(expectedRevision)), 'Reopen this import before deleting it.');
      return atomic(db, ['lessons', 'files', 'history'], async tx => {
        const lessons = tx.objectStore('lessons'), lesson = await request(lessons.get(id));
        fail(lesson, 'This import is already absent.');
        fail((lesson.revision??null) === expectedRevision, 'This import changed in another tab. Reopen it before deleting.');
        const survivors = (await request(lessons.getAll())).filter(l=>l.id!==id);
        const histories = (await request(tx.objectStore('history').getAll())).filter(h=>h.lessonID!==id);
        const survivorIDs=new Set(survivors.map(l=>l.id));
        const survivingFiles=(await request(tx.objectStore('files').getAll())).filter(f=>f.lessonID!==id);
        const retainedOwners = new Map();
        for (const {item,owner} of [...survivors.map(item=>({item,owner:item.id})),...histories.map(item=>({item,owner:item.lessonID})),...survivingFiles.map(item=>({item,owner:item.lessonID}))]) {
          collectDeletionReferences(item,fileID=>{
            if(!retainedOwners.has(fileID)||survivorIDs.has(owner))retainedOwners.set(fileID,owner);
          });
        }
        const counts = {files:0, histories:0, sharedFilesRetained:0};
        for (const [name,key] of [['files','files'],['history','histories']]) {
          const store = tx.objectStore(name), ids = await request(store.index('lessonID').getAllKeys(id));
          for (const ownedID of ids) {
            if(name==='files'&&retainedOwners.has(ownedID)) {
              const shared=await request(store.get(ownedID));
              fail(shared.role==='preservedNativeMetadata', 'This source is referenced by another import. No imports were deleted.');
              const owner=retainedOwners.get(ownedID);
              fail(survivorIDs.has(owner),'A shared source has no surviving import owner. No imports were deleted.');
              const retained={...shared,lessonID:owner};validateFileRecord(retained);
              await request(store.put(retained));counts.sharedFilesRetained++;
            } else {await request(store.delete(ownedID));counts[key]++;}
          }
        }
        await request(lessons.delete(id));
        fail(!(await request(lessons.get(id)))&&await request(tx.objectStore('files').index('lessonID').count(id))===0&&await request(tx.objectStore('history').index('lessonID').count(id))===0,'Import cleanup did not complete; no partial deletion was saved.');
        return {lessonID:id,...counts};
      });
    },
    async getLesson(id) { const tx = transaction(db, ['lessons', 'history'], 'readonly'), done = completed(tx), lesson = await request(tx.objectStore('lessons').get(id)); const result = await viewLesson(lesson, tx); await done; return result; },
    async getPreparationHistory(id) {
      const tx = transaction(db, ['history', 'lessons'], 'readonly'), done = completed(tx);
      const records = await request(tx.objectStore('history').index('lessonID').getAll(id)), lesson = await request(tx.objectStore('lessons').get(id)); await done;
      const map = new Map(records.map(r => [r.id, r]));
      return records.map(r => materializeHistory(r, map, lesson)).sort((a, b) => String(a.savedAt || '').localeCompare(String(b.savedAt || '')));
    },
    async saveLesson(input) { return (await api.saveLessonWithFiles(input, [])).lesson; },
    async saveLessonWithFiles(input, inputs = []) {
      fail(input?.preparationHistory === undefined || input.preparationHistory.length === 0, 'Import legacy embedded history with web backup restore; active lesson saves use the separate history store.');
      const next = validateLesson(input), prepared = await prepareFiles(next.id, inputs);
      return atomic(db, ['lessons', 'files', 'history'], async tx => {
        const store = tx.objectStore('lessons'), previous = await request(store.get(next.id)), { saved, snapshot } = revisedLesson(next, previous);
        await preserveReferencedVersions(tx, previous, saved);
        await request(store.put(saved)); await retainSnapshot(tx, snapshot, previous, saved);
        const files = await putSources(tx, next.id, prepared); await checkBudget(tx);
        return { lesson: await viewLesson(saved, tx), files };
      });
    },
    async addFiles(lessonID, inputs) {
      const prepared = await prepareFiles(lessonID, inputs);
      return atomic(db, ['lessons', 'files', 'history'], async tx => { fail(await request(tx.objectStore('lessons').get(lessonID)), 'Save the lesson before attaching source files. No files were added.'); const result = await putSources(tx, lessonID, prepared); await checkBudget(tx); return result; });
    },
    async offloadFile(lessonID,fileID,verifiedOriginalBlob,expectedRevision,beforeCommit=async()=>{}) {
      fail(validID(lessonID)&&validID(fileID)&&validID(expectedRevision)&&verifiedOriginalBlob instanceof Blob,'Choose an independently saved original before removing its offline copy.');
      fail(typeof beforeCommit==='function','Invalid offline storage guard.');
      const before=await get('files',fileID);
      fail(before&&before.lessonID===lessonID&&before.role!=='preservedNativeMetadata','This source cannot be removed from offline storage.');
      fail(before.role!=='personalTake'&&!before.nativeTake,'Saved practice recordings must stay offline so they remain playable and included in app backups.');
      fail(verifiedOriginalBlob.size===before.bytes&&await sha256(verifiedOriginalBlob)===before.sha256,'The selected original does not match this source; its offline copy was retained.');
      await beforeCommit();
      return atomic(db,['lessons','files','history'],async tx=>{
        const lesson=await request(tx.objectStore('lessons').get(lessonID)),store=tx.objectStore('files'),current=await request(store.get(fileID));
        fail(lesson?.revision===expectedRevision&&current&&canonicalJSON(fileMetadata(current))===canonicalJSON(fileMetadata(before)),'This import or source changed; reopen before changing offline storage.');
        const takes=[...(lesson.takes??[]),...(lesson.nativeTakes??[])];
        fail(!takes.some(t=>t.fileID===fileID||t.nativeFileID===fileID||t.recordingFileID===fileID||t.audioFileID===fileID||t.derivedAudioFileID===fileID||t.sha256===current.sha256),'Saved practice recordings must stay offline so they remain playable and included in app backups.');
        const next={...fileMetadata(current),offline:false};validateFileRecord(next);await request(store.put(next));await request(tx.objectStore('lessons').put({...lesson,revision:crypto.randomUUID(),updatedAt:new Date().toISOString()}));await checkBudget(tx);return next;
      });
    },
    async cacheFile(lessonID,fileID,blob,expectedRevision,beforeCommit=async()=>{}) {
      fail(validID(lessonID)&&validID(fileID)&&validID(expectedRevision)&&blob instanceof Blob&&typeof beforeCommit==='function','Choose the original file and reopen this import before keeping it offline.');
      const before=await get('files',fileID);fail(before&&before.lessonID===lessonID,'This source no longer belongs to the import.');
      fail(blob.size===before.bytes&&await sha256(blob)===before.sha256,'The selected file does not match the original source; nothing was cached.');
      await beforeCommit();
      return atomic(db,['lessons','files','history'],async tx=>{
        const store=tx.objectStore('files'),current=await request(store.get(fileID)),lesson=await request(tx.objectStore('lessons').get(lessonID));
        fail(lesson?.revision===expectedRevision&&current&&canonicalJSON(fileMetadata(current))===canonicalJSON(fileMetadata(before)),'This import or source changed; reopen before caching it.');
        const next={...current,blob:blob.slice(0,blob.size,current.type)};delete next.offline;validateFileRecord(next);await request(store.put(next));await request(tx.objectStore('lessons').put({...lesson,revision:crypto.randomUUID(),updatedAt:new Date().toISOString()}));await checkBudget(tx);return fileMetadata(next);
      });
    },
    async getFiles(lessonID) { return (await all('files', 'lessonID', lessonID)).sort((a, b) => String(a.addedAt || '').localeCompare(String(b.addedAt || ''))); },
    async getBlob(fileID) { const record = await get('files', fileID); return record?.offline===false?null:record?.blob || null; },
    async requestPersistence() {
      let granted = false, estimate = null; const available = Boolean(globalThis.navigator?.storage);
      if (available) { try { granted = Boolean(await navigator.storage.persisted?.()); if (!granted && navigator.storage.persist) granted = Boolean(await navigator.storage.persist()); } catch {} try { estimate = await navigator.storage.estimate?.() || null; } catch {} }
      return { available, granted, estimate, note: 'Browser storage can still be cleared. Keep independent backups.' };
    },
    async previewArchiveBackup(input) { return decodeArchiveBackup(input); },
    async importArchiveBackup(input) { return commitPlan((await decodeArchiveBackup(input)).plan); },
    async exportArchiveBackupBlob() {
      const tx = transaction(db, ['lessons', 'files', 'history'], 'readonly'), done = completed(tx);
      const [lessons, files, histories] = await Promise.all(['lessons', 'files', 'history'].map(name => request(tx.objectStore(name).getAll()))); await done;
      return buildArchiveBackup({ lessons, files, histories });
    },
    async exportBackup() { return (await api.exportBackupBlob()).backup; },
    async exportBackupBlob() {
      const backup = await makeBackupObject(), blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
      fail(blob.size <= STORAGE_LIMITS.backupBytes, 'Serialized backup exceeds the 64 MiB encoded mobile limit. No incomplete backup was returned.');
      const verified = await decodeBackup(blob);
      return { backup, blob, verification: { readBack: true, manifestSHA256: verified.backup.manifestSHA256, serializedBytes: blob.size, lessonsChecked: verified.plan.lessons.length, sourcesChecked: verified.plan.files.filter(f=>f.offline!==false).length, externalSourceCount:verified.plan.files.filter(f=>f.offline===false).length, historiesChecked: verified.plan.histories.length, scope: 'Serialized Blob parsed and manifest/source/shape validated; not an observed filesystem or phone restore.' } };
    },
    async importBackup(input) { return commitPlan((await decodeBackup(input)).plan); },
    async importLibrary(plan) { return commitPlan(plan); },
    // Alias of commitPlan: this WRITES to the local stores and is not a dry-run preview.
    // Its sole production caller is confirmRestore() in js/app.js. The name is kept because browser_qa.mjs calls store.importPreview.
    async importPreview(plan) { return commitPlan(plan); },
    close() { db.close(); },
  };
  return api;
}

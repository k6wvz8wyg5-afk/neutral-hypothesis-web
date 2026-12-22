// v31 sahitya (lyric) rendering. Pure helpers: they return markup strings and never touch the DOM.
// A phrase without lyric data produces exactly the v30 markup, so non-lyric screens are unchanged.
import { LYRIC_NONE_STATUS_TEXT } from './music.js';
// v34b3 (user spec 3c): the continuation mark on a sustain tile is an em dash.
const SUSTAIN_MARK = '—';
// v34b3: the lyric tier of a phrase (1, 2, '2b' or 3) as a data attribute, so the tile layout can be checked. Empty for non-lyric phrases.
export function lyricTierAttr(phrase) {
  return phrase && phrase.lyricTier !== undefined && phrase.lyricTier !== null ? ` data-lyric-tier="${String(phrase.lyricTier)}"` : '';
}
const BLANK_LYRIC = Object.freeze({ html: '<i class="lyric blank" aria-hidden="true"></i>', aria: '' });

// True when the phrase carries any lyric field: a bar/phrase row, phrase text, or a per-note syllable or sustain marker.
export function hasPhraseLyrics(phrase) {
  if (!phrase) return false;
  if (Array.isArray(phrase.lyricBars) && phrase.lyricBars.length) return true;
  if (typeof phrase.lyricText === 'string' && phrase.lyricText) return true;
  return (phrase.events ?? []).some(event => (typeof event.lyric === 'string' && event.lyric !== '') || event.lyricSustain === true);
}

// Splits the events into contiguous segments: each lyric bar or phrase range, and per-note gaps between them.
// Every event index belongs to exactly one segment, so the rendered tiles always cover the whole phrase.
export function lyricSegments(phrase) {
  if (!hasPhraseLyrics(phrase)) return [];
  const count = phrase.events.length;
  const bars = (Array.isArray(phrase.lyricBars) ? phrase.lyricBars : [])
    .filter(bar => bar && Number.isInteger(bar.start) && Number.isInteger(bar.end) && bar.start >= 0 && bar.end > bar.start && bar.end <= count && ['note', 'bar', 'phrase'].includes(bar.alignment))
    .sort((a, b) => a.start - b.start);
  if (!bars.length) {
    if (typeof phrase.lyricText === 'string' && phrase.lyricText) return [{ start: 0, end: count, text: phrase.lyricText, alignment: 'phrase' }];
    return [{ start: 0, end: count, text: '', alignment: 'note' }];
  }
  const segments = [];
  let cursor = 0;
  for (const bar of bars) {
    if (bar.start < cursor) continue;
    if (bar.start > cursor) segments.push({ start: cursor, end: bar.start, text: '', alignment: 'note' });
    segments.push({ start: bar.start, end: bar.end, text: typeof bar.text === 'string' ? bar.text : '', alignment: bar.alignment });
    cursor = bar.end;
  }
  if (cursor < count) segments.push({ start: cursor, end: count, text: '', alignment: 'note' });
  return segments;
}

// Highlight rule for a lyric segment during playback: the event index must lie inside [start, end).
export function lyricSegmentActive(start, end, index) {
  return Number.isInteger(index) && index >= start && index < end;
}

function noteLyric(event, esc) {
  if (typeof event.lyric === 'string' && event.lyric !== '') return { html: `<i class="lyric" title="${esc(event.lyric)}">${esc(event.lyric)}</i>`, aria: `lyric ${event.lyric}` };
  if (event.lyricSustain === true) return { html: `<i class="lyric sustain" title="Continues the previous syllable">${SUSTAIN_MARK}</i>`, aria: 'lyric continues' };
  return BLANK_LYRIC;
}

function tileMarkup(event, index, { esc, label, beat }, lyric) {
  const boundary = event.boundary ? ' boundary' : '';
  if (lyric === null) return `<span class="note${boundary}" data-note="${index}"><span>${esc(label(event))}</span><small>${beat(event)}</small></span>`;
  const aria = [label(event), lyric.aria, beat(event)].filter(Boolean).join(', ');
  return `<span class="note${boundary}" data-note="${index}" role="group" aria-label="${esc(aria)}"><span>${esc(label(event))}</span>${lyric.html}<small>${beat(event)}</small></span>`;
}

// Tiles in phrase order. Note-aligned events show their own syllable or sustain mark; bar- and phrase-aligned events show a blank
// lyric slot, and their text is shown once on the labelled row beneath the segment's tiles.
// Session-only Show lyrics choice (not persisted). app.js sets it from the checkbox; renderers read it by default.
let lyricsVisible = true;
export function setLyricsVisible(shown) { lyricsVisible = shown !== false; }

// When shown is false (Show lyrics unchecked at render time) the markup carries no lyric text, title, or accessible name: the lyric DOM is left out,
// so the lyric strings cannot reach a screen reader or tooltip. app.js rebuilds the notes when the choice changes.
export function notesMarkup(phrase, helpers, shown = lyricsVisible) {
  const segments = lyricSegments(phrase);
  if (!segments.length) return phrase.events.map((event, index) => tileMarkup(event, index, helpers, null)).join('');
  const tierAttr = lyricTierAttr(phrase);
  // v34b3: Tier 3 block fallbacks are labelled 'phrase-aligned'; other whole-line phrases keep their v31 'whole line' label.
  const phraseTag = phrase.lyricTier === 3 ? 'phrase-aligned' : 'whole line';
  return segments.map((segment, k) => {
    const perNote = segment.alignment === 'note';
    const tiles = [];
    for (let index = segment.start; index < segment.end; index++) {
      tiles.push(tileMarkup(phrase.events[index], index, helpers, perNote && shown ? noteLyric(phrase.events[index], helpers.esc) : BLANK_LYRIC));
    }
    const tag = segment.alignment === 'bar' ? 'per bar' : segment.alignment === 'phrase' ? phraseTag : '';
    const labelled = shown && !perNote && segment.text;
    const row = labelled ? `<p class="seg-lyric"><span class="lyric-tag">${tag}</span> <span class="lyric-text">${helpers.esc(segment.text)}</span></p>` : '';
    const aria = labelled ? ` role="group" aria-label="${helpers.esc(`${tag}: ${segment.text}`)}"` : '';
    // v34c: the wrapper of a per-note segment is not a tile, so it carries seg-note instead of the tile class note.
    const segClass = perNote ? 'seg-note' : segment.alignment;
    return `<div class="lyric-seg ${segClass}" data-lyric-seg="${k}" data-start="${segment.start}" data-end="${segment.end}"${tierAttr}${aria}><div class="seg-tiles">${tiles.join('')}</div>${row}</div>`;
  }).join('');
}

// Container class for the notes element. Lyric phrases get the lyric layout; the lyrics-hidden class hides lyric rows only.
export function notesClass(phrase, shown = true) {
  if (!hasPhraseLyrics(phrase)) return 'notes';
  return `notes lyric-notes${shown ? '' : ' lyrics-hidden'}`;
}

// The Show lyrics checkbox exists only on screens whose phrase has lyrics. It is checked by default.
export function lyricToggleMarkup(phrase, shown = true) {
  if (!hasPhraseLyrics(phrase)) return '';
  return `<div class="lyric-toggle-row" id="lyric-toggle-row"><label class="lyric-toggle"><input type="checkbox" id="show-lyrics"${shown ? ' checked' : ''}> Show lyrics</label></div>`;
}

// v32e: one-line status for a song phrase with no lyric. Derived from the phrase's lyric data at render time (not from the stored lyricStatus
// field), so combined phrases and phrases shown by whole-song playback report the same state. Other screens get nothing.
export function lyricStatusMarkup(phrase) {
  if (!phrase || phrase.activity !== 'song' || hasPhraseLyrics(phrase)) return '';
  return `<p class="quiet lyric-status" id="lyric-status" role="status">${LYRIC_NONE_STATUS_TEXT}</p>`;
}

// v32e: song-level unaligned lyric lines (only lines under a recognised section label). Never attached to notes.
export function unalignedPanelMarkup(lesson, esc) {
  const lines = Array.isArray(lesson?.unalignedLyrics) ? lesson.unalignedLyrics : [];
  // v33b: lyric-like lines that could not be paired are counted, never shown as text. The count is generic.
  const unpairedCount = Number.isInteger(lesson?.unpairedLyricLikeCount) && lesson.unpairedLyricLikeCount > 0 ? lesson.unpairedLyricLikeCount : 0;
  const unpaired = unpairedCount ? `<p class="quiet small-spacer" id="unpaired-lyric-count">${unpairedCount} lyric-like ${unpairedCount === 1 ? 'line' : 'lines'} could not be paired.</p>` : '';
  if (!lines.length) return unpaired;
  const notShown = Number.isInteger(lesson.unalignedLyricsNotShown) && lesson.unalignedLyricsNotShown > 0 ? `<p class="quiet small-spacer" id="unaligned-more">${lesson.unalignedLyricsNotShown} more not shown.</p>` : '';
  const items = lines.map(line => `<li><span class="lyric-tag">${esc(line.label)}</span> <span class="lyric-text">${esc(line.text)}</span></li>`).join('');
  return `<details class="unaligned-lyrics"><summary>Song lyrics (unaligned from note)</summary><p class="quiet small-spacer">These lines are not attached to any note. They are shown under their section label only.</p><ul class="unaligned-list">${items}</ul>${notShown}${unpaired}</details>`;
}

// v32e: manual lyric control for one song row. Combined phrases (no lyricKey) get a one-line note instead of the form.
// error is {phraseId, reason} from the last rejected save; it is shown only for the phrase it belongs to.
export function manualLyricMarkup(phrase, esc, error = null) {
  if (!phrase || phrase.activity !== 'song') return '';
  if (phrase.lyricKey === undefined) return '<p class="quiet small-spacer" id="manual-lyric-note">Manual lyrics apply to one song row. This combined phrase shows its rows’ lyrics; choose a single row to add or edit lyrics.</p>';
  const shownError = error && error.phraseId === phrase.id ? error.reason : null;
  const clear = phrase.lyricSource === 'manual' ? `<button type="button" class="text-button" id="clear-manual-lyric" data-phrase-id="${esc(phrase.id)}">Remove manual lyric</button>` : '';
  return `<details class="manual-lyric"${shownError ? ' open' : ''}><summary>Add / edit lyrics for this phrase</summary><form id="manual-lyric-form" class="manual-lyric-form" data-phrase-id="${esc(phrase.id)}"><div class="field"><label for="manual-lyric-text">Lyric syllables for this row</label><input id="manual-lyric-text" type="text" autocomplete="off" value="${esc(phrase.manualLyric ?? '')}" aria-describedby="manual-lyric-help"><small id="manual-lyric-help">Separate syllables with spaces or hyphens. Use one syllable per sounded swara, or one per tile when the row has sustains.</small></div>${shownError ? `<p class="error-text" id="manual-lyric-error" role="alert">${esc(shownError)}</p>` : ''}<div class="button-row"><button type="submit" class="text-button" id="save-manual-lyric">Save lyric</button>${clear}</div></form></details>`;
}

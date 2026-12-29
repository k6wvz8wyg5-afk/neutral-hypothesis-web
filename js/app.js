import { octaveTokenKey, cycleOctave, mergeOctaveOverride, applyOctaveOverrides, normalizeNotationOptions, fallbackHtmlNotationText, octaveStateClass } from './lyric-render.js';
import {findExistingNote,createNoteImportOrigin} from './import-space.js';
import {alignImportedExercises} from './exercise-alignment.js';
import { FOUNDATION_FAMILIES, FOUNDATION_GUIDE, foundationReference, sourceFlagText, foundationNoteLabel, repairFoundationRangeWarnings, foundationRange } from './foundation-lessons.js';
import { openStore, sha256, STORAGE_LIMITS } from './storage.js';
import { extractSources, decodeSourceText, EXTRACTION_LIMITS } from './import.js';
import { extractDeclaredStudies } from './source-studies.js';
import { prepareLesson, findProfile, proposeContours, describeMovementAvailability, DEFAULT_SETTINGS, normalizedSettings, profileDeclarations, hasUnsupportedContextRules, generatedStudyIssue, sourceLines, stripFootnoteMarkers, READING_PARSER_VERSION } from './music.js';
import { resolveSourceRoles, songSourceFor, songPhrasesFor, sourceRoleMarker, explicitSourceRoles, sourceRolesDiffer, hasSongNotation, savedReadingEdited } from './music.js';
import { SOURCE_ROLES, SOURCE_ROLE_LABELS, stripSourceRoleMarkers, sourceRoleLayoutOf, applySourceRoleLayout, removeSourceRoleSentinels, sourceRoleMarkerLine } from './music.js';
import { ClarinetPlayer, makeTimeline, listenAction, isRepeatActivation } from './audio.js';
import { previewNativeBackup } from './native-backup.js';
import { recognizeLocal, stopOCR } from './ocr.js';
import { readNotesBundle, retainUneditedNoteText, unkeptAttachments, NOTE_LIMIT_TEXT, NOTE_LIMIT_NOTICE, NOTE_SKIP_TEXT, isNotationAttachment, quickStartNotationNotice } from './notes-bundle.js';
import { createNoteImportSession, noteProgressText, noteFailure, noteErrorMarkup, DRAFT_CONFLICT_MESSAGE } from './notes-read.js';
import { formatBytes } from './zip.js';
import { splitRagaIssues, plainIssueText, ragaSuggestionFromLines, NO_RAGA_PLAIN, withoutRagaMissingIssues } from './raga-status.js';
import { groupIssues, headerText, bulletPlan } from './issue-groups.js';
import { decodeSharedPDF, MAX_SHARED_PDF_TEXT } from './shared-pdf.js';
import { beginCapture, pendingCaptures, captureFile, forgetSavedCapture, discardEmptyCapture } from './recorder.js';
import { notesMarkup, notesClass, lyricToggleMarkup, lyricSegmentActive, setLyricsVisible, lyricStatusMarkup, unalignedPanelMarkup, manualLyricMarkup, lyricTierAttr } from './lyric-render.js';
import { applyManualLyric, clearManualLyric, refreshCombinedLyrics } from './music.js';
import { mountBuildTag, queryWorkerBuild } from './build-tag.js';
import { collapseSameContent } from './same-content.js';

const ACTIVITIES = ['varisai', 'song', 'alapana', 'kalpanaSwara'];
const LABELS = { varisai: 'Varisais', song: 'Song', alapana: 'Alapana', kalpanaSwara: 'Kalpana swaram' };
const DESCRIPTIONS = { varisai: 'Begin with the raga paths, then try a pattern.', song: 'Listen to a line, follow its swaras, then practise it yourself.', alapana: 'Explore the source sketches or a clearly labelled path study.', kalpanaSwara: 'Practise the source swaras, or a clearly labelled generated study.' };
const root = document.querySelector('#app'), player = new ClarinetPlayer();
const state = { store: null, catalog: [], lessons: [], lesson: null, files: [], view: 'library', draft: null, retainedDraft:null,sharedPDFText:'',preview: null, offlineReady: false, offlineVersion: null,pendingVersion:null, updateReady:false, updateRegistration:null, updateLabel:null, busy: false, currentPhrase: null, backup: null, backupURL:null,backupName:'Raga-practice-backup.json', importPlan: null, recording: null, pending: [], audioURLs: [],sourceViewerReleases:new Map(),captureExports:new Map(),captureDownloads:new Map(),captureError:null, lastRenderedView: null, noteError: null };
// One note import at a time (read, then analysis); new picks, Cancel and leaving the screen end it in either phase (see notes-read.js).
const noteImports = createNoteImportSession(readNotesBundle);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const jsonClone = value => JSON.parse(JSON.stringify(value));
const cacheName = version => 'raga-practice-'+encodeURIComponent(new URL('../',import.meta.url).pathname)+'-'+version;
const bytes = value => value < 1024 ? `${value} B` : value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KB` : `${(value / 1024 ** 2).toFixed(1)} MB`;
// v36 B2: the notation dialect module is optional until it lands; without it the v35 labels are used.
let notationDialect = null; import('./notation-dialect.js').then(module => { notationDialect = module; }).catch(() => {});
const noteLabel = event => event.kind === 'rest' ? (event.displayLetter ?? '—') : event.kind === 'hold' ? '↔' : (event.kind === 'pitch' && typeof notationDialect?.octaveLabel === 'function' ? notationDialect.octaveLabel(event.name, event.octave) : event.name + (event.octave > 0 ? '′'.repeat(Math.min(8, event.octave)) : '.'.repeat(Math.min(8, -event.octave))));
const button = (text, id, secondary = false, extra = '') => `<button class="button${secondary ? ' secondary' : ''}" id="${id}" ${extra}>${text}</button>`;
const filesInput = (id, label, accept, multiple = false) => `<label class="file-picker"><span class="file-label">${label}</span><input id="${id}" type="file" accept="${accept}" ${multiple ? 'multiple' : ''}></label>`;
// v27 toast placement (2026-12-19). The toast is a fixed bottom dock. When it shows, app.js reserves page space under it (--toast-clear), then scrolls the control that triggered the action and its section header above the dock if they would sit under it. A visible toast is dismissed when the user scrolls, so it never sits over content that moves beneath it. Toasts auto-dismiss after 4 s and never take taps.
const TOAST_GAP = 12, TOAST_ANCHOR_WINDOW_MS = 10000, TOAST_SECTION = 'article,section,.card,.raga-status,.issues,details', TOAST_HEADER = 'h1,h2,h3,summary';
// Pure: how far the page must scroll (px, >= 0) so every rect that overlaps the dock's band, or sits within `gap` above it, ends above the band. Rects fully below the band are ignored.
export function toastScrollDelta(rects, bandTop, bandBottom, gap = TOAST_GAP) {
  let delta = 0;
  for (const r of rects) {
    if (!r || (r.width === 0 && r.height === 0)) continue;
    if (r.top >= bandBottom) continue;
    if (r.bottom > bandTop - gap) delta = Math.max(delta, Math.ceil(r.bottom - (bandTop - gap)));
  }
  return delta;
}
let toastAnchor = null;
function toastSelectorFor(element) {
  if (element.id) return '#' + CSS.escape(element.id);
  const data = [...element.attributes].find(attribute => attribute.name.startsWith('data-'));
  return data ? `${element.tagName.toLowerCase()}[${data.name}="${CSS.escape(data.value)}"]` : null;
}
document.addEventListener('click', event => {
  const element = event.target?.closest?.('button,a,input,select,label,summary,[role="button"]');
  if (element) toastAnchor = { element, selector: toastSelectorFor(element), at: Date.now() };
}, true);
function recentToastAnchor() {
  if (!toastAnchor || Date.now() - toastAnchor.at > TOAST_ANCHOR_WINDOW_MS) return null;
  return toastAnchor;
}
function hideToast() {
  const target = document.querySelector('#notice'); if (target) target.hidden = true;
  clearTimeout(toast.timer); document.documentElement?.style.removeProperty('--toast-clear');
}
function placeToast(anchor = null) {
  const run = () => {
    const target = document.querySelector('#notice'); if (!target || target.hidden || typeof target.getBoundingClientRect !== 'function') return;
    const band = target.getBoundingClientRect();
    document.documentElement.style.setProperty('--toast-clear', Math.ceil(window.innerHeight - band.top + TOAST_GAP) + 'px');
    const live = anchor ? (anchor.element.isConnected ? anchor.element : (anchor.selector ? document.querySelector(anchor.selector) : null)) : null;
    const rects = [];
    if (live && !live.closest('.transport')) {
      rects.push(live.getBoundingClientRect());
      const header = live.closest(TOAST_SECTION)?.querySelector(TOAST_HEADER);
      if (header && !header.closest('.transport')) rects.push(header.getBoundingClientRect());
    }
    const delta = toastScrollDelta(rects, band.top, band.bottom);
    toast.ignoreScrollUntil = performance.now() + 300;
    if (delta > 0) window.scrollBy(0, delta);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else run();
}
// Only a user scroll dismisses a visible toast. Programmatic scrolls (placeToast) and layout-driven scroll changes after an action are ignored, so the toast that reports the action is not removed by the page's own movement.
let userScrollAt = -Infinity;
['wheel', 'touchmove', 'keydown'].forEach(type => window.addEventListener(type, () => { userScrollAt = performance.now(); }, { passive: true }));
window.addEventListener('scroll', () => {
  if (performance.now() < (toast.ignoreScrollUntil ?? 0)) return;
  if (performance.now() - userScrollAt > 1000) return;
  const target = document.querySelector('#notice'); if (target && !target.hidden) hideToast();
}, { passive: true });
function toast(message, error = false) {
  const target = document.querySelector('#notice'); target.textContent = message; target.classList.toggle('error', error); target.hidden = false;
  // v27 policy: every toast auto-dismisses within 4 s; errors are not kept longer, and Reference style notices are never toasted.
  clearTimeout(toast.timer); toast.timer = setTimeout(hideToast, 4000);
  placeToast(recentToastAnchor());
}
// v30: every preparation releases its OCR engines when it ends, including the direct reprepare paths (startPreparation also calls stopOCR).
async function prepareSourcesAndStopOCR(text) { try { await collapseDraftForPrepare(); return await prepareSources(text); } finally { await stopOCR().catch(() => {}); } }
let preparationController=null, preparationTermination=null;
async function startPreparation() {
  const controller=new AbortController(); preparationController=controller; pageProgressShown=false;
  const cancel=document.querySelector('#cancel-preparation');if(cancel){cancel.hidden=false;cancel.disabled=false;}
  try { await collapseDraftForPrepare(); await prepareSources(null,controller.signal); }
  catch(error){if(controller.signal.aborted){const cancelled=new DOMException("Cancelled","AbortError");cancelled.preparationCancelled=true;throw cancelled;}throw error;}
  finally { try{await preparationTermination;}finally{preparationTermination=null;preparationController=null;if(cancel){cancel.hidden=true;cancel.disabled=true;} await stopOCR().catch(()=>{}); } }
}
async function action(callback) {
  if (state.busy) return; state.busy = true;
  const controls = [...root.querySelectorAll('button,input,textarea,select')].map(element => ({element, disabled:element.disabled})); controls.forEach(({element}) => element.disabled = true);
  try { await callback(); } catch (error) { if(error.name==='AbortError'){if(error.preparationCancelled)toast('Preparation cancelled. Your source draft remains available.');else toast('The action was interrupted.',true);return;} console.error(error); toast(error.message || 'The action could not finish. Your saved sources remain unchanged.', true); }
  finally { state.busy = false; controls.forEach(({element,disabled}) => { if(element.isConnected) element.disabled=disabled; }); if (state.view === 'import') bindImportBusy(false); else render(); }
}
function bindImportBusy(value) { root.querySelectorAll('button').forEach(b => { b.disabled = b.id==='cancel-preparation'?true:value; }); }
function header() {
  return `<header class="topbar"><button class="brand" id="home" aria-label="Raga practice, lessons"><img src="assets/icon-192.png" alt=""><span>Raga practice</span></button><nav class="top-actions" aria-label="Library actions"><button class="text-button" id="backup-nav">Backup</button><button class="text-button" id="offline-nav">${state.offlineReady ? 'Offline ready' : 'Offline setup'}</button></nav></header>`;
}
function offlineCard() {
  return `<aside class="offline-card"><div><div class="offline-state"><span class="dot"></span>${state.offlineReady ? 'Downloaded for offline use' : 'One download, then practise offline'}</div><p class="quiet">${state.offlineReady ? 'Keep a backup in Files. Device storage can still be cleared.' : 'Includes the clarinet, PDF reading and local image recognition.'}</p></div>${state.offlineReady ? '<button class="text-button" id="offline-check">Check offline download</button>' : button('Download for offline', 'download-offline', false)}</aside>`;
}
function libraryView() {
  const cards = state.lessons.filter(lesson=>!lesson.foundationFamily).map(lesson => `<article class="card lesson-card"><div class="tags"><span class="tag">${esc(lesson.profile?.name || 'Raga to check')}</span>${lesson.nativeArchiveSHA256 ? '<span class="tag source">Native library import</span>' : ''}</div><h3>${esc(stripFootnoteMarkers(lesson.title))}</h3>${state.alignmentIssues?.[lesson.id]?`<p class="quiet">Exercise update needs attention: ${esc(state.alignmentIssues[lesson.id])}. Your saved import remains available.</p>`:''}<p class="quiet">${state.mediaUsage?`${((state.mediaUsage.byLesson?.[lesson.id]??0)/1048576).toFixed(1)} MiB · `:''}${(lesson.phrases ?? []).filter(p => p.activity === 'song').length} song ${(lesson.phrases ?? []).filter(p => p.activity === 'song').length === 1 ? 'choice' : 'choices'} · ${ACTIVITIES.filter(a => (lesson.phrases ?? []).some(p => p.activity === a)).length} activities</p><div class="button-row"><button class="button full" data-open="${esc(lesson.id)}">${lesson.currentActivity ? 'Continue practice' : 'Start practice'}</button><button class="text-button" data-delete="${esc(lesson.id)}" aria-label="Delete ${esc(stripFootnoteMarkers(lesson.title))}">Delete</button></div></article>`).join('');
  return `<main class="shell"><section class="hero"><div class="eyebrow">Your personal practice</div><h1>From your notes<br>to your next practice.</h1><p class="lead">Bring a song, choose its raga, and follow a simple journey: varisais, song, alapana and kalpana swaram.</p><div class="button-row">${button('Import an Apple Note', 'add-notes-bundle')}${button('＋ Add a song', 'add-song', true)}${button('Paste shared PDF', 'paste-shared-pdf', true)}${button('Try a sample journey', 'try-sample', true)}</div></section>${pasteNotationMarkup()}${state.retainedDraft?`<aside class="offline-card"><p class="quiet">You have an unfinished source draft. It is not saved yet; finish before closing this app.</p><button class="button secondary" id="resume-draft">Resume draft</button><button class="text-button" id="discard-draft">Discard unsaved draft</button></aside>`:''}${offlineCard()}<section><div class="section-top"><h2>Your songs</h2>${state.mediaUsage?`<span class="quiet">${(state.mediaUsage.bytes/1048576).toFixed(1)} / 256 MiB</span>`:''}${state.lessons.length ? `<span class="quiet">${state.lessons.length} saved on this device</span>` : ''}</div>${cards ? `<div class="cards">${cards}</div>` : `<div class="card empty"><p>Your library starts with one song.</p><p class="quiet small-spacer">Paste a note, add files, or import your native app backup.</p><button class="text-button" id="import-library">Import an existing library</button></div>`}</section>${state.lessons.some(l=>l.foundationFamily)?`<details><summary>Earlier standalone references</summary><p>Your previously saved references and recordings are retained here.</p>${state.lessons.filter(l=>l.foundationFamily).map(l=>`<button class="text-button" data-open="${esc(l.id)}">${esc(stripFootnoteMarkers(l.title))}</button><span class="quiet">${((state.mediaUsage?.byLesson?.[l.id]??0)/1048576).toFixed(1)} MiB offline</span><button class="text-button" data-delete="${esc(l.id)}" aria-label="Delete ${esc(stripFootnoteMarkers(l.title))}">Delete</button>`).join('')}</details>`:''}<p class="backup-note">Your notes and files stay in this browser’s local library. Imported text and generated studies are drafts; compare them with your source. No lyrics-to-melody transcription.</p></main>`;
}
function foundationControls(lesson,phrase){
 if(!lesson.foundationFamily&&!phrase?.songExercise)return '';
 const density=lesson.foundationDensity??1,rendering=lesson.practiceRendering??'swaras',range=foundationRange(phrase,lesson.settings);
 const rangeNotice=range&&(range.outsidePreference||range.outsideInstrument)?`<p class="quiet">This source spans ${range.low.toFixed(2)}–${range.high.toFixed(2)} Hz.${range.outsidePreference?' It extends outside your selected range.':''}${range.outsideInstrument?' Some pitches exceed the bundled clarinet playback range (100–1400 Hz).':''} Written registers are retained.</p>`:'';
 return `${rangeNotice}<div class="field-grid"><div class="field"><label for="foundation-density">Carnatic speed · note slots per pulse</label><select id="foundation-density">${[1,2,4,8].map((n,i)=>`<option value="${n}" ${density===n?'selected':''}>${['First','Second','Third','Fourth'][i]} speed · ${n} per pulse</option>`).join('')}</select><small>The tala pulse stays steady.</small></div><div class="field"><label for="practice-rendering">Your practice rendering</label><select id="practice-rendering">${[['swaras','Swara syllables'],['a','A-kaaram'],['ee','Ee-kaaram'],['u','U-kaaram']].map(([value,label])=>`<option value="${value}" ${rendering===value?'selected':''}>${label}</option>`).join('')}</select><small>A prompt for your singing; the clarinet supplies the pitch guide.</small></div></div><p class="quiet">${esc(phrase.talaLabel)} · ${esc(phrase.count)} pulses per source cycle${Array.isArray(phrase.sourceGroups)?' · groups '+esc(phrase.sourceGroups.join(' + ')):''}. ${esc(lesson.profile?.name)} pitch variants: ${esc((lesson.profile?.swaras??[]).filter(n=>!['S','P'].includes(n.name)).map(n=>n.name[0].toLowerCase()+' = '+n.name).join(', '))}. Lowercase notes are middle octave; uppercase notes are upper octave; dots mark lower octave; commas sustain a slot; hyphens group phrases.</p><details><summary>Lesson guidance and exercise notation</summary>${phrase.songExercise?`<p>${esc(phrase.adaptationMethod)}</p>${phrase.substitutions?.length?`<p>Template swaras absent from a directional path are substituted: ${esc([...new Set(phrase.substitutions.map(s=>(s.sourceOctave<0?s.sourceSwara+'.':s.sourceOctave>0?s.sourceSwara.toUpperCase():s.sourceSwara)+' → '+foundationNoteLabel({kind:'pitch',name:s.targetSwara,cents:0,octave:s.targetOctave})+' ('+s.targetSwara+', '+s.direction+')'))].join('; '))}.</p>`:''}${phrase.collapses?.length?`<p>${phrase.collapses.length} template movements become repeated pitches in this raga. Compare this draft with your teacher’s pattern.</p>`:''}`:''}${FOUNDATION_GUIDE.map(([title,text])=>`<p><strong>${esc(title)}</strong> — ${esc(text)}</p>`).join('')}<p><strong>${phrase.songExercise?'Generated exercise notation':'Source exercise notation'}</strong></p><pre class="note-preview">${esc(phrase.sourceRows?.join('\n')??'')}</pre>${phrase.songExercise?`<details><summary>Original pattern template</summary>${phrase.templateSourceFlags?.length?`<p>${esc(phrase.templateSourceFlags.map(sourceFlagText).join(' '))}</p>`:''}<p>${esc(phrase.templateSourceCredit)} · ${esc(phrase.templateTitle)}</p><pre class="note-preview">${esc(phrase.templateSourceRows?.join('\n'))}</pre></details>`:''}${phrase.sourceFlags?.length?`<p class="quiet">${esc(phrase.sourceFlags.map(sourceFlagText).join(' '))}</p>`:''}</details>`;
}
// Saved reviewed readings: an edited reading is kept by default (never discarded silently). A saved reading from the current reader is reused only when it records a raga and a song; otherwise the originals are read again.
// v33f: readings saved with a reading base (the unedited composition, including source-role markers) are edited when they differ from that base.
function savedReadingIsEdited(lesson){return savedReadingEdited(lesson);}
function savedReadingIsOlder(lesson){return lesson?.sourceText!=null&&lesson.readingVersion!==READING_PARSER_VERSION;}
// v33f: a reading prepared under different source roles is unchecked unless the user edited it (an edited reading stays checked).
function savedReadingReuseDefault(lesson,currentRoles=lesson?.sourceRoles){if(!lesson||lesson.sourceText==null)return false;if(savedReadingIsEdited(lesson))return true;if(sourceRolesDiffer(lesson.sourceRoles,currentRoles))return false;return lesson.readingVersion===READING_PARSER_VERSION&&Boolean(lesson.profile)&&(lesson.phrases??[]).some(p=>p.activity==='song');}
// I3: a saved reading from an earlier reader version stays visible on the lesson until it is re-read; this notice says so on the lesson itself and offers the re-read in one tap. Edited text is retained in History when the re-read is saved.
function olderReadingNoticeMarkup(lesson){
  if(!savedReadingIsOlder(lesson))return '';
  const edited=savedReadingIsEdited(lesson);
  return `<aside class="card small-spacer" role="status" id="older-reading-notice"><p>This song's reading was made by an earlier reader version, so its tiers and source choices may be out of date. ${edited?'Your edits are kept: the current text is saved under History when you save the re-read.':'It has no edits, so re-reading replaces it.'}</p><button class="button secondary" id="reread-older-reading" type="button">Re-read from originals</button></aside>`;
}
const QUICK_START_NOTICE = { on: 'Quick start is on: attached PDFs and images are not read for music, text files are only compared with the note text (files over 16 MiB are not compared), and only the note text is used. Uncheck the box to read them when you prepare the song.', off: 'Attached PDFs, images and text files will be read when you prepare the song.' };
function notesBundleView() {
  return `<main class="shell"><button class="text-button" id="back-library">← Your songs</button><section class="hero"><div class="eyebrow">Bring the whole note</div><h1>Your note and attachments, together.</h1><p class="lead">Import an exported Apple Note with its text, PDFs, images and recordings. Start from the note text, then read attached notation when you need it.</p></section><section class="card"><label class="quiet"><input style="width:auto;min-height:auto;margin-right:7px" type="checkbox" id="quick-note-start">Quick start from note text</label><p class="quiet small-spacer" id="quick-start-notice" role="status">${QUICK_START_NOTICE.off}</p><p class="quiet small-spacer">Selected attachments are kept offline. Notation reading is deferred while quick start is on.</p><p class="quiet small-spacer">Notation extraction supports PDF, image and plain-text files: up to ${EXTRACTION_LIMITS.files} files, ${formatBytes(EXTRACTION_LIMITS.fileBytes)} per file and ${formatBytes(EXTRACTION_LIMITS.batchBytes)} total per preparation, within page and text limits. Audio is retained for listening. Review skipped or partial readings.</p>${filesInput('notes-package','Choose exported note ZIP','.zip')}${noteErrorPanel()}<p id="notes-package-progress" class="quiet small-spacer" role="status"></p><button class="button secondary small-spacer" id="cancel-note-read" hidden>Cancel reading</button><details><summary>Export from Apple Notes once</summary><ol><li>In Notes, use Share → <strong>Export as Markdown</strong>.</li><li>Save the exported folder in Files. Keep its Markdown file and <strong>Attachments</strong> folder together.</li><li>In Files, press and hold that folder and choose <strong>Compress</strong>.</li><li>Choose the resulting ZIP here.</li></ol><p>If the export is already a ZIP, choose it directly. Sharing the entire note to the PDF-only shortcut does not provide this complete package.</p></details><p class="backup-note">You choose which originals stay offline. Other originals remain in your independent Files archive; this app does not upload them. Keep the exported folder as an independent original. The picked ZIP can be up to ${NOTE_LIMIT_TEXT.zipCeiling}, and the files inside it can add up to ${NOTE_LIMIT_TEXT.extractedTotal} when unpacked. Each source file can be up to ${NOTE_LIMIT_TEXT.perFile}. The offline library holds up to ${NOTE_LIMIT_TEXT.libraryQuota} of source media; choosing fewer offline copies does not reduce the ZIP limits. Large-note operation still needs verification on your iPhone.</p></section></main>`;
}
// Inline alert under the picker (role=alert). Cleared by a new pick, Dismiss, or navigation.
function noteErrorPanel(){
  const e=state.noteError;if(!e)return '';
  return noteErrorMarkup(e);
}
function clearNoteError(){state.noteError=null;const stale=document.querySelector('#notes-package-error');if(stale&&typeof stale.remove==='function')stale.remove();}
function showNoteError(error,fallbackAction){
  if(state.view!=='notesBundle')return;
  const failure=noteFailure(error,fallbackAction);if(failure.cancelled)return;
  if(['zip-limit-file','zip-limit-total'].includes(failure.code)||/source-storage size/.test(failure.problem))failure.problem+=NOTE_LIMIT_NOTICE;
  state.noteError=failure;render();
  const panel=document.querySelector('#notes-package-error');
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches??false;
  if(panel&&typeof panel.scrollIntoView==='function')panel.scrollIntoView({block:'center',behavior:reduced?'auto':'smooth'});
  if(panel&&typeof panel.focus==='function')panel.focus({preventScroll:true});
}
// Reads the picked ZIP without busy-locking the screen, so Back to your songs stays available. Cancel, a new pick or leaving the screen ends the import in either phase.
async function startNoteImport(file) {
  clearNoteError();
  // Draft conflicts keep the toast path (#notice), as before the inline alert existed.
  if (state.retainedDraft) return toast(DRAFT_CONFLICT_MESSAGE, true);
  const quickStart=document.querySelector('#quick-note-start')?.checked??false;
  const status=document.querySelector('#notes-package-progress'), cancel=document.querySelector('#cancel-note-read');
  if (status) status.textContent='Reading the note…';
  if (cancel) { cancel.hidden=false; cancel.disabled=false; }
  const result=await noteImports.run(file,{
    onProgress:progress=>{if(status&&state.view==='notesBundle')status.textContent=noteProgressText(progress);},
    isOnScreen:()=>state.view==='notesBundle',
    analyze:async bundle=>{
      const noteImportOrigin=await createNoteImportOrigin(bundle);
      const duplicate=await findExistingNote(bundle,await state.store.listLessons(),id=>state.store.getFiles(id));
      return {noteImportOrigin,duplicate};
    },
  });
  if (!noteImports.busy()) { if (cancel) cancel.hidden=true; if (status) status.textContent=''; }
  if (result.status==='stale') return;
  if (result.status==='failed') return showNoteError(result.error);
  const {bundle,analysis}=result;
  bundle.noteImportOrigin=analysis.noteImportOrigin;
  const duplicate=analysis.duplicate;
  const skipCount=(bundle.skippedAttachments??[]).length;const skipNote=skipCount?` This ZIP has ${skipCount} attachment${skipCount===1?'':'s'} not kept offline; the selection screen lists ${skipCount===1?'it':'them'} if you do not open the existing import.`:'';
  if(duplicate&&confirm(`This note is already imported as “${stripFootnoteMarkers(duplicate.title)}”. Open the existing import instead of storing another copy? Your saved recordings and practice settings will be kept.${skipNote}`)){state.noteImport=null;await openLesson(duplicate.id);return;}
  state.noteImport={bundle,archive:file,quickStart,selectedIndexes:bundle.files.map((_,i)=>i),archiveKept:false};state.view='noteSelection';render();
}

// Lists each attachment left out of the import (over the per-file limit, over the unpacked budget, or bloated for its declared size). Names are escaped. Other attachments are skipped one at a time; the note itself can still be refused by other import checks.
function skippedNoteView(skipped){
 return (skipped??[]).map(s=>`<div class="card" data-skipped-attachment><p><strong>${NOTE_SKIP_TEXT.headings[s.reason]??'Skipped'}: ${esc(s.name)} — ${(s.sizeBytes/1048576).toFixed(1)} MiB</strong></p><p class="quiet">${esc(s.reason==='total'?NOTE_SKIP_TEXT.total:s.reason==='damaged'?NOTE_SKIP_TEXT.damaged:NOTE_SKIP_TEXT.perFile)}${s.reason==='damaged'?'':' '+esc(NOTE_SKIP_TEXT.action)}</p></div>`).join('');
}
// One sentence naming the attachments not kept offline (count and names). Used by the save notice, the preview and the lesson screen.
function skippedCountIn(lessons){return (lessons??[]).reduce((n,l)=>n+(Array.isArray(l?.skippedAttachments)?l.skippedAttachments.length:0),0);}
function skippedSentence(list){const n=list.length;return `${n} attachment${n===1?' was':'s were'} not kept offline: ${list.map(s=>s.name).join(', ')}.`;}
// Selection-screen notice for every attachment that will not be kept offline (omitted or skipped); empty when all are kept.
function unkeptText(list){return list.length?skippedSentence(list):'';}
// Acknowledgement error for attachments not kept offline. Manual omissions only keep the pinned sentence; automatic skips name the attachments; both states add a separate sentence for the skipped ones.
function unkeptAcknowledgementMessage(unkept){
 const manual=unkept.filter(u=>u.origin==='omitted'),skipped=unkept.filter(u=>u.origin!=='omitted');
 const keep='Keep the complete original ZIP in Files or iCloud Drive, then confirm that copy';
 if(manual.length&&!skipped.length)return 'Keep the complete original ZIP in Files or iCloud Drive, then confirm that copy before omitting attachments.';
 if(!manual.length)return `${keep} before continuing without ${skipped.length} attachment${skipped.length===1?'':'s'} not kept offline: ${skipped.map(u=>u.name).join(', ')}.`;
 return `${keep} before omitting attachments. The attachments skipped automatically also need that copy: ${skipped.map(u=>u.name).join(', ')}.`;
}
// Notice block for the preview and lesson screens. Names are escaped before insertion.
function skippedNoticeMarkup(list){return list?.length?`<div class="card" data-skipped-notice><p><strong>${esc(skippedSentence(list))}</strong></p><p class="quiet">Keep the complete original ZIP in Files or iCloud Drive to keep these originals.</p></div>`:'';}

function noteSelectionView(){
 const n=state.noteImport,selected=new Set(n.selectedIndexes??n.bundle.files.map((_,i)=>i));return `<main class="shell"><button class="text-button" id="back-library">← Your songs</button><h1>Choose what stays offline</h1><p>Keep the complete original ZIP in iCloud Drive or another Files location. The app keeps only the attachments you select; other originals can be loaded from that ZIP later.</p><p class="quiet">iCloud location and sync are controlled by Files. This app cannot verify iCloud upload or fetch files silently.</p><section class="card">${n.bundle.files.map((f,i)=>`<label class="source-file"><input style="width:auto" type="checkbox" data-offline-choice="${i}" ${selected.has(i)?'checked':''}><span>${esc(f.name)} · ${bytes(f.size)}</span></label>`).join('')}${skippedNoteView(n.bundle.skippedAttachments)}<p class="quiet" id="note-unkept">${esc(unkeptText(unkeptAttachments(n.bundle.files,[...selected],n.bundle.skippedAttachments)))}</p><p id="note-selection-bytes"></p><button class="button secondary" id="save-original-archive">Save original ZIP to Files</button><label class="quiet spacer"><input style="width:auto" type="checkbox" id="archive-kept" ${n.archiveKept?'checked':''}>I have kept the complete original ZIP in Files or iCloud Drive.</label><p class="quiet">Leave all selected to keep every original that the app can store offline. Omitted and skipped attachments are listed as unavailable offline; your backup will contain their descriptions, not their bytes.</p><label class="quiet"><input style="width:auto;min-height:auto;margin-right:7px" type="checkbox" id="selection-quick-start"${n.quickStart?' checked':''}>Quick start from note text</label><p id="quick-start-notation-notice" class="notice" role="status"></p><button class="button" id="start-note-practice">Continue with selected files</button></section></main>`;
}
function captureNoteSelection(){
 const n=state.noteImport;if(!n)return;
 const choices=[...root.querySelectorAll('[data-offline-choice]')];
 if(choices.length)n.selectedIndexes=choices.filter(e=>e.checked).map(e=>Number(e.dataset.offlineChoice));
 const archiveKept=root.querySelector('#archive-kept');if(archiveKept)n.archiveKept=archiveKept.checked;
}
function selectedNoteFiles(){captureNoteSelection();return [...(state.noteImport?.selectedIndexes??[])];}
function updateSelectionSize(){const n=state.noteImport,selected=selectedNoteFiles(),size=selected.reduce((sum,i)=>sum+n.bundle.files[i].size,0);document.querySelector('#note-unkept').textContent=unkeptText(unkeptAttachments(n.bundle.files,selected,n.bundle.skippedAttachments));document.querySelector('#note-selection-bytes').textContent=`${(size/1048576).toFixed(1)} MiB selected for offline use`;updateQuickStartNotice();}
// Counts the selected PDF/image attachments that Quick start would leave unread (the same files startSelectedNote passes to preparation).
function updateQuickStartNotice(){const n=state.noteImport,el=document.querySelector('#quick-start-notation-notice');if(!n||!el)return;const count=selectedNoteFiles().filter(i=>isNotationAttachment(n.bundle.files[i]?.name)).length;el.textContent=quickStartNotationNotice(count,n.quickStart);}
async function startSelectedNote(){
 let n=state.noteImport;const selectedIndexes=selectedNoteFiles(),selected=new Set(selectedIndexes);const unkept=unkeptAttachments(n.bundle.files,selectedIndexes,n.bundle.skippedAttachments);let omitted=unkept.filter(u=>u.origin==='omitted').map(u=>u.file);
 // One list covers manual omissions and automatically skipped attachments; both need the same archive acknowledgement and name the attachments.
 if(unkept.length&&!n.archiveKept)throw new Error(unkeptAcknowledgementMessage(unkept));
  if(n.bundle.files.length>STORAGE_LIMITS.filesPerBatch)throw new Error(`Choose a note with at most ${STORAGE_LIMITS.filesPerBatch} source files in one import. Nothing was imported.`);
 const files=n.bundle.files.filter((f,i)=>selected.has(i)),size=files.reduce((sum,f)=>sum+f.size,0),usage=await state.store.mediaUsage();
 if(usage.bytes+size>usage.limit)throw new Error(`Library: ${(usage.bytes/1048576).toFixed(1)} MiB used of ${NOTE_LIMIT_TEXT.libraryQuota}. This selection needs ${(size/1048576).toFixed(1)} MiB; only ${((usage.limit-usage.bytes)/1048576).toFixed(1)} MiB is free. Nothing was imported. Uncheck large attachments to keep them in your Files archive, or delete an unneeded import.`);
 const external=[];for(const f of omitted)external.push({offline:false,originalName:f.name,originalNames:f.originalNames??[f.name],type:f.type,bytes:f.size,sha256:await sha256(f),sourceRelativePath:f.sourceRelativePath,externalLocation:'User reports retaining the original archive in Files; provider location unverified'});
 const originalText=n.bundle.originalText,quickStart=n.quickStart;startImport(false,null,{...n.bundle,files});state.draft.externalSources=external;state.noteImport=null;n=null;omitted=null;
 root.querySelectorAll('input,textarea,select').forEach(e=>e.disabled=true);
 try{if(quickStart){await collapseDraftForPrepare();await prepareSources(originalText,null,{deferAttachments:true});}else await startPreparation();}
 finally{if(state.view==='import')root.querySelectorAll('input,textarea,select').forEach(e=>e.disabled=false);}
}

function sharedPDFView() {
  return `<main class="shell"><button class="text-button" id="back-library">← Your songs</button><section class="hero"><h1>Bring a PDF from Notes.</h1><p class="lead">In Notes, open the PDF attachment and share it to your Raga PDF shortcut. Return here and paste it.</p></section><section class="card"><button class="button" id="read-shared-pdf">Paste shared PDF</button><p class="quiet small-spacer">The PDF is read locally. Your browser may ask permission to paste.</p><details><summary>Set up the free Apple Shortcut once</summary><ol><li>In Shortcuts, create a shortcut named <strong>Raga PDF</strong>.</li><li>Enable <strong>Show in Share Sheet</strong>; accept PDFs.</li><li>Add <strong>Base64 Encode</strong> with <strong>Shortcut Input</strong>, set to Encode.</li><li>Add <strong>Copy to Clipboard</strong> using the encoded result. Enable <strong>Local Only</strong> if offered.</li></ol><p>Share the attachment itself: sharing the whole note may omit its PDFs. The shortcut copies one PDF; repeat for additional PDFs. No upload is required.</p></details><details><summary>Paste manually if clipboard permission is unavailable</summary><label for="shared-pdf-text">Encoded PDF from the shortcut</label><textarea id="shared-pdf-text" maxlength="${MAX_SHARED_PDF_TEXT}" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea><button class="button secondary" id="use-shared-pdf">Use pasted PDF</button></details><p class="backup-note">Up to 16 MiB per PDF. The clipboard may sync to your other Apple devices unless Local Only is enabled. Source text outside the attachment is not included. iPhone share-sheet and clipboard operation still need device verification.</p></section></main>`;
}
function receiveSharedPDF(text) {
  const file=decodeSharedPDF(text);
  if(state.retainedDraft)throw new Error('Finish or discard your unfinished source draft before importing a shared PDF.');
  startImport(false, file);state.sharedPDFText='';
  toast('PDF received locally. Give it a song title, then prepare and review the reading.');
}
async function readSharedPDF() {
  if(!navigator.clipboard?.readText){stopForNavigation();state.view='sharedPDF';render();throw new Error('Clipboard reading is unavailable. Expand Paste manually and paste the shortcut result there.');}
  let text;
  try{text=await navigator.clipboard.readText();}catch{stopForNavigation();state.view='sharedPDF';render();throw new Error('Paste permission was not granted. Expand Paste manually and paste the shortcut result there.');}
  try{receiveSharedPDF(text);}catch(error){if(state.view==='library'){stopForNavigation();state.view='sharedPDF';render();}throw error;}
}
// v33g: Prepare-screen source roles. A new draft File has no checksum until preparation, so it gets a session key here; prepareSources maps
// it to its sha256. Saved originals are keyed by their sha256 already. Only the choices made here are stored; 'auto' is never stored.
const draftFileRoleKeys = new WeakMap();
const draftFileByKey = new Map();
function draftFileRoleKey(file) { let key = draftFileRoleKeys.get(file); if (!key) { key = 'file:' + crypto.randomUUID(); draftFileRoleKeys.set(file, key); draftFileByKey.set(key, file); } return key; }
// T1: draft Use-for choices survive a reload. Only a SHA-256 of the file bytes (or of the note text) and the chosen role are kept in localStorage: no names or text.
const DRAFT_ROLE_STORE_KEY = 'neutral.draftRoles.v1';
function draftRoleStore() { try { const v = JSON.parse(localStorage.getItem(DRAFT_ROLE_STORE_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } }
function rememberDraftRole(digest, role) {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || !SOURCE_ROLES.includes(role)) return;
  try { const store = draftRoleStore(); if (role === 'auto') delete store[digest]; else store[digest] = role; const keys = Object.keys(store); while (keys.length > 200) delete store[keys.shift()]; localStorage.setItem(DRAFT_ROLE_STORE_KEY, JSON.stringify(store)); } catch {}
}
function storedDraftRole(digest) { const role = typeof digest === 'string' ? draftRoleStore()[digest] : undefined; return SOURCE_ROLES.includes(role) && role !== 'auto' ? role : null; }
async function rememberRoleChoice(key, role) {
  try {
    if (key === 'note') { rememberDraftRole(await sha256(new Blob([state.draft?.originalText ?? ''])), role); return; }
    if (/^[a-f0-9]{64}$/.test(key)) { rememberDraftRole(key, role); return; }
    const file = draftFileByKey.get(key); if (file) rememberDraftRole(await draftFileDigest(file), role);
  } catch {}
}
async function restoreStoredDraftRoles(files) {
  const d = state.draft; if (!d) return; d.roleChoices ??= {}; let changed = false;
  for (const f of files) { const key = draftFileRoleKey(f); if (d.roleChoices[key]) continue; const role = storedDraftRole(await draftFileDigest(f)); if (role && state.draft === d && !d.roleChoices[key] && !d.roleTouched?.has(key)) { d.roleChoices[key] = role; changed = true; } }
  if (changed) refreshSourceViews();
}
async function restoreStoredNoteRole() {
  const d = state.draft; if (!d || d.roleChoices?.note) return;
  const role = storedDraftRole(await sha256(new Blob([d.originalText ?? ''])));
  if (role && state.draft === d && !d.roleChoices?.note && !d.roleTouched?.has('note')) { d.roleChoices ??= {}; d.roleChoices.note = role; refreshSourceViews(); }
}
// Q1: identical bytes take one Use-for row. Digests are cached per draft file; an unreadable file is kept, not dropped.
const draftFileDigests = new WeakMap();
async function draftFileDigest(file) {
  if (typeof file.sha256 === 'string') return file.sha256;
  if (draftFileDigests.has(file)) return draftFileDigests.get(file);
  let value = null;
  try { value = await sha256(file instanceof Blob ? file : file.blob); } catch { value = null; }
  if (value != null) draftFileDigests.set(file, value);
  return value;
}
// Collapses same-content draft files (see js/same-content.js). Returns the notices for the toast.
async function collapseDuplicateDraftFiles() {
  const d = state.draft;
  if (!d || !Array.isArray(d.files)) return [];
  d.roleChoices ??= {};
  await restoreStoredDraftRoles(d.files);
  const savedRows = d.existing ? (state.files ?? []).filter(f => {
    const name = String(f.originalName ?? f.name ?? '');
    return f.sha256 && f.offline !== false && f.role !== 'personalTake' && (SOURCE_ROLE_NOTATION_FILE.test(name) || SOURCE_ROLE_MEDIA_FILE.test(name));
  }).map(f => ({ sha256: f.sha256, name: f.originalName ?? f.name })) : [];
  d.sameContentNotes ??= {};
  const { files, notices } = await collapseSameContent({ files: d.files, roleChoices: d.roleChoices, touched: (d.roleTouched ??= new Set()), savedRows, digest: draftFileDigest, keyOf: draftFileRoleKey, notes: d.sameContentNotes });
  d.files = files;
  return notices;
}
function sameContentMessage(notices) { return notices.map(n => `${n.dropped}: same content as ${n.kept} — one copy kept.${n.roleNote}`).join(' '); }
// Entry-point call (not inside prepareSources, so the evaluated prepareSources copies in the harnesses stay unchanged).
async function collapseDraftForPrepare() { const notices = await collapseDuplicateDraftFiles(); if (notices.length) toast(sameContentMessage(notices)); }
const SOURCE_ROLE_NOTATION_FILE = /\.(?:pdf|png|jpe?g|webp|heic|gif|avif|txt|text|md)$/i;
// O1: image files that are notation sources only when the user explicitly assigns them Song.
const SOURCE_ROLE_IMAGE_FILE = /\.(?:png|jpe?g|webp|heic|gif|avif)$/i;
// v34: audio and video take a role (Auto follows the filename) but are never read as notation.
const SOURCE_ROLE_MEDIA_FILE = /\.(?:wav|caf|m4a|mp3|aac|ogg|webm|mp4)$/i;
const SOURCE_ROLE_SHORT = { song: 'Song', kalpana: 'Kalpana swaram', alapana: 'Alapana', varisai: 'Varisais / Scale only', reference: 'Reference only' };
// Sources that take a role: the note, and each attached PDF, image or text file kept in the app. Audio stays a recording and takes no role.
function sourceRoleRows() {
  const rows = [{ key: 'note', name: 'Note text', kind: 'note' }];
  if (state.draft.existing) for (const f of state.files ?? []) {
    const name = String(f.originalName ?? f.name ?? '');
    if (f.offline === false || f.role === 'personalTake' || !f.sha256 || !(SOURCE_ROLE_NOTATION_FILE.test(name) || SOURCE_ROLE_MEDIA_FILE.test(name))) continue;
    rows.push({ key: f.sha256, name, kind: 'attachment' });
  }
  for (const f of state.draft.files ?? []) {
    const name = String(f.name ?? '');
    if (f.role === 'personalTake' || !(SOURCE_ROLE_NOTATION_FILE.test(name) || SOURCE_ROLE_MEDIA_FILE.test(name))) continue;
    rows.push({ key: draftFileRoleKey(f), name, kind: 'attachment' });
  }
  return rows;
}
// One labelled 'Use for' select per source. The Auto hint shows the role resolveSourceRoles gives the source when the choice is Auto.
// v33l: the file list and the Use for selectors are both derived from the draft files, so an add or remove refreshes both.
function refreshSourceViews() {
  const chosen = document.querySelector('#chosen-files');
  if (chosen) chosen.innerHTML = draftFilesView();
  const section = document.querySelector('#source-roles-section');
  const markup = sourceRolesMarkup();
  if (section) section.outerHTML = markup;
  else if (markup && chosen) chosen.insertAdjacentHTML('afterend', markup);
}
// v35: the sub-label always names the effective role: "Selected → <role>" for an explicit choice, "Auto → <role>" otherwise.
function sourceRoleHintText(chosen, autoRole) { return chosen ? `Selected → ${SOURCE_ROLE_SHORT[chosen]}` : `Auto → ${SOURCE_ROLE_SHORT[autoRole] ?? 'Song'}`; }
// v35: updates every sub-label in place from the current selects. No markup is rebuilt, so the open picker, focus and other files stay as they are.
function updateSourceRoleHints() {
  const rows = sourceRoleRows();
  const sources = rows.map(r => ({ id: r.key, name: r.name, kind: r.kind, ...(r.kind === 'note' ? { hasNotation: hasSongNotation(state.draft.originalText ?? '') } : {}) }));
  const choices = state.draft.roleChoices ?? {};
  const { roleBySource } = resolveSourceRoles(sources, choices);
  for (const select of document.querySelectorAll('#source-roles select[data-source-role]')) {
    const chosen = SOURCE_ROLES.includes(select.value) && select.value !== 'auto' ? select.value : null;
    const hint = document.getElementById(`${select.id}-hint`);
    if (hint) hint.textContent = sourceRoleHintText(chosen, roleBySource[select.dataset.sourceRole]);
  }
}
function sourceRolesMarkup() {
  const rows = sourceRoleRows();
  if (!rows.length) return '';
  const choices = state.draft.roleChoices ?? {};
  const sources = rows.map(r => ({ id: r.key, name: r.name, kind: r.kind, ...(r.kind === 'note' ? { hasNotation: hasSongNotation(state.draft.originalText ?? '') } : {}) }));
  const { roleBySource } = resolveSourceRoles(sources, choices);
  const items = rows.map((r, i) => {
    const chosen = SOURCE_ROLES.includes(choices[r.key]) && choices[r.key] !== 'auto' ? choices[r.key] : null;
    const id = `source-role-${i}`;
    const hint = `<small class="source-role-hint" id="${id}-hint">${esc(sourceRoleHintText(chosen, roleBySource[r.key]))}</small>`;
    const options = SOURCE_ROLES.map(role => `<option value="${role}"${(chosen ?? 'auto') === role ? ' selected' : ''}>${esc(SOURCE_ROLE_LABELS[role])}</option>`).join('');
    const same = (state.draft.sameContentNotes ?? {})[r.key];
    const sameNote = same?.length ? `<small class="same-content-note" id="${id}-same">Same content as ${esc(same.join(', '))} — one copy kept.</small>` : '';
    return `<div class="source-role-row"><div class="source-role-name">${esc(r.name)}</div><div class="field"><label for="${id}">Use for</label><select id="${id}" data-source-role="${esc(r.key)}" aria-describedby="${id}-hint${sameNote ? ` ${id}-same` : ''}">${options}</select>${hint}${sameNote}</div></div>`;
  }).join('');
  return `<details class="source-roles" id="source-roles-section" open><summary>Original note and files</summary><div id="source-roles" class="source-roles-list"><p class="quiet">Choose what each source is used for. Changes apply when you prepare.</p>${items}</div></details>`;
}
// v34: Song-tab source line with a one-tap Song source select and the Change control. The select lists the note (when it carries song notation) and each kept notation file; it shows lesson.songSource.
function songSourceCandidates(lesson) {
  const out = [];
  if (hasSongNotation(lesson?.originalText ?? '')) out.push({ id: 'note', label: 'Note text' });
  for (const f of state.files ?? []) {
    const name = String(f.originalName ?? f.name ?? '');
    if (f.offline === false || f.role === 'personalTake' || !f.sha256 || !SOURCE_ROLE_NOTATION_FILE.test(name)) continue;
    // O1: an image is a Song-source candidate only when the user explicitly assigned it Song; Auto never makes an image a Song source.
    if (SOURCE_ROLE_IMAGE_FILE.test(name) && lesson?.sourceRoles?.[f.sha256] !== 'song') continue;
    if (!out.some(c => c.id === f.sha256)) out.push({ id: f.sha256, label: name });
  }
  return out;
}
// v34: a stored 'display' without the explicit flag is a v33 default and migrates to 'auto'; explicit choices and stored 'twelve' are kept.
function storedLowercaseMode(lesson) {
  const mode = ['auto', 'display', 'twelve'].includes(lesson?.lowercaseMode) ? lesson.lowercaseMode : 'auto';
  return mode === 'display' && lesson?.lowercaseExplicit !== true ? 'auto' : mode;
}
function songSourceMarkup(lesson) {
  const source = lesson?.songSource;
  const hasSource = Boolean(source && typeof source.label === 'string');
  const caption = hasSource ? `Song source: ${esc(source.label)} (${source.reason === 'user' ? 'you chose' : 'auto'})` : 'Song source: not recorded yet. Prepare the sources to record it.';
  const candidates = songSourceCandidates(lesson);
  if (hasSource && !candidates.some(c => c.id === source.id)) candidates.unshift({ id: source.id, label: source.label });
  const select = candidates.length ? `<div class="field"><label for="song-source-select">Song source</label><select id="song-source-select">${candidates.map(c => `<option value="${esc(c.id)}"${hasSource && source.id === c.id ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}</select></div>` : '';
  return `<section class="song-source" aria-label="Song source"><p class="quiet" id="song-source-label">${caption}</p>${select}<button class="button secondary small" id="change-sources" type="button">Change sources / roles</button></section>`;
}
// v34: one-tap Song source switch. The chosen source gets an explicit Song role, the reading is rebuilt from the originals, and the result is saved.
// An edited reading is kept under Earlier preparations by the save path (prepareHistoryRetention), after confirmation.
async function changeSongSource(id) {
  const lesson = state.lesson;
  if (!lesson || !id || lesson.songSource?.id === id) { render(); return; }
  if (savedReadingIsEdited(lesson) && !confirm('Switching the Song source rebuilds the song reading from your originals. Your edited reading is kept under Earlier preparations when the new reading is saved. Continue?')) { render(); return; }
  // The draft is built directly (not from the import form), so captureDraft does not read stale role selects.
  state.draft = { title: lesson.title, originalText: lesson.originalText ?? '', ragaName: '', reviewText: null, reviewExtraction: null, files: [], existing: true, lessonID: lesson.id, useOCR: true, roleChoices: { ...(lesson.sourceRoles ?? {}), [id]: 'song' }, lowercaseMode: storedLowercaseMode(lesson), lowercaseExplicit: lesson.lowercaseExplicit === true };
  await prepareSourcesAndStopOCR(null);
  state.draft.reviewText = sourceRoleLayoutOf(state.preview.sourceText).text;
  await savePrepared();
}
function draftFilesView(){return state.draft.files.map((f,i)=>`<div class="source-file"><span>${esc(f.name)} (${bytes(f.size)})</span><button class="text-button" type="button" data-remove-draft-file="${i}">Remove from draft</button></div>`).join('');}
function importView() {
  const draft = state.draft;
  const raga = draft.ragaName || '';
  return `<main class="shell"><button class="text-button" id="cancel-import">← Your songs</button><section class="hero"><div class="eyebrow">1 · Bring your sources</div><h1>${draft.existing ? 'Prepare your song' : 'Add a song'}</h1><p class="lead">Paste the Apple Notes text, then add its PDFs or images from Files. Recordings are retained for source listening.</p></section><div class="card"><form id="source-form"><div class="field"><label for="song-title">Song title</label><input id="song-title" name="title" maxlength="500" value="${esc(draft.title)}" required autocomplete="off" placeholder="The song you want to practise"></div><div class="field"><label for="note-text">Your note</label><textarea class="note-input" id="note-text" name="text" placeholder="Raga: Mohanam&#10;Song:&#10;S R2 G3 P D2 S'">
${esc(draft.originalText)}</textarea><small>Uppercase swaras; apostrophe for upper register, dot for lower. Unmarked notes use a provisional one-beat duration.</small></div>${filesInput('source-files', '＋ Add PDFs, images or recordings from Files', '.pdf,.png,.jpg,.jpeg,.webp,.heic,.txt,.text,.md,.wav,.m4a,.mp3,.aac,.ogg,.mp4', true)}<div id="chosen-files" class="source-summary">${draft.files.length ? draftFilesView() : `Files are copied into your local library; originals stay untouched. Configured limits are ${formatBytes(STORAGE_LIMITS.fileBytes)} per source file and ${formatBytes(STORAGE_LIMITS.batchBytes)} of source media per library. Maximum-size mobile operation remains unqualified.`}</div>${sourceRolesMarkup()}<div class="field"><label for="raga-name">Raga (optional)</label><input id="raga-name" name="raga" list="raga-list" value="${esc(raga)}" placeholder="Use the raga declared in your note" autocomplete="off"><datalist id="raga-list">${state.catalog.map(p => `<option value="${esc(p.name)}"></option>`).join('')}</datalist><small>Leave blank to use the note’s raga or explicit declared paths. A scale outline does not establish authentic gamakas.</small></div><div class="field"><label for="lowercase-mode">Lowercase swara letters</label><select id="lowercase-mode" name="lowercaseMode"><option value="auto"${(state.draft.lowercaseMode ?? 'auto') === 'auto' ? ' selected' : ''}>Play when the raga resolves (default)</option><option value="display"${state.draft.lowercaseMode === 'display' ? ' selected' : ''}>Show only (no pitch)</option><option value="twelve"${state.draft.lowercaseMode === 'twelve' ? ' selected' : ''}>Play as letters</option></select><small>Applies to this song when you prepare. Lowercase letters play through the raga profile when it resolves; otherwise they stay display-only unless you choose Play as letters.</small></div>${notationOptionsMarkup(normalizeNotationOptions(draft), draftDialectReport(draft), state.preview?.sourceText === draft.originalText ? (state.preview?.octaveFlow ?? null) : null)}${draft.existing&&state.lesson.sourceText!=null&&(savedReadingIsEdited(state.lesson)||!savedReadingIsOlder(state.lesson))?`<label class="quiet"><input style="width:auto;min-height:auto;margin-right:7px" type="checkbox" id="reuse-reading" ${draft.reviewText!=null?'checked':''}>Use the saved reviewed reading; the saved extraction is reused instead of extracting the originals again.</label>${savedReadingIsOlder(state.lesson)?'<p class="quiet small-spacer" id="reading-version-note">This saved reading was made by an older reader version. Unchecked, the originals are read again with the current reader; check the box to keep the saved reading and its edits.</p>':''}`:''}<label class="quiet"><input style="width:auto;min-height:auto;margin-right:7px" type="checkbox" id="use-ocr" ${draft.useOCR !== false ? 'checked' : ''}>Read scanned pages and images locally (English/transliterated text)</label><p class="quiet small-spacer">Notation extraction supports PDF, image and plain-text files: up to ${EXTRACTION_LIMITS.files} files, ${formatBytes(EXTRACTION_LIMITS.fileBytes)} per file and ${formatBytes(EXTRACTION_LIMITS.batchBytes)} total per preparation, within page and text limits. Audio is retained for listening. Review skipped or partial readings.</p><div class="button-row">${button('Prepare all activities', 'prepare-source', false, 'type="submit"')}${button('Cancel preparation','cancel-preparation',true,'type="button" hidden disabled')}</div><p class="quiet small-spacer" id="prepare-progress" role="status"></p></form></div><p class="backup-note">Unreadable or ambiguous notation stays a review item. Nothing is guessed from the title or lyrics.</p></main>`;
}
// Raga-not-set state: neutral status, not the amber review list. A suggestion is shown only when one catalog raga has the note's ascending label (octave marks included).
function ragaSuggestionFor(lesson) {
  return ragaSuggestionFromLines([lesson?.title ?? '', ...sourceLines(lesson?.originalText)], state.catalog);
}
function ragaStatusMarkup(lesson) {
  if (!splitRagaIssues(lesson?.exerciseIssues).noRaga) return '';
  const suggestion = ragaSuggestionFor(lesson);
  return `<section class="raga-status" role="status"><p><strong>Raga not set</strong></p><p class="quiet">${esc(NO_RAGA_PLAIN)}</p>${suggestion ? `<p class="quiet">The ascending path in your note matches ${esc(suggestion)}. Use it?</p><button class="button secondary" id="use-raga-suggestion">Use ${esc(suggestion)}</button>` : ''}<button class="button" id="set-raga">Set raga</button></section>`;
}
function issueBlock(issues, heading = 'Check before relying on these drafts', open = false) {
  // Grouped view (js/issue-groups.js): one visible action per file or kind. Grouped lines are kept in "Show details"; verbatim lines are shown as they are.
  // The heading argument is kept for callers; the header is computed from the number of actions.
  const grouped = groupIssues(issues.map(item => (typeof item === 'string' ? stripFootnoteMarkers(item) : item)));
  if (!grouped.total) return '';
  const notes = grouped.notes.length
    ? `<details class="issue-notes"><summary>Notes (${grouped.notes.length})</summary><ul>${grouped.notes.map(group => `<li>${esc(group.text)}</li>`).join('')}</ul></details>`
    : '';
  if (!grouped.actions.length) return notes;
  const rawText = item => stripFootnoteMarkers(typeof item === 'string' ? item : JSON.stringify(item));
  const actionItems = grouped.actions.map(group => {
    // A single line is shown verbatim as its own bullet (no rewritten wording, no disclosure). Grouped lines keep the category action text, with every line in "Show details".
    const plan = bulletPlan(group);
    if (!plan.details) return `<li class="issue-action" data-issue-kind="${esc(group.kind)}" data-issue-count="${group.count}">${esc(rawText(plan.text))}</li>`;
    return `<li class="issue-action" data-issue-kind="${esc(group.kind)}" data-issue-count="${group.count}">${esc(rawText(group.text))}<details class="issue-raw"><summary>Show details (${group.count})</summary><div class="issue-raw-items">${group.items.map(item => `<p>${esc(rawText(item))}</p>`).join('')}</div></details></li>`;
  }).join('');
  return `<details class="issues"${open ? ' open' : ''}><summary>${esc(headerText(grouped))}</summary><ul>${actionItems}</ul></details>${notes}`;
}
function previewView() {
  const result = state.preview;
  // The header never says originals are retained while some attachments were skipped; the notice below names them.
  const skippedNow=state.draft.bundleSkipped??(state.draft.existing?state.lesson?.skippedAttachments:null)??[];
  return `<main class="shell"><button class="text-button" id="back-to-source">← Your sources</button><section class="hero"><div class="eyebrow">2 · Your practice is prepared</div><h1>${esc(stripFootnoteMarkers(state.draft.title))}</h1><p class="lead">${esc(result.profile?.name || 'Raga not set')} · ${skippedNow.length?'some attachments were not kept offline (listed below)':((state.draft.externalSources??[]).length||(state.draft.existing&&state.files.some(f=>f.offline===false)))?'selected files offline; other originals in your Files archive':'originals retained'} · references are unconfirmed drafts.</p></section><div class="card"><div class="preview-counts">${ACTIVITIES.map(a => `<div class="preview-count"><strong>${result.phrases.filter(p => p.activity === a).length}</strong>${LABELS[a]}</div>`).join('')}</div><p class="quiet">${skippedNow.length?'Original note text and the source files kept offline remain available. Skipped attachments are not stored in the app.':'Original note text and source files remain available in their selected storage.'} This preparation does not infer a song melody from lyrics or audio.</p>${skippedNoticeMarkup(skippedNow)}${issueBlock(result.issues, 'Check before relying on these drafts', true)}<details><summary>Review extracted source text</summary><p>You can correct the draft reading here. The pasted original and imported files remain separately preserved.</p><textarea id="review-text" class="note-input" rows="10">
${esc(stripSourceRoleMarkers(state.draft.reviewText??result.sourceText).text)}</textarea><button class="text-button" id="reprepare-text">Reprepare from corrected reading</button></details><div class="button-row">${button(state.draft.reviewText!=null&&state.draft.reviewText!==sourceRoleLayoutOf(result.sourceText).text?'Update preview':'Save and start practice', 'save-prepared')}${button('Change sources', 'back-to-source-2', true)}</div></div></main>`;
}
function availablePhrases(activity) {
 if(activity==='song')return songPhrasesFor(state.lesson.phrases??[],state.lesson.songSource);
 const phrases=(state.lesson.phrases??[]).filter(p=>p.activity===activity);
 if(activity!=='varisai'||state.lesson.foundationFamily)return phrases;
 const family=state.lesson.varisaiFamily??'sarali';return phrases.filter(p=>family==='source'?!p.songExercise:p.songExercise&&p.foundationFamily===family);
}
const displayBPM = value => Number(value.toFixed(2)).toString();
function effectiveCount(phrase) { return (state.lesson.foundationFamily||phrase?.songExercise) ? phrase?.count ?? state.lesson.settings.count : state.lesson.settings.count; }
function effectiveBPM(phrase) { return state.lesson.settings.tempoOverride ? state.lesson.settings.bpm : phrase?.bpm ?? state.lesson.settings.bpm; }
// Reference style option labels: short enough to fit a 375 px select (measured in NOTES/zipux-v27-ui-measure-2026-12-19.json).
const DRAFT_MOVEMENT_NOTE = 'Movement is an experimental listening draft; compare with the original performance.';
const MOVEMENT_OPTION_LABELS = { plain: 'Source reference', connectedPath: 'Connected slides (draft)', contextual: 'Contextual examples (limited)' };
// Availability of one Reference style for one phrase, from the music.js contract. Pure: no toast, no storage.
const MOVEMENT_CHECK_FAILED_REASON = 'Pitch movement could not be checked for this phrase; notes remain plain.';
function movementOptionStatus(phrase, mode) {
  const kind = mode === 'connected' ? 'connectedPath' : mode;
  if (kind === 'plain' || !state.lesson.profile) return { available: true, reason: '' };
  // Fail closed when the practice step has no phrase: a movement option must not look valid without a phrase to check (v28, found by the D4 browser run).
  if (!phrase) return { available: false, reason: 'No pitch phrase is available for this practice step.' };
  // Fail closed: a check that throws disables this option with an inline reason. Plain stays available; no toast is raised.
  try { return describeMovementAvailability(phrase, phrase.profile ?? state.lesson.profile, kind, { ...state.lesson.settings, bpm: effectiveBPM(phrase) }); }
  catch { return { available: false, reason: MOVEMENT_CHECK_FAILED_REASON }; }
}
// Label, select and inline status for the Reference style control (v28). All three options are always rendered with text.
// Plain is always valid. A movement option is valid only when the control is enabled and its check passes.
// With fewer than two valid options the select itself is disabled (value plain) and the reason is shown inline; with two or more it stays enabled
// and invalid options are disabled. A saved choice that is no longer valid is shown as Source reference (playback is plain too; see buildPlayback).
const NO_PROFILE_MOVEMENT_REASON = 'Resolve a raga profile before selecting generated pitch movement.';
const STEADY_MOVEMENT_REASON = 'Varisai references use steady notes.';
const MOVEMENT_MODES = ['plain', 'connectedPath', 'contextual'];
function movementControls(phrase, referenceMode, steadyReference) {
  const hasProfile = Boolean(state.lesson.profile);
  const enabled = hasProfile && !steadyReference;
  const selected = ['connectedPath', 'connected'].includes(referenceMode) ? 'connectedPath' : referenceMode === 'contextual' ? 'contextual' : 'plain';
  const status = { connectedPath: movementOptionStatus(phrase, 'connectedPath'), contextual: movementOptionStatus(phrase, 'contextual') };
  const valid = mode => mode === 'plain' || (enabled && status[mode].available);
  const selectable = MOVEMENT_MODES.filter(valid).length >= 2;
  const shown = valid(selected) ? selected : 'plain';
  const lines = [];
  if (!hasProfile) lines.push(NO_PROFILE_MOVEMENT_REASON);
  else if (steadyReference) lines.push(STEADY_MOVEMENT_REASON);
  if (enabled) for (const mode of ['connectedPath', 'contextual']) if (!valid(mode)) lines.push(MOVEMENT_OPTION_LABELS[mode] + ' unavailable here. ' + status[mode].reason);
  if (shown !== selected) lines.push('Showing ' + MOVEMENT_OPTION_LABELS.plain + '.');
  if (shown !== 'plain') lines.push(DRAFT_MOVEMENT_NOTE);
  const option = mode => `<option value="${mode}"${shown === mode ? ' selected' : ''}${valid(mode) ? '' : ' disabled'}>${MOVEMENT_OPTION_LABELS[mode]}</option>`;
  return `<label for="movement-mode">Reference style</label><select id="movement-mode" aria-describedby="movement-reason"${selectable ? '' : ' disabled class="movement-off"'}>${MOVEMENT_MODES.map(option).join('')}</select><p class="movement-status" id="movement-reason" role="status" aria-live="polite">${esc(lines.join(' '))}</p>`;
}
function movementLabel(phrase) {
  const unmapped=phrase?.events.some(e=>(e.expressions?.length||e.nativeExpressions?.length)&&!e.contour?.length);
  if(phrase?.events.some(e=>e.contour?.length))return unmapped?'Source curves retained · other marks unrendered':'Source pitch movement retained';
  if(unmapped)return 'Unmapped source expression marks · plain guide';
  // Steady references (varisai/foundation/exercise) play plain notes even when Connected slides is saved; the label must say so (v28, D4 browser run).
  const lesson=state.lesson, steady=Boolean(lesson.foundationFamily||phrase?.songExercise||((lesson.currentActivity||'varisai')==='varisai'&&lesson.varisaiFamily&&lesson.varisaiFamily!=='source'));
  if(!state.lesson.profile||phrase?.freeTime||steady||state.lesson.settings.gamakaMode==='plain')return 'Plain pitches · timing draft';
  return state.lesson.settings.gamakaMode==='contextual'?'Limited contextual proposals · draft':'Connected slides enabled · draft experiment';
}
function versionChoices(){return [...(state.lesson.activeWebVersion?[state.lesson.activeWebVersion]:[]),...(state.lesson.variants??[])];}
function selectedPhrase() {
  const activity = state.lesson.currentActivity || 'varisai', choices = availablePhrases(activity), saved = state.lesson.selections?.[activity];
  const wanted=state.lesson.varisaiSelection;
  if(activity==='varisai'&&wanted&&wanted.family===state.lesson.varisaiFamily)return choices.find(p=>p.songExercise&&p.foundationFamily===wanted.family&&p.foundationExercise===wanted.number&&(p.foundationVersion??null)===(wanted.version??null));
  return choices.find(p => p.id === saved) ?? (activity === 'varisai' ? choices.find(p => p.varisaiChoice === 'sarali') : null) ?? choices[0];
}
function noteMarkup(phrase) {
  const lesson = state.lesson, guided = lesson.foundationFamily || phrase.songExercise;
  return notesMarkup(phrase, { esc, label: event => guided ? foundationNoteLabel(event) : noteLabel(event), beat: event => guided ? `${event.beats}/${esc(lesson.foundationDensity ?? 1)} pulse` : event.beats === 1 ? '1 beat' : `${Math.round(event.beats * 100) / 100} beats` });
}
function playbackCaption(phrase) {
  if (phrase?.freeTime) return 'Draft timing, not a measured alapana performance';
  const lesson = state.lesson;
  return `${displayBPM(effectiveBPM(phrase)*lesson.settings.speed)} BPM playback${lesson.settings.speed!==1?` (source ${displayBPM(effectiveBPM(phrase))} × ${esc(lesson.settings.speed)})`:''} · ${esc(effectiveCount(phrase))} pulses per cycle`;
}
function songExerciseControls(lesson){
 const sourceAvailable=(lesson.phrases??[]).some(p=>p.activity==='varisai'&&!p.songExercise);
 return `<div class="field"><label for="song-varisai-family">Exercises for ${esc(stripFootnoteMarkers(lesson.title))}</label><select id="song-varisai-family">${Object.entries({...FOUNDATION_FAMILIES,...(sourceAvailable?{source:'From your retained sources'}:{})}).map(([family,label])=>`<option value="${family}" ${lesson.varisaiFamily===family?'selected':''}>${esc(label)}</option>`).join('')}</select><small>${lesson.profile?`Generated from this song’s saved ${esc(lesson.profile.name)} raga paths. `:''}Exercise talas follow the pattern material; your song’s tala remains unchanged.</small></div>${(lesson.exerciseUnavailable??[]).some(x=>x.family===lesson.varisaiFamily)?`<details><summary>Other pattern availability</summary>${lesson.exerciseUnavailable.filter(x=>x.family===lesson.varisaiFamily).map(x=>`<p>${esc(x.title)}: ${esc(plainIssueText(x.reason))}</p>`).join('')}</details>`:''}${ragaStatusMarkup(lesson)}${issueBlock(splitRagaIssues(lesson.exerciseIssues).others)}`;
}
function sourceFileRow(f){return `<div class="source-file"><span>${esc(f.originalName)}<br><small>${bytes(f.bytes)} · ${f.offline===false?'Not offline · load from Files/iCloud Drive':'Available offline'}</small></span>${f.offline===false?'':`<button class="text-button" data-source="${esc(f.id)}">Open / save</button>`}${['preservedNativeMetadata','personalTake','nativeTake'].includes(f.role)||[...(state.lesson?.takes??[]),...(state.lesson?.nativeTakes??[])].some(t=>['fileID','nativeFileID','recordingFileID','audioFileID','derivedAudioFileID'].some(key=>t[key]===f.id)||t.sha256===f.sha256)?'':`<button class="text-button" data-cache-source="${esc(f.id)}">${f.offline===false?'Keep offline':'Move out of offline storage'}</button>`}</div>`;}
function journeyView() {
  const lesson = state.lesson, activity = lesson.currentActivity || 'varisai', index = ACTIVITIES.indexOf(activity), phrase = selectedPhrase(); state.currentPhrase = phrase ?? null;
  const generatedIssue = phrase?.generated ? generatedStudyIssue(phrase, phrase.profile ?? lesson.profile, lesson.repeatCounts?.[activity] ?? 1) : null;
  const steadyReference=Boolean(lesson.foundationFamily||phrase?.songExercise||(activity==='varisai'&&lesson.varisaiFamily&&lesson.varisaiFamily!=='source')),referenceMode=steadyReference?'plain':lesson.settings.gamakaMode??'plain';
  const choices = availablePhrases(activity), completed = lesson.completedActivities || [];
  // When the Song tab has no playable notation but another tab does, the empty state links to that tab.
  const playableElsewhere = activity === 'song' ? ['alapana', 'kalpanaSwara'].find(other => availablePhrases(other).some(p => p.events?.some(e => e.kind === 'pitch'))) : null;
  const missingFamilyReason=(lesson.exerciseUnavailable??[]).find(item=>item.family===(lesson.varisaiFamily??'sarali'))?.reason??state.alignmentIssues?.[lesson.id]??lesson.exerciseIssues?.[0];
  const notes = phrase ? notesMarkup(phrase, { esc, label: event => (lesson.foundationFamily||phrase.songExercise)?foundationNoteLabel(event):noteLabel(event), beat: event => (lesson.foundationFamily||phrase.songExercise)?`${event.beats}/${esc(lesson.foundationDensity??1)} pulse`:event.beats === 1 ? '1 beat' : `${Math.round(event.beats * 100) / 100} beats` }) : '';
  const disabledOptions = [];
  const nativeVariants = versionChoices().length ? `<div class="field"><label for="variant-choice">Saved version</label><select id="variant-choice">${versionChoices().map(v => `<option value="${esc(v.id)}" ${lesson.activeVariantID === v.id ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select><small>Earlier web preparations are available under Original note and files. Native versions are retained; not every native queue is reproduced.</small></div>` : '';
  const journeySteps=lesson.foundationFamily ? '' : `<nav class="stepper" aria-label="Practice journey">${ACTIVITIES.map((a, i) => `<button class="step${a === activity ? ' active' : ''}${completed.includes(a) ? ' completed' : ''}" data-activity="${a}" ${a === activity ? 'aria-current="step"' : ''}><span class="step-number">${i + 1}</span>${LABELS[a]}</button>`).join('')}</nav>`;
  return `<main class="shell"><button class="text-button" id="back-library">← Your songs</button><div class="journey-title spacer"><div><div class="eyebrow">${esc(lesson.profile?.name || 'Explicit-pitch reference')}</div><h1>${esc(stripFootnoteMarkers(lesson.title))}</h1></div><button class="text-button" id="practice-settings">Settings</button></div>${skippedNoticeMarkup(lesson.skippedAttachments)}${olderReadingNoticeMarkup(lesson)}${journeySteps}${activity === 'song' ? songSourceMarkup(lesson) : ''}${activity === 'song' ? unalignedPanelMarkup(lesson, esc) : ''}<section class="card activity-card"><div class="eyebrow">${index + 1} · ${LABELS[activity]}</div><h2>${LABELS[activity]}</h2><p class="activity-intro">${DESCRIPTIONS[activity]}</p>${generatedIssue?`<p class="quiet" role="status">${esc(generatedIssue)}</p>`:''}${!lesson.foundationFamily&&activity==='varisai'?songExerciseControls(lesson):''}${nativeVariants}${choices.length ? `<div class="field"><label for="phrase-choice">${activity === 'varisai' ? 'Choose a pattern' : 'Choose a source line or study'}</label><select id="phrase-choice">${phrase?'':'<option value="" selected disabled>Selected pattern unavailable — choose another</option>'}${choices.map(p => `<option value="${esc(p.id)}" ${p.id === phrase?.id ? 'selected' : ''}>${esc(stripFootnoteMarkers(p.title))}${p.generated ? ' · generated study' : ''}</option>`).join('')}</select></div>`:''}${phrase ? `${foundationControls(lesson,phrase)}<div class="field"><label for="repeat-count">Times to play</label><input id="repeat-count" type="number" min="1" max="100" step="1" value="${esc(lesson.repeatCounts?.[activity] ?? 1)}"><small>Total plays, including the first. Saved separately for each activity. Stop ends the remaining plays.</small></div><div class="tags"><span class="tag ${phrase.generated ? 'warning' : 'source'}">${phrase.generated ? 'Generated path study' : 'Source draft'}</span>${phrase.freeTime ? '<span class="tag warning">Alapana source · provisional time grid</span>' : ''}<span class="tag">Clarinet reference</span><span class="tag warning" id="motion-status">${esc(movementLabel(phrase))}</span></div>${(activity === 'song' && phrase) ? songNotationControlsMarkup(lesson, phrase) : ''}${phrase ? `${lyricToggleMarkup(phrase, state.showLyrics !== false)}${lyricStatusMarkup(phrase)}` : ''}<div class="notes-label">Follow the swaras${phrase.events.length > 120 ? ' · scroll for the full phrase' : ''}</div><div class="${notesClass(phrase, state.showLyrics !== false)}"${lyricTierAttr(phrase)} aria-label="Phrase notation">${notes}</div><p class="source-info">${esc(stripFootnoteMarkers(phrase.source || 'Retained source; unconfirmed interpretation.'))}</p>${activity === 'song' ? manualLyricMarkup(phrase, esc, state.manualLyricError) : ''}` : `<div class="empty"><h3>No playable ${LABELS[activity].toLowerCase()} yet</h3><p class="small-spacer">${activity==='varisai'&&lesson.varisaiSelection?`${lesson.varisaiSelection.unresolvedID?'Your earlier selected pattern cannot be identified from this import. Choose a pattern explicitly.':`Your selected ${esc(FOUNDATION_FAMILIES[lesson.varisaiSelection.family]??lesson.varisaiSelection.family)} ${esc(lesson.varisaiSelection.number)} is unavailable with these settings. Restore its range or choose another pattern explicitly.`} Playback has not switched to a different exercise.`:activity==='varisai'&&!lesson.foundationFamily&&lesson.varisaiFamily!=='source'?`No generated patterns are available for this family. ${esc(plainIssueText(missingFamilyReason)??(lesson.profile?'Review the pattern availability.':NO_RAGA_PLAIN))} Review pattern availability and your selected raga or practice range, or choose another family. Original source notation is retained.`:`Add or correct the source notation${activity === 'varisai' ? ' and resolve the raga paths' : ''}. Nothing was guessed from lyrics.`}</p>${playableElsewhere?`<p class="small-spacer">Playable notation is in ${esc(LABELS[playableElsewhere])}.</p><button class="button secondary" id="open-playable-activity" data-activity="${playableElsewhere}">Open ${esc(LABELS[playableElsewhere])}</button>`:''}<button class="text-button" id="prepare-existing-empty">Prepare all activities from my sources</button></div>`}${disabledOptions.length ? `<details><summary>Other varisai options</summary>${disabledOptions.map(o => `<p><strong>${esc(o.name)}</strong> · ${esc(o.reason)}</p>`).join('')}</details>` : ''}<div class="field">${movementControls(phrase, referenceMode, steadyReference)}<details><summary>About pitch movement</summary><small>Original curves are preserved. Connected slides are not universal raga gamakas; contextual examples only apply where their exact note pattern matches.</small></details></div>${issueBlock([...withoutRagaMissingIssues(lesson.issues??[], splitRagaIssues(lesson.exerciseIssues).noRaga),...(lesson.playbackSettingsWarning?[lesson.playbackSettingsWarning]:[]),...(state.alignmentIssues?.[lesson.id]?[state.alignmentIssues[lesson.id]]:[])], 'Check before relying on these drafts', true)}<details><summary>Original note and files</summary><p class="note-preview">${esc(stripFootnoteMarkers(lesson.originalText))}</p><div class="source-files">${state.files.map(sourceFileRow).join('')}</div>${lesson.preparationHistoryCount ? `<p>${lesson.preparationHistoryCount} earlier preparation snapshot(s) retained in the backup.</p><button class="text-button" id="view-history">Earlier preparations</button>` : ''}${lesson.originalNative ? '<p>Original native versions, settings and metadata are retained in your backup. Some native features are not reproduced by the web controls.</p>' : ''}${lesson.foundationFamily?'':`<button class="text-button" id="prepare-existing">Prepare all activities from my sources</button>`}</details><details><summary>Your recordings</summary><p>Record your practice after listening. Each capture is limited to 16 MiB and 1,200 completed chunks (about 20 minutes at one-second slices); sources and saved takes share the 256 MiB library limit. When the library is full, save new captures separately through Backup. Keep independent library backups. Microphone access starts only when you tap Record. Switching away ends capture; completed chunks can be recovered after interruption.</p>${state.pending.filter(c=>c.lessonID===lesson.id&&c.id!==state.recording?.id).map(c=>`<div class="source-file"><span>Interrupted capture · ${bytes(c.bytes)}<br><small>${esc(c.createdAt)}</small></span>${c.bytes?`<button class="text-button" data-capture="${esc(c.id)}">Recover completed chunks</button>`:`<button class="text-button" data-empty-capture="${esc(c.id)}">Clear empty capture</button>`}</div>`).join('')}<button class="text-button ${state.recording ? 'recording' : ''}" id="record-take">${state.recording ? 'Stop and save recording' : 'Record a take'}</button><div id="take-list" class="source-files">${state.files.filter(f => f.type.startsWith('audio/')&&f.playbackSupported!==false).map(f => `<div class="source-file"><span>${esc(f.originalName)}</span><button class="text-button" data-source="${esc(f.id)}">Listen / open</button></div>`).join('')}</div></details></section><p class="backup-note">${state.offlineReady ? 'Offline download checked.' : 'Download the app once before relying on offline use.'} Keep an independent backup in Files.</p></main><footer class="transport"><div class="transport-inner">${button('▶ Listen', 'listen', false, `class-extra="listen" ${phrase && !generatedIssue ? '' : 'disabled'}`)}<button class="button secondary" id="next-activity">${lesson.foundationFamily?'Finish practice':index === 3 ? 'Finish journey ✓' : `Next: ${LABELS[ACTIVITIES[index + 1]]} →`}</button></div><div class="transport-inner whole-song-row">${button('▶ Play whole song', 'play-whole', true, `aria-pressed="false" ${choices.length ? '' : 'disabled'}`)}${button('Pause', 'pause-whole', true, 'disabled')}<span class="quiet" id="whole-status" role="status" aria-live="polite"></span></div><div class="transport-inner" style="display:block"><div class="progress"><div class="progress-fill" id="progress-fill"></div></div><div class="transport-caption"><span id="playback-label">${phrase?.freeTime ? 'Draft timing, not a measured alapana performance' : `${displayBPM(effectiveBPM(phrase)*lesson.settings.speed)} BPM playback${lesson.settings.speed!==1?` (source ${displayBPM(effectiveBPM(phrase))} × ${esc(lesson.settings.speed)})`:''} · ${esc(effectiveCount(phrase))} pulses per cycle`}</span><span id="repeat-label"></span><span id="beat-label"></span><span id="elapsed"></span></div></div></footer>`;
}
function backupView() {
  return `<main class="shell"><button class="text-button" id="back-library">← Your songs</button><section class="hero"><div class="eyebrow">Keep an independent copy</div><h1>Back up your library</h1><p class="lead">A backup contains your web lessons, cached original files, saved recordings and retained preparations. Originals kept outside the app are described in the backup; their bytes are not included. Finish or recover interrupted captures first.</p></section><section class="card"><h2>Save to Files</h2>${state.pending.length?`<div class="spacer"><h3>Unfinished captures</h3><p>Recover inside the song, or save the completed portion separately. If library limits prevent recovery, verify this separate file in Files before clearing its spool. The last unfinished portion may be missing.</p>${state.pending.map(c=>`<div class="source-file"><span>${esc(c.filename)} · ${bytes(c.bytes)}</span>${c.bytes?`<button class="text-button" data-export-capture="${esc(c.id)}">Prepare separate file</button>${state.captureDownloads.has(c.id)?`<button class="text-button" data-save-capture="${esc(c.id)}">Save capture to Files</button><a class="text-button" href="${esc(state.captureDownloads.get(c.id).url)}" download="${esc(state.captureDownloads.get(c.id).file.name)}" data-download-capture="${esc(c.id)}">Download file</a>`:''}${state.captureExports.has(c.id)?`<button class="text-button" data-clear-exported-capture="${esc(c.id)}">I saved it — clear spool</button>`:''}`:`<button class="text-button" data-empty-capture="${esc(c.id)}">Clear empty capture</button>`}</div>`).join('')}</div>`:''}<p class="quiet small-spacer">Keep the backup outside this app. Clearing browser data or changing the app’s web address can make this library inaccessible.</p><div class="button-row">${button(state.backup ? 'Create a fresh backup' : 'Create backup', 'export-backup')}${state.backup ? button('Save backup', 'save-backup', true)+`<a class="button secondary" id="download-backup" href="${esc(state.backupURL)}" download="${esc(state.backupName)}">Download backup</a>` : ''}</div>${state.backup ? `<p class="quiet small-spacer">${state.externalBackupCount?`${state.externalBackupCount} external original(s) are described but not included. Keep their independent Files archives. `:''}${state.externalBackupSkipped?`${state.externalBackupSkipped} skipped attachment(s) were not kept offline; the backup has their names, sizes and skip reasons only. `:''}Integrity checked · ${bytes(state.backup.size)} · ready to save. Choose Save to Files and select iCloud Drive if you want a cloud copy. Confirm the file appears there; this app cannot verify iCloud synchronization.</p>` : ''}<details ${state.importPlan ? 'open' : ''}><summary>Import or restore a library</summary><p>A verified import preserves your existing library. Unchanged items can be reused; conflicting items are added as separate copies. Native backups preserve original metadata and report features that are not mapped into the web controls.</p>${filesInput('backup-file', 'Choose a web ZIP/JSON or native backup', '.zip,.json,.nhbackup')}<div id="backup-preview">${backupPlanView()}</div></details><p class="backup-note">Native backups cover only the native app’s selected library. Keep your Notes originals and other native recovery/history material separately.</p></section></main>`;
}
// Restore-plan shapes set by previewBackup (importPlan.kind): 'archiveWeb' keeps lessons and files under value.plan; 'native' and 'web' (JSON backup) keep them at the top level of value; 'privateExample' has neither.
function restorePlanLessons(plan){const l=plan.kind==='archiveWeb'?plan.value.plan?.lessons:plan.value.lessons;return Array.isArray(l)?l:[];}
function restorePlanFiles(plan){const f=plan.kind==='archiveWeb'?plan.value.plan?.files:plan.value.files;return Array.isArray(f)?f:[];}
function backupPlanView() {
  const plan = state.importPlan; if (!plan) return '';
  const summary = plan.value.summary;const externalCount=restorePlanFiles(plan).filter(f=>f.offline===false).length,skippedPlanCount=skippedCountIn(restorePlanLessons(plan));
  return `<div class="spacer"><h3>${plan.kind === 'native' ? `${summary.lessonCount} lesson(s), ${summary.nativeMediaCount} original file(s)` : plan.kind === 'privateExample' ? esc(stripFootnoteMarkers(plan.value.title)) : 'Web library backup'}</h3><p class="quiet small-spacer">${plan.kind === 'native' ? 'Native header, metadata and all media checksums verified. Field mapping is a draft; original metadata is preserved.' : plan.kind === 'privateExample' ? 'Private local example: referenced PDFs must be added separately unless restored from a native backup.' : 'Checksums and references will be verified before any library changes.'}</p>${externalCount?`<p>${externalCount} original(s) are described but not included in this backup. Keep their independent Files archives.</p>`:''}${skippedPlanCount?`<p>${skippedPlanCount} skipped attachment(s) were not kept offline; this backup has their names, sizes and skip reasons only.</p>`:''}${issueBlock(plan.value.issues ?? [])}<div class="button-row">${button('Import as a separate library copy', 'confirm-restore')}</div></div>`;
}
function offlineView() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  return `<main class="shell"><button class="text-button" id="back-library">← Your songs</button><section class="hero"><div class="eyebrow">Offline practice</div><h1>Make room for offline practice.</h1><p class="lead">Connect once to download the app, then keep it on your Home Screen.</p></section><section class="card"><h2>${state.offlineReady ? 'Offline files are ready' : 'Download the complete app'}</h2><p class="quiet small-spacer">This includes the app, raga outlines, clarinet samples, PDF reader and local English/transliterated-text recognition. Your private library is saved separately on this device.</p><div class="button-row">${button(state.offlineReady ? 'Verify offline files' : 'Download for offline', 'download-offline')}${button('Request persistent storage', 'persist-storage', true)}${state.updateReady?`<button type="button" class="button" data-reload-activate>Reload now to activate ${esc(state.updateLabel??'the new version')}</button>`:''}</div><p class="quiet small-spacer" id="offline-progress" role="status"></p><div class="install-instructions"><details ${standalone ? '' : 'open'}><summary>${standalone ? 'Installed on your Home Screen' : 'Add to your iPhone Home Screen'}</summary><ol><li>Open the app’s HTTPS address in Safari.</li><li>Use Safari’s Share menu, then <strong>Add to Home Screen</strong> (open as a web app if offered).</li><li>Open the Home Screen icon while connected and finish <strong>Download for offline</strong> there too. Safari and the Home Screen app can have separate libraries.</li><li>Import your sources or restore your backup in that Home Screen app.</li></ol></details></div><p class="backup-note">A first download and a stable web address are required. This version supports ${formatBytes(STORAGE_LIMITS.fileBytes)} per source file, ${formatBytes(STORAGE_LIMITS.batchBytes)} total source media, 288 MiB ZIP backups and 64 MiB legacy JSON backups; maximum-size mobile operation remains unqualified. Browser/device storage can still be cleared; persistent storage is a request, not a guarantee. Keep a backup in Files.</p><p class="version-note">${state.offlineVersion ? `Offline package ${esc(state.offlineVersion)}` : 'Offline package not yet verified'}</p></section></main>`;
}
// F4: Edit octave mode belongs to the Song screen only. Any other screen clears it, so tiles on other screens never cycle octaves.
function render() {
  if (state.view !== 'journey') document.body?.classList?.remove('edit-octave');
  if(state.lastRenderedView==='noteSelection'&&state.view==='noteSelection')captureNoteSelection();
  if(state.lastRenderedView==='sharedPDF'&&document.querySelector('#shared-pdf-text'))state.sharedPDFText=document.querySelector('#shared-pdf-text').value;
  if(state.lastRenderedView===state.view&&state.draft&&((state.view==='import'&&document.querySelector('#note-text'))||(state.view==='preview'&&document.querySelector('#review-text'))))captureDraft();
  const sameView=state.lastRenderedView===state.view, expanded=sameView?[...root.querySelectorAll('details[open]')].map(d=>d.querySelector('summary')?.textContent):[],focusID=sameView?document.activeElement?.id:null;
  state.lastRenderedView=state.view;
  root.innerHTML = header() + ({ library: libraryView, import: importView, preview: previewView, journey: journeyView, backup: backupView, offline: offlineView, sharedPDF: sharedPDFView, notesBundle: notesBundleView, noteSelection:noteSelectionView }[state.view] ?? libraryView)();
  for(const detail of root.querySelectorAll('details'))if(expanded.includes(detail.querySelector('summary')?.textContent))detail.open=true;
  bindCommon(); bindView();
  if(state.view==='sharedPDF')document.querySelector('#shared-pdf-text').value=state.sharedPDFText;
  if(focusID)document.getElementById(focusID)?.focus({preventScroll:true});
  if (state.view === 'journey') { document.querySelector('#listen')?.classList.add('listen'); updatePlayerState(); updateWholeControls(); }
  syncTransportHeight();
}
// Publishes the measured fixed footer height so page padding, the notices link and toasts clear it. Library and other views have no footer.
let transportObserver = null;
function syncTransportHeight() {
  const apply = () => {
    const footer = document.querySelector('.transport');
    document.documentElement?.style.setProperty('--transport-h', footer ? Math.ceil(footer.getBoundingClientRect().height) + 'px' : '0px');
  };
  apply();
  if (typeof ResizeObserver !== 'function') return;
  transportObserver ??= new ResizeObserver(apply);
  transportObserver.disconnect();
  const footer = document.querySelector('.transport');
  if (footer) transportObserver.observe(footer);
}
function bind(id, callback) { document.getElementById(id)?.addEventListener('click', callback); }
async function readPendingCaptures(){try{const captures=await pendingCaptures();state.captureError=null;return captures;}catch(error){state.captureError=error.message;toast('Capture recovery storage is unavailable. Saved songs can still open; a complete backup cannot be verified.',true);return [];}}
// A corrected reading for a saved song is unsaved work when it differs from the persisted reading (state.lesson.sourceText), not from the preview text that a reprepare replaces.
function hasCorrectedReading(){const text=state.draft?.reviewText;const unedited=state.draft?.existing&&typeof state.lesson?.sourceText==='string'?sourceRoleLayoutOf(state.lesson.sourceText).text:undefined;return state.draft?.existing===true&&typeof text==="string"&&text.trim()!==""&&text!==unedited;}
function stopForNavigation() {
  player.stop();
  if (state.recording) throw new Error('Stop and save your recording before changing screens.');
  noteImports.cancel(); clearNoteError();
  if(['import','preview'].includes(state.view)&&state.draft){captureDraft();if(state.draft.originalText.trim()||state.draft.files.length||hasCorrectedReading()){state.retainedDraft={...state.draft};}}
}
async function deleteImport(id) {
  if(state.recording)throw new Error('Finish the recording before deleting an import.');
  if([state.draft,state.retainedDraft].some(d=>d?.existing&&d.lessonID===id))throw new Error('Save or discard this import’s unfinished draft before deleting it.');
  if((await pendingCaptures(id)).length)throw new Error('Save the pending recording for this import before deleting it.');
  const renderedLesson=state.lessons.find(lesson=>lesson.id===id);if(!renderedLesson)throw new Error('Reopen Your songs before deleting this import.');
  const renderedRevision=renderedLesson.revision??null;
  const lesson=await state.store.getLesson(id);if(!lesson)throw new Error('This import is already absent.');
  if((lesson.revision??null)!==renderedRevision)throw new Error('This import changed in another tab. Reopen it before deleting.');
  if(!confirm(`Delete “${stripFootnoteMarkers(lesson.title)}” from this app?\n\nThis removes its local note, attached files, saved recordings and earlier preparations. Other imports and originals in Apple Notes or Files are unaffected. Saved backups can restore it.`))return;
  if((await pendingCaptures(id)).length)throw new Error('A recording became pending. Save it before deleting this import.');
  await state.store.deleteLesson(id,renderedRevision);
  if(state.lesson?.id===id){player.stop();state.lesson=null;state.files=[];}
  if(state.backupURL)URL.revokeObjectURL(state.backupURL);state.backupURL=null;state.backup=null;
  await library();toast('Import deleted from this local library.');
}
async function library() {
  stopForNavigation();if(state.view==='noteSelection')state.noteImport=null;
  if(['import','preview'].includes(state.view)&&state.draft){captureDraft();if(state.draft.originalText.trim()||state.draft.files.length||hasCorrectedReading()){state.retainedDraft={...state.draft};toast('Your unfinished draft is retained in this open app. Resume it and save before closing or refreshing.');}}
  await alignAllImportedSongs();state.mediaUsage=await state.store.mediaUsage();state.view = 'library'; state.lessons = await state.store.listLessons(); state.pending=await readPendingCaptures(); render();
}
function normalizeLessonView(lesson){
 const settings={...DEFAULT_SETTINGS,...lesson.settings,gamakaMode:lesson.profile?(lesson.settings?.gamakaMode??'plain'):'plain'};
 try{lesson.settings=normalizedSettings(settings);delete lesson.playbackSettingsWarning;}
 catch(error){lesson.settings=settings;lesson.playbackSettingsWarning=error.message+' Your saved setting is retained; adjust playback in Settings.';}
 lesson.selections??={};lesson.currentActivity||='varisai';return lesson;
}
let exerciseTemplatePromise=null;
async function exerciseTemplates(){
 if(!exerciseTemplatePromise)exerciseTemplatePromise=fetch(new URL('../assets/foundation-lessons.json',import.meta.url)).then(async r=>{if(!r.ok)throw new Error('Exercise templates are unavailable. Verify the offline download.');return r.json();}).catch(e=>{exerciseTemplatePromise=null;throw e;});
 return exerciseTemplatePromise;
}
async function alignStoredSong(lesson){
 state.alignmentIssues??={};
 try{const result=await alignImportedExercises(lesson,await exerciseTemplates(),state.catalog);const saved=result.changed?await state.store.saveLesson(result.lesson):lesson;delete state.alignmentIssues[lesson.id];return saved;}
 catch(error){state.alignmentIssues[lesson.id]=error.message;return lesson;}
}
async function alignAllImportedSongs(){
 const lessons=await state.store.listLessons();for(const lesson of lessons)if(!lesson.foundationFamily)await alignStoredSong(lesson);
}
async function openLesson(id) {
  stopForNavigation(); state.lesson = await state.store.getLesson(id);
  if (!state.lesson) throw new Error('This lesson is no longer available; restore your backup.');
  const repair=repairFoundationRangeWarnings(state.lesson);if(repair.changed)state.lesson=await state.store.saveLesson({...repair.lesson,updatedAt:new Date().toISOString()});
  state.lesson=normalizeLessonView(await alignStoredSong(state.lesson));applyOctaveOverrides(state.lesson.phrases, state.lesson.octaveOverrides);
  state.files = await state.store.getFiles(id); state.pending=await readPendingCaptures(); state.view = 'journey'; document.body?.classList?.remove('edit-octave'); render(); window.scrollTo(0, 0);
}
function startImport(existing = false, sharedFile = null, noteBundle = null, { focusRaga = false, ragaName = null, focusSourceRoles = false, rereadOriginals = false } = {}) {
  stopForNavigation(); if(state.retainedDraft&&(state.retainedDraft.existing!==existing||(existing&&state.retainedDraft.lessonID!==state.lesson.id))){toast('Finish your retained source draft first. Open Your songs and choose Resume draft.',true);return;} state.draft = state.retainedDraft&&state.retainedDraft.existing===existing&&(!existing||state.retainedDraft.lessonID===state.lesson.id) ? state.retainedDraft : { title: existing ? state.lesson.title : '', originalText: existing ? state.lesson.originalText : '', ragaName: '',reviewText:!rereadOriginals&&existing&&(savedReadingIsEdited(state.lesson)||!state.lesson.extraction?.files?.some(f=>f.status==='deferred'))&&savedReadingReuseDefault(state.lesson)?state.lesson.sourceText??null:null,reviewExtraction:existing?state.lesson.extraction??null:null, files: [], existing, lessonID:existing?state.lesson.id:null,useOCR: true };
  if(sharedFile){state.draft.files=[sharedFile];state.draft.title='';}
  if(noteBundle){state.draft.title=stripFootnoteMarkers(noteBundle.title);state.draft.originalText=removeSourceRoleSentinels(noteBundle.originalText);state.draft.files=noteBundle.files;state.draft.noteImportOrigin=noteBundle.noteImportOrigin;state.draft.bundleSummary=noteBundle.summary;state.draft.bundleIssues=noteBundle.issues??[];state.draft.bundleSkipped=noteBundle.skippedAttachments??[];}
  state.draft.roleChoices ??= existing ? { ...(state.lesson?.sourceRoles ?? {}) } : {};
  collapseDuplicateDraftFiles().then(notices => { if (notices.length) { toast(sameContentMessage(notices)); refreshSourceViews(); } }).catch(() => {});
  state.draft.lowercaseMode ??= existing ? storedLowercaseMode(state.lesson) : 'auto';
  state.draft.lowercaseExplicit ??= existing ? (state.lesson?.lowercaseExplicit === true) : false;
  if (ragaName !== null) state.draft.ragaName = ragaName;
  state.preview = null; state.view = 'import'; render(); window.scrollTo(0, 0);
  if (focusRaga) document.querySelector('#raga-name')?.focus();
  if (focusSourceRoles) {
    // The Change control opens the Original note and files section and moves focus to the first source's Use for select.
    const section = document.querySelector('#source-roles-section');
    if (section) { section.open = true; section.scrollIntoView?.({ block: 'start' }); }
    document.querySelector('#source-role-0')?.focus?.();
  }
}
function captureDraft() {
  if(state.view==='preview'){const shown=stripSourceRoleMarkers(state.preview.sourceText);const typed=removeSourceRoleSentinels(document.querySelector('#review-text')?.value??shown.text);const kept=retainUneditedNoteText(shown.text,typed);state.draft.reviewText=kept;state.draft.reviewExtraction=state.preview.extraction;return;}
  if (state.view !== 'import') return;
  state.draft.title = stripFootnoteMarkers(document.querySelector('#song-title').value.trim()); const text=retainUneditedNoteText(state.draft.originalText,removeSourceRoleSentinels(document.querySelector('#note-text').value));if(text!==state.draft.originalText){state.draft.reviewText=null;state.draft.reviewExtraction=null;const reuse=document.querySelector('#reuse-reading');if(reuse)reuse.checked=false;}state.draft.originalText=text;
  state.draft.ragaName = document.querySelector('#raga-name').value.trim(); const useOCR=document.querySelector('#use-ocr').checked;if(useOCR!==state.draft.useOCR){state.draft.reviewText=null;state.draft.reviewExtraction=null;const reuse=document.querySelector('#reuse-reading');if(reuse)reuse.checked=false;}state.draft.useOCR=useOCR;
  // v33g: role choices (never 'auto') and the lowercase mode from the Prepare form. Choices for sources not shown here are kept.
  const roleSelects=[...document.querySelectorAll('select[data-source-role]')];
  if(roleSelects.length){const next={...(state.draft.roleChoices??{})};for(const select of roleSelects){const key=select.dataset.sourceRole;if(SOURCE_ROLES.includes(select.value)&&select.value!=='auto')next[key]=select.value;else delete next[key];}state.draft.roleChoices=next;}
  const lowercaseSelect=document.querySelector('#lowercase-mode');if(lowercaseSelect){const v=['auto','display','twelve'].includes(lowercaseSelect.value)?lowercaseSelect.value:'auto';state.draft.lowercaseMode=v;state.draft.lowercaseExplicit=v!=='auto';}
  // v36 B2: notation style and smart octave flow from the Prepare form (the Song tab keeps its own controls).
  const notationSelect=document.querySelector('#notation-style');if(notationSelect){const v36={notationStyle:['auto','kriti','case-octave','equal'].includes(notationSelect.value)?notationSelect.value:'auto',smartOctaveFlow:document.querySelector('#smart-octave-flow')?.checked!==false};state.draft.notationStyle=v36.notationStyle;state.draft.smartOctaveFlow=v36.smartOctaveFlow;}
}
async function prepareSources(overrideText = null, signal = null, {deferAttachments=false} = {}) {
  // v33f: merges per-source extraction results (one extraction call per attachment, so each block carries its own role marker). Kept inside this function so the evaluated copy in the validation harnesses contains it.
  const mergeExtractionParts=parts=>parts.reduce((acc,part)=>({text:[acc.text,part.text].filter(Boolean).join('\n\n'),pages:[...acc.pages,...(part.pages??[])],studyContexts:[...acc.studyContexts,...(part.studyContexts??[])],files:[...acc.files,...(part.files??[])],issues:[...acc.issues,...(part.issues??[])],readings:[...(acc.readings??[]),...(part.readings??[])]}),{text:'',pages:[],studyContexts:[],files:[],issues:[],readings:[]});
  // Attachment types that can carry song notation when stored outside the app (kept in step with the notation types the source loop admits).
  const OUTSIDE_NOTATION_TYPES=/\.(?:pdf|png|jpe?g|webp|heic|gif|avif|txt|text|md)$/i;
  const checkCancelled=()=>{if(signal?.aborted)throw new DOMException('Preparation cancelled.','AbortError');};
  checkCancelled();
  captureDraft(); if (!state.draft.title) throw new Error('Enter a song title first.');
  if(state.draft.files.length+(state.draft.externalSources??[]).length>STORAGE_LIMITS.filesPerBatch)throw new Error(`Choose at most ${STORAGE_LIMITS.filesPerBatch} source files in one import. Nothing was imported.`);
  if(state.draft.files.some(f=>(f.size??f.bytes??f.blob?.size??0)>STORAGE_LIMITS.fileBytes))throw new Error(`Source files must be at most ${formatBytes(STORAGE_LIMITS.fileBytes)} each. Nothing was imported.`);
  const savedFiles = state.draft.existing ? state.files : [];
  const grouped=new Map(), hashInputs=[...savedFiles,...state.draft.files].filter(f=>f.offline!==false);
  // Each digest depends only on its own file, so up to two are read at once. Results are kept in input order and checked in that order below.
  const digests=new Array(hashInputs.length);let nextDigest=0;
  await Promise.all(Array.from({length:Math.min(2,hashInputs.length)},async()=>{while(nextDigest<hashInputs.length&&!signal?.aborted){const index=nextDigest++;try{digests[index]={value:await sha256(hashInputs[index] instanceof Blob?hashInputs[index]:hashInputs[index].blob)};}catch(error){digests[index]={error};}}}));
  for(const [index,input] of hashInputs.entries()){
    const blob=input instanceof Blob?input:input.blob,name=input.name??input.originalName;
    if(!digests[index])checkCancelled();
    if(digests[index].error)throw digests[index].error;
    checkCancelled();
    const digest=digests[index].value;
    if(input.sha256&&input.sha256!==digest)throw new Error('Stored source failed its integrity check: '+name+'. Restore a verified backup before re-preparing; the original record was not overwritten.');
    const takes=state.draft.existing?(state.lesson.takes??[]):[];
    const personalTake=input.role==='personalTake'||takes.some(t=>t.sha256===digest&&(t.role==='personalTake'||t.captureID));
    const aliases=input.originalNames??[name],current=grouped.get(digest);
    if(current)current.originalNames=[...new Set([...current.originalNames,...aliases])];
    else grouped.set(digest,{blob,originalName:name,originalNames:[...aliases],...(input.sourceRelativePath?{sourceRelativePath:input.sourceRelativePath}:{}),...(input.sourceRelativePaths?{sourceRelativePaths:input.sourceRelativePaths}:{}),type:blob.type,role:personalTake?'personalTake':input.role??null,sha256:digest,...(input.id?{id:input.id}:{})});
  }
  // Skipped attachments (listed at import or saved with the lesson) are outside the app too, so they raise the same issue and unsupported-activity marking.
  const skippedList=state.draft.bundleSkipped??(state.draft.existing?state.lesson?.skippedAttachments:null)??[];
  const skippedKept=skippedList.length>0;
  // Count of attachments outside the app: saved originals kept offline===false, external sources and skipped entries. Skip reasons are counted separately so the notice names the size-limit skips.
  const outsideCount=savedFiles.filter(f=>f.offline===false).length+(state.draft.externalSources??[]).length+skippedList.length;
  const sizeSkips=skippedList.filter(s=>s.reason==='file').length,totalSkips=skippedList.filter(s=>s.reason==='total').length;
  const outsideNotice=`Some original attachments are stored outside the app: ${outsideCount} ${outsideCount===1?'attachment is':'attachments are'} not included in this preparation. Load ${outsideCount===1?'it':'them'} from Files to read or play ${outsideCount===1?'it':'them'}.`+(sizeSkips?` ${sizeSkips} skipped for the per-file size limit.`:'')+(totalSkips?` ${totalSkips} skipped for the total size limit.`:'');
  const sources=[],duplicateNotes=[],attachmentIssues=[...(savedFiles.some(f=>f.offline===false)||(state.draft.externalSources??[]).length||skippedKept?[outsideNotice]:[])],unsupportedActivities=(savedFiles.some(f=>f.offline===false)||(state.draft.externalSources??[]).length||skippedKept)?['song','alapana','kalpanaSwara']:[];
  // Song, alapana and kalpanaSwara are unread only when an outside attachment can carry notation (PDF, image or plain text, the same types the source loop admits as notation). Audio or video outside the app does not make them unread.
  const outsideNotationNames=[...savedFiles.filter(f=>f.offline===false).map(f=>f.originalName??f.name),...(state.draft.externalSources??[]).map(f=>f.originalName??f.name),...(state.draft.bundleSkipped??(state.draft.existing?state.lesson?.skippedAttachments:null)??[]).map(f=>f.name)].filter(Boolean);
  if(!outsideNotationNames.some(n=>OUTSIDE_NOTATION_TYPES.test(String(n))))unsupportedActivities.length=0;
  // v33l: explicit role map built before the duplicate check, so an identical text attachment with an explicit role is kept as a source.
  const mappedRoles={};
  for(const [key,role] of Object.entries(state.draft.roleChoices??{}))if(/^[a-f0-9]{64}$/.test(key)&&SOURCE_ROLES.includes(role)&&role!=='auto')mappedRoles[key]=role;
  if(SOURCE_ROLES.includes(state.draft.roleChoices?.note)&&state.draft.roleChoices.note!=='auto')mappedRoles.note=state.draft.roleChoices.note;
  hashInputs.forEach((input,index)=>{const key=input instanceof Blob?draftFileRoleKeys.get(input):input.sha256;const role=key?state.draft.roleChoices?.[key]:undefined;if(SOURCE_ROLES.includes(role)&&role!=='auto'&&digests[index]?.value)mappedRoles[digests[index].value]=role;});
  for(const source of grouped.values()){
    if(source.role==='personalTake'||/^audio\//i.test(source.type))continue;
    let identical=false;
    if(state.draft.originalText&&/\.(?:txt|text|md)$/i.test(source.originalName)&&source.blob.size<=16*1024*1024){ // Duplicate check is bounded by the per-file text limit: 16 MiB, the value of import.js EXTRACTION_LIMITS.fileBytes (inlined because this function is evaluated outside module scope). A larger text file is not compared and stays a source.
      try{identical=decodeSourceText(await source.blob.arrayBuffer())===state.draft.originalText;}catch{}
    }
    // v33l: an identical text attachment is a duplicate only when it has no explicit role; an explicit role is never dropped.
    const explicitRole=Object.prototype.hasOwnProperty.call(mappedRoles,source.sha256);
    if(identical&&!explicitRole)duplicateNotes.push(source.originalName);else if(/\.(?:pdf|png|jpe?g|webp|heic|gif|avif|txt|text|md)$/i.test(source.originalName))sources.push(source);else if(!/\.(?:wav|caf|m4a|mp3|aac|ogg|webm|mp4)$/i.test(source.originalName)){attachmentIssues.push(source.originalName+': original retained; this attachment format is not read as notation.');if(!['preservedNativeMetadata','nativeMetadata','sourceEditorialManifest','preservedSourceExample'].includes(source.role))unsupportedActivities.push('alapana','kalpanaSwara');}
  }
  if (!state.draft.originalText.trim() && !sources.length) throw new Error('Paste a note or add a source file first.');
  if (state.draft.ragaName && !findProfile(state.draft.ragaName, state.catalog)) throw new Error('This raga name is not in the nominal catalog. Leave it blank and declare explicit ascending/descending paths in your source instead.');
  // v33f: each source has a role. The note is id 'note'; an attachment is keyed by its file sha256. Explicit choices are kept in lesson.sourceRoles; auto choices are recomputed.
  // v33g: role choices become sha256-keyed roles. Saved sha256 choices are kept even when their original is not part of this preparation.
  // v34: audio is listed for its role (filename routing) but is not extracted; media entries never feed the Song tab.
  const mediaSources=[...grouped.values()].filter(source=>source.role!=='personalTake'&&(/^audio\//i.test(String(source.type??''))||/\.(?:wav|caf|m4a|mp3|aac|ogg|webm|mp4)$/i.test(String(source.originalName??''))));
  const roleSources=[{id:'note',name:state.draft.title,kind:'note',hasNotation:hasSongNotation(state.draft.originalText??'')},...sources.map(source=>({id:source.sha256,name:source.originalName,kind:'attachment'})),...mediaSources.map(source=>({id:source.sha256,name:source.originalName,kind:'attachment',media:true}))];
  // v33l: an empty role map means every source is Auto; saved lesson roles are not resurrected. Saved roles are the fallback only when the draft never seeded a role map.
  const savedRoles=state.draft.roleChoices===undefined?((state.draft.existing?state.lesson?.sourceRoles:null)??{}):mappedRoles;
  const {roleBySource,reasonBySource}=resolveSourceRoles(roleSources,savedRoles);
  const rolesChangedSinceSave=Boolean(state.draft.existing&&sourceRolesDiffer(state.lesson?.sourceRoles,explicitSourceRoles(roleBySource,reasonBySource)));
  const savedEdited=Boolean(state.draft.existing&&state.lesson?.sourceText!=null&&savedReadingEdited(state.lesson));
  // v34: an edited reading whose Song source is no longer the resolved Song source is re-prepared from originals; the edited text stays in history.
  const resolvedSongSource=songSourceFor(roleSources,roleBySource,reasonBySource);
  // Inline (not a helper) so the evaluated prepareSources copy in the validation harnesses carries it. Same rule as savedSongSourceIsStale in music.js.
  const savedSong=state.lesson?.songSource;
  const wrongSourceReading=Boolean(savedEdited&&savedSong&&typeof savedSong.id==='string'&&roleBySource[savedSong.id]!==undefined&&(roleBySource[savedSong.id]!=='song'||savedSong.id!==resolvedSongSource?.id));
  // v34: an unedited reading from an older reader is always read again from the originals.
  const olderUnedited=Boolean(state.draft.existing&&state.lesson?.sourceText!=null&&!savedEdited&&state.lesson.readingVersion!==READING_PARSER_VERSION);
  const reprepare=rolesChangedSinceSave||wrongSourceReading||olderUnedited;
  const referenceCount=roleSources.filter(source=>roleBySource[source.id]==='reference').length;
  if(referenceCount)attachmentIssues.push(`${referenceCount} source${referenceCount===1?' is':'s are'} set to reference only: kept with the lesson, not read, and no text from ${referenceCount===1?'it':'them'} reaches any activity.`);
  const attachmentBlocks=[];
  let extraction = state.preview?.extraction??{text:'',pages:[],studyContexts:[],files:[],issues:[]};
  if(deferAttachments)extraction={text:'',pages:[],studyContexts:[],files:sources.map(source=>({originalName:source.originalName,status:'deferred',unresolvedActivities:/\.(?:pdf|png|jpe?g|webp|heic|gif|avif)$/i.test(source.originalName)?['song','alapana','kalpanaSwara']:[]})),issues:sources.length?['Quick start: attached notation has not been read for music; text attachments are only compared with the note text. Selected files will be retained offline when you save. Descriptions of originals kept outside the app remain available. To read them later, open Original note and files, choose Prepare all activities from my sources. Supported PDF, image and plain-text attachments are attempted within reading limits; some may be skipped or partly read. Review the results, and verify any external originals and cache them first.'.concat(sources.some(source=>/\.(?:pdf|png|jpe?g|webp|heic|gif|avif)$/i.test(source.originalName))?(()=>{const unread=sources.filter(source=>/\.(?:pdf|png|jpe?g|webp|heic|gif|avif)$/i.test(source.originalName)).length;return ` Quick start is on: ${unread} attachment${unread===1?'':'s'} (PDFs/images) will not be read. Untick Quick start to read ${unread===1?'it':'them'}.`;})():'')]:[]};
  // v33n: a changed role invalidates a saved reading, edited or not: explicit roles are never overridden by reused text.
  const reusedReading=overrideText===null&&state.draft.existing&&state.draft.reviewText!=null&&!reprepare;
   if(reusedReading)extraction=state.draft.reviewExtraction??state.lesson.extraction??{text:'',pages:[],studyContexts:[],files:[],issues:[]};
  else if (overrideText === null) {
    if (sources.length) {
      // One extraction call per attachment: each block gets its own role marker. A reference-only attachment is not extracted.
      const parts = [];
      for (const source of sources) {
        const id = source.sha256, role = roleBySource[id], reason = reasonBySource[id];
        if (role === 'reference') { parts.push({ text: '', pages: [], studyContexts: [], files: [{ originalName: source.originalName, status: 'reference', unresolvedActivities: [] }], issues: [] }); continue; }
        checkCancelled();
        const part = await extractSources([source], { ocr: state.draft.useOCR ? recognizeLocal : undefined, signal });
        parts.push(part);
        attachmentBlocks.push({ marker: sourceRoleMarker(role, reason), text: removeSourceRoleSentinels(part.text ?? '') });
      }
      extraction = mergeExtractionParts(parts);
    }
     else extraction = { text: '', pages: [], studyContexts: [], files: [], issues: [] };
  }
  checkCancelled();
  // The note is the first block. Its marker appears only when it is not the default song source; each attachment block carries its role marker ('Source role: auto' keeps the existing detection).
  const noteRole=roleBySource.note, noteMarker=noteRole==='reference'?null:sourceRoleMarker(noteRole,reasonBySource.note);
  const noteBlock=noteRole==='reference'?'':[noteMarker&&noteMarker!==sourceRoleMarkerLine('auto')?noteMarker:null,removeSourceRoleSentinels(state.draft.originalText)].filter(Boolean).join('\n');
  const baseText=[noteBlock,...attachmentBlocks.filter(block=>block.text).map(block=>[block.marker,block.text].filter(Boolean).join('\n'))].filter(Boolean).join('\n\n');
  // v33j: the held reading has no marker lines. The engine text gets markers back from the layout that matches this reading.
  const baseLayout = sourceRoleLayoutOf(baseText);
  const readingText = overrideText ?? (reprepare ? baseLayout.text : sourceRoleLayoutOf(removeSourceRoleSentinels(state.draft.reviewText ?? baseLayout.text)).text);
  const keptLayout = state.preview ? sourceRoleLayoutOf(state.preview.sourceText ?? '').layout : (state.draft.existing && state.lesson ? (state.lesson.sourceRoleLayout ?? sourceRoleLayoutOf(state.lesson.sourceText ?? '').layout) : null);
  const useBaseLayout = (overrideText === null && (state.draft.reviewText == null || reprepare)) || !keptLayout;
  const text = applySourceRoleLayout(readingText, useBaseLayout ? baseLayout.layout : keptLayout);
  // readingBaseText is the unedited composition the reading was prepared from; a later edit compares against it.
  const strippedLesson = value => typeof value === 'string' ? sourceRoleLayoutOf(value).text : undefined;
  const readingBaseText = reusedReading ? strippedLesson(state.lesson?.readingBaseText) : (overrideText!==null ? (strippedLesson(state.preview?.readingBaseText) ?? (state.draft.existing ? strippedLesson(state.lesson?.readingBaseText) : undefined)) : baseLayout.text);
  // Partial extraction is a reading-quality state, not proof that every study activity is unresolved.
  // Explicit unresolved flags and identified source-study activities still block generated substitutes.
  const unresolvedActivities = [...new Set([...unsupportedActivities,...extraction.files.flatMap(f=>f.unresolvedActivities??[]),...extraction.files.flatMap(f=>f.studyActivityHints??[])])];
  const savedProfile=state.draft.existing&&!state.draft.ragaName&&(hasUnsupportedContextRules(state.lesson.profile)||(!profileDeclarations(text).hasDeclarations&&state.lesson.profile?.ascending?.length&&state.lesson.profile?.descending?.length))?state.lesson.profile:null;
  let result = prepareLesson({ includeLegacyVarisais:false, title: state.draft.title, sourceText: text, ragaName: state.draft.ragaName,...(savedProfile?{profile:savedProfile}:{}), settings: state.draft.existing ? state.lesson.settings : DEFAULT_SETTINGS, unresolvedActivities, manualLyrics: state.draft.existing ? state.lesson.manualLyrics : undefined, lowercaseMode: state.draft.lowercaseMode ?? 'display' }, state.catalog, {notationStyle: state.draft.notationStyle ?? (state.draft.existing ? state.lesson?.notationStyle : undefined), smartOctaveFlow: state.draft.smartOctaveFlow ?? (state.draft.existing ? state.lesson?.smartOctaveFlow : undefined), octaveOverrides: state.draft.existing ? (state.lesson?.octaveOverrides ?? {}) : {} });
  if(state.draft.existing&&state.draft.ragaName&&hasUnsupportedContextRules(state.lesson.profile))result.issues.push('Your selected nominal catalog profile is used for this draft; the saved profile’s contextual restrictions are not applied. Review this override before saving.');
  // Original declaration readers must never reinstate notation removed by a corrected reading.
  const originalReading = readingBaseText ?? [state.draft.originalText, extraction.text].filter(Boolean).join('\n\n');
  // v33l: declared studies follow the source role, inside prepareSources so the evaluated copy in the validation harnesses carries it. An explicit
  // Scale-only, Song or Reference role gives no declared study; an explicit Alapana or Kalpana role keeps only its own activity. Auto sources are unchanged.
  const declaredByRole = (pages, studyContexts) => {
    const ROLE_STUDY_ACTIVITY = { alapana: 'alapana', kalpana: 'kalpanaSwara' };
    const roleOf = sha => (typeof sha === 'string' && reasonBySource[sha] === 'user' && Object.prototype.hasOwnProperty.call(roleBySource, sha)) ? roleBySource[sha] : 'auto';
    const groups = new Map([['auto', { pages: [], studyContexts: [] }]]);
    const groupFor = role => { if (!groups.has(role)) groups.set(role, { pages: [], studyContexts: [] }); return groups.get(role); };
    for (const page of pages ?? []) groupFor(roleOf(page?.sha256)).pages.push(page);
    for (const context of studyContexts ?? []) groupFor(roleOf(context?.sha256)).studyContexts.push(context);
    const phrases = [], issues = [];
    for (const [role, group] of groups) {
      if (role !== 'auto' && !ROLE_STUDY_ACTIVITY[role]) continue;
      const found = extractDeclaredStudies(group.pages, result.profile, result.settings, group.studyContexts);
      phrases.push(...found.phrases.filter(phrase => role === 'auto' || phrase.activity === ROLE_STUDY_ACTIVITY[role]));
      issues.push(...found.issues);
    }
    return { phrases, issues: [...new Set(issues)] };
  };
  const declared = readingText === originalReading
     ? declaredByRole(extraction.pages, extraction.studyContexts??[])
    : {phrases:[], issues:['Corrected reading is active. Original PDF declaration studies were not re-added; use explicit notation in the corrected reading or read the originals again.']};
  const sourceActivityCounts = new Map();
  for (const phrase of declared.phrases) sourceActivityCounts.set(phrase.activity, (sourceActivityCounts.get(phrase.activity) ?? 0) + 1);
  if (declared.phrases.length) {
    const sourceActivities = new Set(sourceActivityCounts.keys());
    result.phrases = [...result.phrases.filter(p => !(p.generated && sourceActivities.has(p.activity))), ...declared.phrases];
  }
  result.issues.push(...declared.issues);
  state.draft.previewID??=crypto.randomUUID();
  result=(await alignImportedExercises({...result,title:state.draft.title,id:state.draft.existing?state.lesson.id:state.draft.previewID},await exerciseTemplates(),state.catalog)).lesson;
  checkCancelled();
  const hasSongPractice = result.phrases.some(phrase => phrase.activity === 'song' || phrase.songExercise);
  // Song-notation sources only partly read: extracted files whose reading flagged song, plus outside PDF/image sources when the outside-app marking flagged song.
  // Not read: deferred by Quick start, or stored outside the app. Partly read: extracted, with song reading unresolved.
  const songNotReadCount = extraction.files.filter(f => f.status === 'deferred' && (f.unresolvedActivities ?? []).includes('song')).length
    + (unsupportedActivities.includes('song') ? outsideNotationNames.filter(n => OUTSIDE_NOTATION_TYPES.test(String(n))).length : 0);
  const songPartlyReadCount = extraction.files.filter(f => f.status !== 'deferred' && (f.unresolvedActivities ?? []).includes('song')).length;
  const songUnreadCount = songNotReadCount + songPartlyReadCount;
  const unresolvedNotice = /^(song|alapana|kalpanaSwara): imported source extraction is unresolved; no generated substitute will replace that material\.$/;
  result.issues = result.issues.map(issue => {
    const match = unresolvedNotice.exec(issue);
    if (!match) return issue;
    if (match[1] === 'song') {
      // The count notice follows the pinned "attached song material was not fully read" wording (browser_qa.mjs expects that phrase in every song-uncertainty issue).
      // Counts are split by state: not read (deferred or outside the app) versus only partly read. No claim is made about what plays.
      const plural = n => n === 1 ? '' : 's';
      const notReadPart = songNotReadCount > 0
        ? `${songNotReadCount} attached song-notation source${plural(songNotReadCount)} ${songNotReadCount === 1 ? 'was' : 'were'} not read (stored outside the app or deferred by Quick start)`
        : '';
      const partlyPart = songPartlyReadCount > 0
        ? `${songPartlyReadCount} attached song-notation source${plural(songPartlyReadCount)} ${songPartlyReadCount === 1 ? 'was' : 'were'} only partly read`
        : '';
      const countBody = notReadPart && partlyPart ? `${notReadPart} and ${partlyPart}` : (notReadPart || partlyPart);
      const partly = countBody
        ? `attached song material was not fully read: ${countBody}`
        : 'attached song material was not fully read';
      return hasSongPractice
        ? `song: ${partly}; song-bound practice identified in the current reading remains available. No substitute was added for unread attachment content.`
        : `song: ${partly}; no song practice was identified in the current reading. The original remains available for later review.`;
    }
    const count = sourceActivityCounts.get(match[1]);
    if (!count) return issue;
    const plural = count === 1 ? '' : 's';
    return match[1] + ': ' + count + ' source-derived draft' + plural + (count === 1 ? ' is' : ' are') +
      ' available, but the reading is not fully confirmed. These drafts are provisional; no generated substitute was added.';
  });
  state.draft.sourceRoles=mappedRoles;
  state.preview = { ...result, sourceText: text, extraction, ...(typeof readingBaseText==='string'?{readingBaseText}:{}), sourceRoles: explicitSourceRoles(roleBySource,reasonBySource), songSource: songSourceFor(roleSources,roleBySource,reasonBySource), readingVersion: reusedReading ? (state.lesson?.readingVersion ?? null) : READING_PARSER_VERSION, issues: [...(state.draft.bundleIssues??[]),...(wrongSourceReading?['Re-prepared from originals: the Song source changed. Your earlier reading is saved under History when you save this preparation.']:[]),...(reusedReading?['Saved reviewed text and its recorded extraction were reused. The original files were not extracted again; uncheck the saved-reading option to extract them again.']:[]),...(savedProfile?['Saved raga paths were reused because no plain-text raga/path declaration was recognized in the sources. The new preparation remains a draft.']:[]),...(duplicateNotes.length?['Text files identical to the pasted note were retained without repeating their notation: '+duplicateNotes.join(', ')]:[]),...attachmentIssues,...extraction.issues, ...result.issues] };
  state.view = 'preview'; render(); window.scrollTo(0, 0);
}
async function savePrepared() {
  captureDraft();if(state.draft.reviewText!==sourceRoleLayoutOf(state.preview.sourceText).text){await prepareSourcesAndStopOCR(state.draft.reviewText);toast('Reading updated. Review the new choices and notices, then save this preview.');return;}
  const result = state.preview, draft = state.draft;
  const versionID=crypto.randomUUID(),settings={ ...result.settings, gamakaMode: draft.existing ? state.lesson.settings.gamakaMode ?? 'plain' : 'plain' };
  const variantStates={...(draft.existing?state.lesson.variantStates??{}:{})};
  if(draft.existing&&state.lesson.activeVariantID)variantStates[state.lesson.activeVariantID]={settings:state.lesson.settings,selections:state.lesson.selections,currentActivity:state.lesson.currentActivity};
  const variant={id:versionID,name:'Web preparation · '+new Date().toLocaleString(),profile:result.profile??null,phrases:result.phrases,kind:'web',source:'New unconfirmed preparation; earlier versions are retained.'};
  const lesson = { ...(draft.existing ? state.lesson : {}), id: draft.existing ? state.lesson.id : draft.previewID, title: draft.title, lowercaseMode: result.lowercaseMode, lowercaseExplicit: draft.lowercaseExplicit === true, ...(typeof result.readingBaseText==='string'?{readingBaseText:sourceRoleLayoutOf(result.readingBaseText).text}:{}), sourceRoles: result.sourceRoles ?? {}, songSource: result.songSource ?? null, originalText: removeSourceRoleSentinels(draft.originalText), sourceText: sourceRoleLayoutOf(result.sourceText).text, sourceRoleLayout: sourceRoleLayoutOf(result.sourceText).layout, readingVersion: result.readingVersion ?? null, profile: result.profile ?? null, phrases: result.phrases, settings, issues: result.issues, extraction: result.extraction, selections: {}, variants:draft.existing?state.lesson.variants??[]:[],activeWebVersion:{id:versionID,name:variant.name},activeVariantID:versionID,variantStates,draft:false,currentActivity: draft.existing ? state.lesson.currentActivity : 'varisai', createdAt: draft.existing ? state.lesson.createdAt : new Date().toISOString(), updatedAt: new Date().toISOString() };
  let id = lesson.id;
  if(draft.noteImportOrigin)lesson.noteImportOrigin=structuredClone(draft.noteImportOrigin);
  // v32: the unaligned lyric lines of this preparation (song-level, never attached to events). Manual lyrics are kept by the spread above.
  lesson.unalignedLyrics=structuredClone(result.unalignedLyrics??[]);
  lesson.unalignedLyricsNotShown=Number.isInteger(result.unalignedNotShown)?result.unalignedNotShown:0;
  // v33b: lyric-like lines of this song that could not be paired (a generic count, never the text).
  lesson.unpairedLyricLikeCount=Number.isInteger(result.unpairedLyricLikeCount)?result.unpairedLyricLikeCount:0;
  // v36 B2: notation options, octave overrides (kept across re-preparation) and the dialect report of this preparation.
  Object.assign(lesson, {notationStyle: ['auto','kriti','case-octave','equal'].includes(draft.notationStyle ?? lesson.notationStyle) ? (draft.notationStyle ?? lesson.notationStyle) : 'auto', smartOctaveFlow: (draft.smartOctaveFlow ?? lesson.smartOctaveFlow) !== false}, {octaveOverrides: draft.existing ? (state.lesson.octaveOverrides ?? {}) : {}, dialect: result.dialect ?? null, octaveFlow: result.octaveFlow ?? null});
  // A new note import replaces the skipped list (an empty list removes it); otherwise the saved lesson's list is kept by the spread above.
  if(draft.bundleSkipped){if(draft.bundleSkipped.length)lesson.skippedAttachments=structuredClone(draft.bundleSkipped);else delete lesson.skippedAttachments;}
  const aligned=await alignImportedExercises(lesson,await exerciseTemplates(),state.catalog);
  const saved=await state.store.saveLessonWithFiles(jsonClone(aligned.lesson),[...draft.files,...(draft.externalSources??[])]);id=saved.lesson.id;
  state.lessons=[saved.lesson,...(state.lessons??[]).filter(l=>l.id!==id)];state.view='library';state.retainedDraft=null;state.draft=null;state.preview=null;state.noteImport=null;await state.store.requestPersistence().catch(()=>false); await openLesson(id); toast('Your sources and prepared journey are saved on this device.'+(saved.lesson.skippedAttachments?.length?' '+skippedSentence(saved.lesson.skippedAttachments)+' Keep the complete original ZIP in Files or iCloud Drive to keep them.':''));
}
async function saveLessonFields(changes) {
  let next=repairFoundationRangeWarnings({ ...state.lesson, ...changes, updatedAt: new Date().toISOString() }).lesson;
  state.alignmentIssues??={};
  try{next=(await alignImportedExercises(next,await exerciseTemplates(),state.catalog)).lesson;delete state.alignmentIssues[next.id];}
  catch(error){state.alignmentIssues[next.id]=error.message;}
  state.lesson = normalizeLessonView(await state.store.saveLesson(next));
}
async function chooseActivity(activity) {
  stopForNavigation(); document.body?.classList?.remove('edit-octave'); await saveLessonFields({ currentActivity: activity }); render(); window.scrollTo(0, 0);
}
async function listen() {
  if(state.recording){toast('Stop and save your recording before listening.');return;}
  // Shares the label's decision: during an active whole song (running, loading the next phrase, or paused) this stops the song and starts no phrase.
  const action = listenAction(player);
  if (action !== 'play-phrase') { player.stop(); return; }
  const phrase = selectedPhrase(); if (!phrase) return;
  const gate = alignmentGate(phrase); if (gate) { toast(gate, true); return; }
  const button = document.querySelector('#listen'); button.textContent = 'Loading clarinet…'; button.disabled = true;
  try {
    const playback = buildPlayback(phrase, readRepeatCount());
    if (playback.issues.length) toast(playback.issues.join(' '));
    if (playback.motion !== null) { const motion=document.querySelector('#motion-status');if(motion)motion.textContent=playback.motion; }
    await player.play(playback.reference, playback.settings);
  } catch (error) { player.stop(); toast(error.message, true); }
  finally { if (button.isConnected) { button.disabled = false; updatePlayerState(); } }
}
function alignmentGate(phrase) {
  return phrase.songExercise && state.alignmentIssues?.[state.lesson.id] ? 'Exercise update needs attention before playback: ' + state.alignmentIssues[state.lesson.id] : null;
}
function readRepeatCount() {
  const repeatCount = Number(document.querySelector('#repeat-count')?.value ?? state.lesson.repeatCounts?.[state.lesson.currentActivity] ?? 1);
  if (!Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 100) throw new Error('Choose 1 to 100 total plays.');
  return repeatCount;
}
// Shared by Listen and Play whole song: generated-study guard, practice settings and reference build, with the same movement rules.
function buildPlayback(phrase, repeatCount) {
  const generatedIssue = phrase.generated ? generatedStudyIssue(phrase, phrase.profile ?? state.lesson.profile, repeatCount) : null;
  if (generatedIssue) throw new Error(generatedIssue);
  const settings = { ...state.lesson.settings, gamakaMode:phrase.songExercise||state.lesson.foundationFamily?'plain':state.lesson.settings.gamakaMode, repeatCount, bpm: state.lesson.settings.tempoOverride ? state.lesson.settings.bpm : phrase.bpm ?? state.lesson.settings.bpm };
  const playback = { reference: foundationReference(phrase, state.lesson.foundationDensity ?? 1), settings, issues: [], motion: null };
  if (settings.gamakaMode && settings.gamakaMode !== 'plain' && state.lesson.profile) {
    // Same availability status as the Reference style control: a disabled option, or one whose check cannot run, leaves playback plain.
    const allowed = movementOptionStatus(phrase, settings.gamakaMode).available;
    const proposal = allowed ? proposeContours(playback.reference, phrase.profile ?? state.lesson.profile, settings.gamakaMode, settings) : { phrase: playback.reference, appliedRuleIDs: [] };
    playback.reference = proposal.phrase;
    // Reference style notices (unavailable reasons, no-match, draft note) are explained inline in the Pitch movement card and by the motion line.
    // None of them is a playback issue, so no Reference style notice is ever toasted.
    playback.issues = [];
    playback.motion = proposal.appliedRuleIDs.length ? `Draft movement · ${proposal.appliedRuleIDs.length} applied proposals${phrase.events.some(e=>e.contour?.length)?' · source curves retained':''}` : phrase.events.some(e=>e.contour?.length||e.expressions?.length||e.nativeExpressions?.length) ? movementLabel(phrase) : 'No proposal matched · plain reference';
  }
  return playback;
}
function updatePlayerState() {
  const button = document.querySelector('#listen');
  const action = listenAction(player);
  if(button?.disabled&&action==='play-phrase')return;
  if (button) button.textContent = action === 'play-phrase' ? '▶ Listen' : '■ Stop';
  if (player.state !== 'playing') {
    document.querySelectorAll('.note.is-current').forEach(n => n.classList.remove('is-current'));
    document.querySelectorAll('.lyric-seg.is-current').forEach(n => n.classList.remove('is-current'));
    const progress = document.querySelector('#progress-fill'); if (progress) progress.style.width = '0%';
    const elapsed = document.querySelector('#elapsed'); if (elapsed) elapsed.textContent = '';
    const repeats = document.querySelector('#repeat-label'); if (repeats) repeats.textContent = '';
  }
}
const WHOLE_SONG_REPEATS = 1;
// Shown while the whole song is idle. Times to play is not applied to whole-song playback.
const WHOLE_SONG_NOTE = 'Each phrase plays once. Times to play applies to Listen.';
const wholeSong = { token: 0, items: null, index: 0, total: 0, startedAt: null };
// Adds or removes the Show lyrics checkbox when a whole-song phrase switch changes whether the phrase has lyrics.
function syncLyricToggle(phrase) {
  const existing = document.querySelector('#lyric-toggle-row');
  const markup = lyricToggleMarkup(phrase, state.showLyrics !== false);
  if (!markup) { existing?.remove(); return; }
  if (!existing) (document.querySelector('.notes-label') ?? document.querySelector('.notes'))?.insertAdjacentHTML('beforebegin', markup);
}
// v32e: saves (or removes) one song row's manual lyric. Stored in lesson.manualLyrics by the row's lyricKey, then applied to the row in place.
// A rejected text keeps the saved state and shows the reason beside the form.
async function saveManualLyric(clear) {
  const phraseID = document.querySelector('#manual-lyric-form')?.dataset.phraseId ?? document.querySelector('#clear-manual-lyric')?.dataset.phraseId;
  const phrases = [...(state.lesson.phrases ?? [])], index = phrases.findIndex(p => p.id === phraseID);
  if (index < 0 || phrases[index].lyricKey === undefined) { state.manualLyricError = { phraseId: phraseID, reason: 'This phrase cannot take a manual lyric.' }; render(); return; }
  const phrase = phrases[index], manual = { ...(state.lesson.manualLyrics ?? {}) };
  let next;
  if (clear) { next = clearManualLyric(phrase); delete manual[phrase.lyricKey]; }
  else {
    const text = document.querySelector('#manual-lyric-text')?.value ?? '';
    const result = applyManualLyric(phrase, text);
    if (!result.ok) { state.manualLyricError = { phraseId: phraseID, reason: result.reason }; render(); return; }
    next = result.phrase; manual[phrase.lyricKey] = text.trim();
  }
  phrases[index] = next; state.manualLyricError = null;
  // v32f: a combined phrase built from this row is updated in the same save, so it shows the change immediately and after reload.
  await saveLessonFields({ phrases: refreshCombinedLyrics(phrases), manualLyrics: manual });
  render();
  toast(clear ? 'Manual lyric removed. The extracted lyric, if any, is shown again.' : 'Manual lyric saved for this phrase.');
}
// v34c: the .notes container carries the lyric tier (1, 2b or 3) so the tile layout can be checked; removed for phrases without a tier.
function setNotesTier(notes, phrase) {
  if (phrase && phrase.lyricTier !== undefined && phrase.lyricTier !== null) notes.dataset.lyricTier = String(phrase.lyricTier);
  else delete notes.dataset.lyricTier;
}
// Session-only choice (not persisted). Hides or shows lyric rows without re-rendering the notation.
function setLyricsShown(shown) {
  state.showLyrics = shown;
  document.querySelector('.notes')?.classList.toggle('lyrics-hidden', !shown);
  rebuildLyricNotes(shown);
}
// Re-renders the lyric tiles so accessible names and title text include lyric text only while lyrics are shown (no stale labels in either direction).
// The current-playback highlight (data-note, data-lyric-seg) is restored after the rebuild.
function rebuildLyricNotes(shown) {
  setLyricsVisible(shown);
  const notes = document.querySelector('.notes'), phrase = state.currentPhrase;
  if (!notes || !phrase || !notes.classList.contains('lyric-notes')) return;
  const currentTiles = [...notes.querySelectorAll('[data-note].is-current')].map(n => n.dataset.note);
  const currentSegments = [...notes.querySelectorAll('[data-lyric-seg].is-current')].map(s => s.dataset.lyricSeg);
  notes.innerHTML = noteMarkup(phrase);
  notes.className = notesClass(phrase, shown);
  setNotesTier(notes, phrase);
  notes.querySelectorAll('[data-note]').forEach(n => n.classList.toggle('is-current', currentTiles.includes(n.dataset.note)));
  notes.querySelectorAll('[data-lyric-seg]').forEach(s => s.classList.toggle('is-current', currentSegments.includes(s.dataset.lyricSeg)));
}
// Shows one phrase in the existing notation, caption and picker without re-rendering the journey.
// v32g: the swara-only status line and the manual lyric editor are rebuilt for the shown phrase, so a save always targets the row on screen.
function refreshSongRowControls(phrase) {
  document.querySelector('#lyric-status')?.remove();
  const status = lyricStatusMarkup(phrase);
  if (status) document.querySelector('.notes-label')?.insertAdjacentHTML('beforebegin', status);
  document.querySelector('details.manual-lyric')?.remove();
  document.querySelector('#manual-lyric-note')?.remove();
  const editor = manualLyricMarkup(phrase, esc, state.manualLyricError);
  if (editor) document.querySelector('.source-info')?.insertAdjacentHTML('afterend', editor);
}
function showPhraseInPlace(phrase, playback) {
  const picker = document.querySelector('#phrase-choice');
  if (picker && [...picker.options].some(option => option.value === phrase.id)) picker.value = phrase.id;
  const notes = document.querySelector('.notes'); if (notes) { notes.innerHTML = noteMarkup(phrase); notes.className = notesClass(phrase, state.showLyrics !== false); setNotesTier(notes, phrase); }
  syncLyricToggle(phrase);
  refreshSongRowControls(phrase);
  const source = document.querySelector('.source-info'); if (source) source.textContent = stripFootnoteMarkers(phrase.source || 'Retained source; unconfirmed interpretation.');
  const caption = document.querySelector('#playback-label'); if (caption) caption.innerHTML = playbackCaption(phrase);
  const motion = document.querySelector('#motion-status'); if (motion) motion.textContent = playback?.motion ?? movementLabel(phrase);
  state.currentPhrase = phrase;
}
function showWholePhrase(index) {
  const items = wholeSong.items; if (!items) return;
  wholeSong.index = index; wholeSong.total = items.length;
  showPhraseInPlace(items[index].phrase, items[index].playback);
  updateWholeControls();
}
// Plays every phrase of the open activity once, in order. Every phrase is validated before the first note.
async function playWholeSong() {
  if (state.recording) { toast('Stop and save your recording before listening.'); return; }
  if (player.sequenceStatus !== 'idle') {
    // A second Play click within the double-click window after a start is ignored, so a double click does not start and stop the song.
    if (isRepeatActivation(wholeSong.startedAt, performance.now())) return;
    player.stop(); return;
  }
  const phrases = availablePhrases(state.lesson.currentActivity || 'varisai');
  if (!phrases.length) { toast('No playable phrases in this activity yet.', true); return; }
  let items; const issues = [];
  try {
    items = phrases.map(phrase => {
      const gate = alignmentGate(phrase); if (gate) throw new Error(gate);
      const playback = buildPlayback(phrase, WHOLE_SONG_REPEATS);
      makeTimeline(playback.reference, playback.settings);
      issues.push(...playback.issues);
      return { phrase, playback };
    });
  } catch (error) { toast(error.message, true); return; }
  if (issues.length) toast([...new Set(issues)].join(' '));
  const token = ++wholeSong.token;
  wholeSong.items = items; wholeSong.index = 0; wholeSong.total = items.length; wholeSong.startedAt = performance.now();
  const sequence = player.playSequence(items.map(({ playback }) => ({ phrase: playback.reference, settings: playback.settings })), { onPhrase: ({ index }) => showWholePhrase(index) });
  updateWholeControls();
  try { await sequence; }
  catch (error) { player.stop(); toast(error.message, true); }
  finally {
    if (wholeSong.token === token) {
    wholeSong.items = null;
    // render() rebuilds the footer and disables Pause; keep keyboard focus on the Play whole song control when it was on either whole-song control.
    const keepFocus = ['play-whole', 'pause-whole'].includes(document.activeElement?.id);
    if (state.view === 'journey') render(); else updateWholeControls();
    if (keepFocus && state.view === 'journey') document.getElementById('play-whole')?.focus({ preventScroll: true });
  }
  }
}
function toggleWholePause() {
  if (player.sequenceStatus === 'playing') player.pause();
  else if (player.sequenceStatus === 'paused') player.resume();
  updateWholeControls();
}
function updateWholeControls() {
  const status = player.sequenceStatus, play = document.querySelector('#play-whole'), pause = document.querySelector('#pause-whole'), text = document.querySelector('#whole-status');
  if (play) { play.textContent = status === 'idle' ? '▶ Play whole song' : '■ Stop whole song'; play.setAttribute('aria-pressed', String(status !== 'idle')); }
  if (pause) { pause.disabled = status === 'idle'; pause.textContent = status === 'paused' ? 'Resume' : 'Pause'; }
  if (text) text.textContent = status === 'idle' ? WHOLE_SONG_NOTE : `${status === 'paused' ? 'Paused at' : 'Playing'} phrase ${wholeSong.index + 1} of ${wholeSong.total}`;
}
function showSettings() {
  if(state.recording){toast('Stop and save your recording before changing practice settings.');return;}
  player.stop(); const settings = state.lesson.settings, displayBPM=effectiveBPM(selectedPhrase()), dialog = document.querySelector('#settings-dialog');
  const templateTala=Boolean(state.lesson.foundationFamily||selectedPhrase()?.songExercise||(state.lesson.currentActivity==='varisai'&&state.lesson.varisaiFamily&&state.lesson.varisaiFamily!=='source'));
  dialog.innerHTML = `<form id="settings-form"><div class="dialog-top"><h2 id="settings-title">Your practice settings</h2><button class="text-button" type="button" id="close-settings">Done</button></div><div class="field-grid"><div class="field"><label for="tonic-hz">Sa / tonic (Hz)</label><input id="tonic-hz" type="number" min="20" max="2000" step="0.01" value="${esc(settings.tonicHz)}" required><small>C♯4 = 277.18 Hz</small></div><div class="field"><label for="tempo-bpm">Tempo (BPM)</label><input id="tempo-bpm" type="number" min="20" max="400" step="0.1" value="${esc(displayBPM)}" required><small>Uncheck “Use source tempos” to set your own tempo.</small></div></div><div class="field-grid"><div class="field"><label for="tala-count">Pulses per cycle</label><input id="tala-count" ${templateTala?'disabled':''} type="number" min="1" max="128" step="1" value="${esc(effectiveCount(selectedPhrase()))}" required><small>Your saved cycle: ${esc(settings.count)} pulses</small></div><div class="field"><label for="practice-speed">Playback multiplier</label><select id="practice-speed">${[...new Set([0.5, 0.75, 1, 1.5, 2, settings.speed ?? 1])].sort((a,b)=>a-b).map(n => `<option value="${n}" ${settings.speed === n || n === 1 && !settings.speed ? 'selected' : ''}>${n}×</option>`).join('')}</select></div></div><div class="field"><label><input style="width:auto;min-height:auto;margin-right:7px" type="checkbox" id="source-tempo" ${settings.tempoOverride?'':'checked'}>Use source tempos when available</label></div><div class="field"><label><input style="width:auto;min-height:auto;margin-right:7px" type="checkbox" id="range-check" ${settings.range ? 'checked' : ''}>Keep generated varisais within ${settings.range?esc(settings.range.map(n=>Number(n).toFixed(2)).join('–'))+' Hz':'G♯3–G♯5'}</label><small>This is your preferred range, not a measured comfortable range. Imported source registers are never folded.</small></div><div class="button-row">${button('Save settings', 'save-settings', false, 'type="submit"')}</div><p class="quiet small-spacer">Timing and pitch movement remain drafts. Alapana playback uses provisional source durations, not a guru’s measured performance.</p></form>`;
  dialog.showModal();const localError=localDialogError(dialog); bind('close-settings', () => dialog.close());
  const sourceTempo=dialog.querySelector('#source-tempo'),tempoInput=dialog.querySelector('#tempo-bpm');tempoInput.disabled=sourceTempo.checked;sourceTempo.addEventListener('change',()=>{tempoInput.disabled=sourceTempo.checked;});
  dialog.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();localError.clear();
    try {
      const sourceTempo=dialog.querySelector('#source-tempo').checked;
      const settings = normalizedSettings({ ...state.lesson.settings, tonicHz: Number(dialog.querySelector('#tonic-hz').value), bpm: sourceTempo?state.lesson.settings.bpm:Number(dialog.querySelector('#tempo-bpm').value), count: templateTala?state.lesson.settings.count:Number(dialog.querySelector('#tala-count').value), speed: Number(dialog.querySelector('#practice-speed').value), range: dialog.querySelector('#range-check').checked ? state.lesson.settings.range ?? [207.65, 830.61] : null, tempoOverride: !sourceTempo });
      await saveLessonFields({ settings }); dialog.close(); render(); toast('Practice settings saved.');
    } catch (error) { localError.show(error);toast(error.message, true); }
  });
}
async function showHistory(){
  const records=await state.store.getPreparationHistory(state.lesson.id),dialog=document.querySelector('#settings-dialog');
  dialog.innerHTML=`<div class="dialog-top"><h2 id="settings-title">Earlier preparations</h2><button class="text-button" id="close-history">Done</button></div><p class="quiet small-spacer">Restore a snapshot as a new selectable version. The current version and source files remain retained.</p>${records.map((record,i)=>{const s=record.snapshot??record;return `<div class="source-file spacer"><span>${esc(record.savedAt??s.savedAt??'Earlier snapshot')}<br><small>${s.phrases?.length??0} phrases · ${esc(s.profile?.name??'No raga')}</small></span><button class="text-button" data-history="${i}">Restore as new version</button></div>`;}).join('')}`;
  dialog.showModal();const localError=localDialogError(dialog);bind('close-history',()=>dialog.close());
  dialog.querySelectorAll('[data-history]').forEach(b=>b.addEventListener('click',async()=>{
    localError.clear();try{const s=records[Number(b.dataset.history)].snapshot??records[Number(b.dataset.history)],id=crypto.randomUUID();
      const variant={id,name:'Restored preparation · '+new Date().toLocaleString(),profile:s.profile??null,phrases:s.phrases??[],kind:'web',source:'Retained preparation snapshot; interpretation remains a draft.'};
      const variantStates={...(state.lesson.variantStates??{})};if(state.lesson.activeVariantID)variantStates[state.lesson.activeVariantID]={settings:state.lesson.settings,selections:state.lesson.selections,currentActivity:state.lesson.currentActivity};await saveLessonFields({originalText:s.originalText??state.lesson.originalText,sourceText:s.sourceText??s.originalText??state.lesson.sourceText,issues:s.issues??[],extraction:s.extraction??null,profile:variant.profile,phrases:variant.phrases,settings:s.settings??state.lesson.settings,selections:s.selections??{},currentActivity:s.currentActivity??state.lesson.currentActivity,variantStates,activeWebVersion:{id,name:variant.name},activeVariantID:id});dialog.close();render();toast('Earlier preparation restored as a new version.');
    }catch(error){localError.show(error);toast(error.message,true);}
  }));
}
async function recordTake() {
  if(state.recording){state.recording.stop();return;}
  const capturePending=await readPendingCaptures();if(state.captureError)throw new Error('Capture storage is unavailable. Import a recording from Files instead.');if(capturePending.length)throw new Error('Recover or separately export your interrupted capture before starting another take.');
  player.stop();
  const phrase=selectedPhrase(),lessonID=state.lesson.id,phraseID=phrase?.id??null;
  state.recording=await beginCapture({role:'personalTake',lessonID,phraseID,activity:state.lesson.currentActivity,settings:jsonClone(state.lesson.settings),practiceContext:{referenceStyle:phrase?.songExercise||state.lesson.foundationFamily?'plain':state.lesson.settings.gamakaMode??'plain',referenceTitle:phrase?.title??null,ragaName:state.lesson.profile?.name??null,exercise:phrase?.songExercise?{family:phrase.foundationFamily,number:phrase.foundationExercise,version:phrase.foundationVersion??null,generatorVersion:phrase.generatorVersion}:null,referenceBPM:effectiveBPM(phrase),pulsesPerCycle:effectiveCount(selectedPhrase()),playbackMultiplier:state.lesson.settings.speed??1,notesPerPulse:(state.lesson.foundationFamily||selectedPhrase()?.songExercise)?state.lesson.foundationDensity??1:null,rendering:(state.lesson.foundationFamily||selectedPhrase()?.songExercise)?state.lesson.practiceRendering??'swaras':null,plannedPlays:state.lesson.repeatCounts?.[state.lesson.currentActivity]??1}},{
    onReady:async(id,interrupted)=>{try{await recoverRecording(id,interrupted);}catch(error){toast(error.message,true);}finally{state.recording=null;state.pending=await readPendingCaptures();render();}},
    onError:async error=>{toast(error.message,true);state.recording=null;state.pending=await readPendingCaptures();render();}
  });
  render();toast('Recording. Completed chunks are saved locally; tap Stop and save recording when finished.');
}
async function recoverRecording(id,interrupted=true){
  const {file,metadata}=await captureFile(id),lesson=await state.store.getLesson(metadata.lessonID);
  if(!lesson)throw new Error('The source lesson is unavailable. Keep this capture until its library is restored.');
  const expected=await sha256(file);file.role='personalTake';
  const saved=await state.store.saveLessonWithFiles({...lesson,takes:[...(lesson.takes??[]).filter(t=>t.captureID!==id),{role:'personalTake',sha256:expected,captureID:id,name:file.name,phraseID:metadata.phraseID,activity:metadata.activity,settings:metadata.settings,...(metadata.practiceContext===undefined?{}:{practiceContext:metadata.practiceContext}),createdAt:metadata.createdAt,interrupted}]},[file]);
  const checked=saved.files.find(f=>f.sha256===expected),stored=checked?await state.store.getBlob(checked.id):null;if(!checked||checked.sha256!==expected||!stored||await sha256(stored)!==expected)throw new Error('Capture save could not be verified. Its completed chunks remain retained.');
  await forgetSavedCapture(id);
  if(state.lesson?.id===lesson.id){state.lesson=normalizeLessonView(saved.lesson);state.files=await state.store.getFiles(lesson.id);}
  state.pending=await readPendingCaptures();toast(interrupted?'Completed capture chunks recovered; the final part may be missing.':'Recording saved. Include it in your next backup.');
}
function localDialogError(dialog,id='dialog-error'){
 let node=dialog.querySelector('#'+id);if(!node){node=document.createElement('p');node.id=id;node.className='quiet';dialog.append(node);}node.setAttribute('role','alert');node.setAttribute('aria-live','assertive');node.tabIndex=-1;node.hidden=true;
 const clear=()=>{node.textContent='';node.hidden=true;};dialog.addEventListener('close',clear,{once:true});
 return {clear,show(error){if(dialog.open&&node.isConnected&&dialog.contains(node)){node.textContent=error.message||'The action could not finish. Your saved sources remain unchanged.';node.hidden=false;node.focus();}}};
}
// Sentence for attachments the selected ZIP did not keep offline; wording matches the duplicate-import confirm.
function skipCountNote(skipped){const n=(skipped??[]).length;return n?` ${n} attachment${n===1?'':'s'} in this ZIP ${n===1?'was':'were'} not kept offline.`:'';}
async function matchingOriginal(selected,record){
 if(selected.size===record.bytes&&await sha256(selected)===record.sha256)return {original:selected,skippedAttachments:[]};
 if(selected.name.toLowerCase().endsWith('.zip')){const bundle=await readNotesBundle(selected);const skippedAttachments=bundle.skippedAttachments??[];for(const f of bundle.files)if(f.size===record.bytes&&await sha256(f)===record.sha256)return {original:f,skippedAttachments};throw new Error('This archive does not contain the matching original. Choose its original ZIP from Files.'+skipCountNote(skippedAttachments));}
 if(selected.size!==record.bytes||await sha256(selected)!==record.sha256)throw new Error('This file does not match the original size and checksum. No offline copies changed.');return {original:selected,skippedAttachments:[]};
}
async function manageSourceCache(id){
 const lessonID=state.lesson.id;
 if(state.recording||(await pendingCaptures(lessonID)).length)throw new Error('Save the pending recording before changing offline storage.');
 const record=state.files.find(f=>f.id===id);if(!record)throw new Error('Source is no longer available.');
 let current=await state.store.getLesson(lessonID);if(!current||(current.revision??null)!==(state.lesson.revision??null))throw new Error('This import changed; reopen before changing offline storage.');
 if(!current.revision){current=await state.store.saveLesson(current);state.lesson=normalizeLessonView(current);}
 const expectedRevision=current.revision;let dismissed=false;
 const guardMutation=async()=>{if(dismissed||!dialog.open)throw new DOMException('Offline storage change cancelled.','AbortError');if(state.recording||(await pendingCaptures(lessonID)).length)throw new Error('Save the pending recording before changing offline storage.');};
 const dialog=document.querySelector('#settings-dialog');dialog.innerHTML=`<div class="dialog-top"><h2 id="settings-title">${record.offline===false?'Keep original offline':'Verify original outside the app'}</h2><button class="text-button" id="close-cache">Done</button></div><p>${esc(record.originalName)} · ${bytes(record.bytes)}</p><p>${record.offline===false?'Choose the original file or complete note ZIP from Files/iCloud Drive. It will be verified before caching.':'First save an independent original or note ZIP in Files/iCloud Drive, then choose it below. The app verifies its bytes before removing the local copy.'}</p>${record.sourceRelativePath?`<p class="quiet">Archive path: ${esc(record.sourceRelativePath)}</p>`:''}${filesInput('cache-original','Choose original file or note ZIP from Files')}<p class="quiet">This verifies the selected file, not its iCloud location or sync status. Without a cached copy, select the original from Files again to read or play it.</p><p id="cache-error" class="quiet" role="alert" aria-live="assertive" tabindex="-1" hidden></p><button class="button" id="apply-cache-choice">${record.offline===false?'Verify and keep offline':'Verify and remove offline copy'}</button>`;const cancelDialog=()=>{dismissed=true;dialog.replaceChildren();dialog.removeEventListener('cancel',cancelDialog);};const releaseDialog=()=>{dialog.close();cancelDialog();};dialog.addEventListener('cancel',cancelDialog);dialog.showModal();const localError=localDialogError(dialog,'cache-error');bind('close-cache',releaseDialog);
 bind('apply-cache-choice',()=>action(async()=>{
  localError.clear();
  let skipNote='';
  try{
  const selected=dialog.querySelector('#cache-original').files[0];if(!selected)throw new Error('Choose your independent original from Files first.');
  const {original,skippedAttachments}=await matchingOriginal(selected,record);
  // One sentence for every later exit of this route: the confirm (cancel included), the failure message and the success toast.
  skipNote=skipCountNote(skippedAttachments);
  if(record.offline!==false&&!confirm(`Remove only the offline copy of “${record.originalName}”? The selected independent original matched. Keep that original in Files or iCloud Drive; the app will need you to select it again.${skipNote}`))return;
  await guardMutation();
  if(record.offline===false)await state.store.cacheFile(lessonID,record.id,original,expectedRevision,guardMutation);
  else await state.store.offloadFile(lessonID,record.id,original,expectedRevision,guardMutation);
  state.lesson=normalizeLessonView(await state.store.getLesson(lessonID));state.files=await state.store.getFiles(lessonID);state.mediaUsage=await state.store.mediaUsage();releaseDialog();render();toast((record.offline===false?'Original verified and kept offline.':'Offline copy removed; source description retained.')+skipNote);
  }catch(error){if(!dismissed&&error.name!=='AbortError')localError.show(skipNote&&error.name!=='AbortError'?{message:(error.message||'The action could not finish. Your saved sources remain unchanged.')+skipNote}:error);throw error;}
 }));
}
function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file], title: 'Raga practice file' });
  const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = name; link.rel = 'noopener'; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function openSourceFile(file) {
  if(file.offline===false||!file.blob)throw new Error('This original is not kept offline. Use Keep offline and choose it from Files/iCloud Drive first.');
  // Never open arbitrary imported HTML/SVG in this app's origin.
  const extension = file.originalName.toLowerCase().split('.').at(-1);
  const safeTypes = { pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',avif:'image/avif',wav:'audio/wav',m4a:'audio/mp4',mp3:'audio/mpeg',aac:'audio/aac',ogg:'audio/ogg',webm:'audio/webm',mp4:'video/mp4' };
  if (!safeTypes[extension]) {
    saveFile(new Blob([file.blob],{type:'application/octet-stream'}),file.originalName)?.catch(error=>{if(error.name!=='AbortError')toast(error.message,true);});
    return;
  }
  const url=URL.createObjectURL(new Blob([file.blob],{type:safeTypes[extension]}));const viewer=window.open('','_blank');if(!viewer){URL.revokeObjectURL(url);saveFile(file.blob,file.originalName);return;}viewer.opener=null;viewer.location=url;state.audioURLs.push(url);const releaseURL=()=>{clearInterval(release);URL.revokeObjectURL(url);state.audioURLs=state.audioURLs.filter(u=>u!==url);state.sourceViewerReleases.delete(url);};const release=setInterval(()=>{if(viewer.closed)releaseURL();},5000);state.sourceViewerReleases.set(url,releaseURL);
}
async function previewBackup(file) {
  state.importPlan=null;
  const magic=new Uint8Array(await file.slice(0,4).arrayBuffer());
  if(magic[0]===0x50&&magic[1]===0x4b){
    const preview=await state.store.previewArchiveBackup(file);state.importPlan={kind:'archiveWeb',value:{...preview,summary:{lessonCount:preview.plan.lessons.length,fileCount:preview.plan.files.length},issues:[]}};render();return;
  }
  if (file.size > STORAGE_LIMITS.backupBytes) throw new Error('Choose a backup of at most 64 MiB for this web version. Larger native libraries need a separate migration plan.');
  const prefix = new TextDecoder().decode(await file.slice(0, 10).arrayBuffer());
  if (prefix.startsWith('NHBACKUP')) state.importPlan = { kind: 'native', value: await previewNativeBackup(file) };
  else {
    let value;try{value=JSON.parse(await file.text());}catch{throw new Error('This file is not readable as a library backup. Choose a web JSON or native .nhbackup backup.');}
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Choose a supported library backup. Add ordinary note text through Add a song.');
    if (value.format === 'NeutralHypothesisPrivateWebLesson') {
      state.importPlan = { kind: 'privateExample', value };
    } else if (value.format === 'NeutralHypothesisOfflineWebBackup') state.importPlan = { kind: 'web', value };
    else throw new Error('This file is not a supported web or native backup. Add ordinary note/PDF files from Add a song.');
  }
  render();
}
async function confirmRestore() {
    const plan = state.importPlan;
    if (plan.kind === 'native') await state.store.importPreview(plan.value);
    else if(plan.kind==='archiveWeb')await state.store.importLibrary(plan.value.plan);
    else if (plan.kind === 'web') await state.store.importBackup(plan.value);
    else {
      const value = plan.value;
      const cleanSource = stripSourceRoleMarkers(value.sourceText).text;
      const lesson = { id: crypto.randomUUID(), title: value.title, originalText: cleanSource, sourceText: cleanSource, readingVersion: value.readingVersion ?? null, settings: value.settings, profile: value.profile, phrases: value.phrases, selections: {}, issues: ['Private source example. Referenced PDFs are not included in this JSON; import them separately.'], createdAt: new Date().toISOString() };
      await state.store.importLibrary({ lessons: [jsonClone(lesson)], files: [] });
    }
    state.importPlan = null; await library(); toast('Imported library saved. Your earlier web lessons were not erased.');
}
// v34: the id of a worker comes from the worker itself (build-info message). The ?v= query is only a fallback.
async function workerVersion(worker){
  if(!worker)return null;
  const build=await queryWorkerBuild(worker);
  return build?.id??new URL(worker.scriptURL).searchParams.get('v');
}
async function ensureRegistration() {
  if(!isSecureContext||!navigator.serviceWorker)throw new Error('Offline installation needs HTTPS (or localhost for Mac testing). A plain Wi-Fi HTTP address cannot install the offline app on iPhone.');
  const response=await fetch(new URL('../asset-manifest.json',import.meta.url),{cache:'no-store'});if(!response.ok)throw new Error('The offline package manifest is unavailable.');
  const manifest=await response.json();if(!/^[a-f0-9]{16}$/.test(manifest.version))throw new Error('Invalid offline package version.');
  const url=new URL('../sw.js',import.meta.url);url.searchParams.set('v',manifest.version);
  const scope=new URL('../',import.meta.url),existing=await navigator.serviceWorker.getRegistration(scope);
  const isManifestWorker=async w=>Boolean(w)&&await workerVersion(w)===manifest.version;
  let matching=false;
  if(existing)for(const w of [existing.installing,existing.waiting,existing.active])if(await isManifestWorker(w))matching=true;
  const registration=matching?existing:await navigator.serviceWorker.register(url,{scope:scope.pathname,updateViaCache:'none'});
  let worker=null;for(const w of [registration.installing,registration.waiting,registration.active])if(!worker&&await isManifestWorker(w))worker=w;
  if(!worker)throw new Error('Offline update could not start. Stay connected and retry.');
  if(!['installed','activated'].includes(worker.state))await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('Offline download did not finish. Stay connected and retry; your library is unchanged.')),180000);
    const check=()=>{if(['installed','activated'].includes(worker.state)){clearTimeout(timeout);worker.removeEventListener('statechange',check);resolve();}else if(worker.state==='redundant'){clearTimeout(timeout);worker.removeEventListener('statechange',check);reject(new Error('Offline download failed. Stay connected and retry.'));}};worker.addEventListener('statechange',check);check();
  });
  watchServiceWorkerUpdates(registration);
  return {registration,manifest};
}
// v34: a newer worker that is waiting (installed, not yet active) is announced by a banner with a Reload button. A waiting worker switches on that tap, or at page open only when this is the only window of the origin (activateWaitingIfAlone). The sw.js header lists every activation path.
function watchServiceWorkerUpdates(registration){
  if(!registration||state.updateRegistration===registration)return;
  state.updateRegistration=registration;
  // I4: the build badge is evaluated once at startup, so it is re-evaluated on every update event (installing or waiting) to show the pending state.
  const announceWaiting=async()=>{
    mountBuildTag().catch(()=>{});
    if(!registration.waiting||!navigator.serviceWorker.controller)return;
    const build=await queryWorkerBuild(registration.waiting);
    state.updateLabel=build?.label??null;state.updateReady=true;renderUpdateBanner();
  };
  registration.addEventListener('updatefound',()=>{const installing=registration.installing;mountBuildTag().catch(()=>{});installing?.addEventListener('statechange',()=>{if(installing.state==='installed')announceWaiting();});});
  announceWaiting();
}
function renderUpdateBanner(){
  let banner=document.querySelector('#update-banner');
  if(!state.updateReady){banner?.remove();return;}
  if(!banner){banner=document.createElement('div');banner.id='update-banner';banner.className='update-banner';banner.setAttribute('role','status');document.body.prepend(banner);}
  banner.innerHTML=`<p>A new version is downloaded. Your library stays on this device.</p><button type="button" class="button" data-reload-activate>Reload now to activate ${esc(state.updateLabel??'the new version')}</button>`;
}
// Accepting the reload: SKIP_WAITING goes only to the waiting worker; the page reloads when the new worker takes control.
// IndexedDB and localStorage are never touched by the service worker, so the library data survives the reload.
function reloadToActivate(){
  const waiting=state.updateRegistration?.waiting;
  if(!waiting){location.reload();return;}
  let switched=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!switched){switched=true;location.reload();}});
  waiting.postMessage({type:'SKIP_WAITING'});
  setTimeout(()=>{if(!switched)toast('The update did not switch. Close the app from the app switcher and reopen it. Your library is unchanged.',true);},8000);
}
// v34h: a waiting worker is activated at page open only when no other window of this origin is open (the worker checks). Another open tab keeps the old package until its user taps Reload.
function activateWaitingIfAlone(worker){
  navigator.serviceWorker.addEventListener('controllerchange',()=>location.reload(),{once:true});
  worker.postMessage({type:'ACTIVATE_IF_ALONE'});
}
async function cachedPackageVerified(version){
  try{const cache=await caches.open(cacheName(version)),marker=await cache.match(new URL('../offline-ready',import.meta.url)),response=await cache.match(new URL('../asset-manifest.json',import.meta.url));if(!marker||await marker.text()!==version||!response)return false;const m=await response.json();if(m.version!==version||!Array.isArray(m.assets)||!m.assets.length||m.assets.length>1000)return false;
    // Mirrors prepare_package.py: sw.js embeds the package id, so it is excluded from the id but still hash-checked below.
    const canonical=JSON.stringify(m.assets.filter(a=>a.url!=='sw.js').map(a=>({bytes:a.bytes,sha256:a.sha256,url:a.url})));if((await sha256(canonical)).slice(0,16)!==version)return false;
    for(const a of m.assets){if(typeof a.url!=='string'||a.url.startsWith('/')||a.url.includes('..')||a.url.includes(':'))return false;const r=await cache.match(new URL('../'+a.url,import.meta.url));if(!r)return false;const data=await r.arrayBuffer();if(data.byteLength!==a.bytes||await sha256(data)!==a.sha256)return false;}return true;
  }catch{return false;}
}
// Diagnostics only: the last failed verification records are kept on window for inspection; they are not shown in the message text.
function recordVerifyFailure(diag){const list=window.__verifyFailures=window.__verifyFailures||[];if(list.length<20)list.push(diag);}
async function verifyOffline(){
  state.offlineReady=false;
  const {registration,manifest}=await ensureRegistration(),cache=await caches.open(cacheName(manifest.version));
  if(!manifest.assets?.length||manifest.assets.length>1000)throw new Error('Invalid offline package.');
  // Every file of the NEW package is hash-checked before it is stored in the new cache. A file not yet held there is fetched from the network (?verify query, which the worker never answers from cache).
  // The active older generation keeps serving the open app until the user accepts the reload.
  let checked=0;
  for(const asset of manifest.assets){
    const url=new URL(`../${asset.url}`,import.meta.url);
    // The verification request carries a version-keyed query so it is a distinct request; the verified response is stored under the canonical URL.
    const verifyUrl=new URL(`../${asset.url}?verify=${manifest.version}`,import.meta.url);
    const diag={path:asset.url,expectedBytes:asset.bytes,expectedSha:String(asset.sha256).slice(0,12),controlled:Boolean(navigator.serviceWorker?.controller),t0:performance.now()};
    // A copy already held in THIS package's generation cache with the manifest's bytes is reused; only missing or mismatched files are fetched.
    const held=await cache.match(url);
    if(held&&await sha256(await held.clone().arrayBuffer())===asset.sha256){checked++;const label=document.querySelector('#offline-progress');if(label)label.textContent=`Checked ${checked} of ${manifest.assets.length} offline files…`;continue;}
    // While the browser reports offline, a file that is not held is not requested from the network; verification fails at once with the same message.
    if(navigator.onLine===false){recordVerifyFailure({path:asset.url,expectedBytes:asset.bytes,offlineBrowser:true,t0:performance.now()});await cache.delete(new URL('../offline-ready',import.meta.url));throw new Error('An offline file failed verification. Reconnect and download a fresh package.');}
    let fresh=null;
    try{const response=await fetch(verifyUrl,{cache:'reload'});diag.status=response.status;diag.type=response.type;diag.redirected=response.redirected;if(response.ok){const buffer=await response.clone().arrayBuffer();const digest=await sha256(buffer);diag.bytes=buffer.byteLength;diag.sha=digest.slice(0,12);if(buffer.byteLength===asset.bytes&&digest===asset.sha256)fresh=response;}}catch(error){diag.error=String(error?.message??error).slice(0,160);}
    diag.ms=Math.round(performance.now()-diag.t0);
    if(!fresh){
      recordVerifyFailure(diag);
      await cache.delete(new URL('../offline-ready',import.meta.url));
      const failure=new Error('An offline file failed verification. Reconnect and download a fresh package.');
      failure.details=diag;
      throw failure;
    }
    // Store a copy without the version-keyed response URL: a cached navigation response whose URL differs from its request URL fails offline.
    await cache.put(url,new Response(await fresh.clone().arrayBuffer(),{status:fresh.status,statusText:fresh.statusText,headers:fresh.headers}));checked++;
    const label=document.querySelector('#offline-progress');if(label)label.textContent=`Checked ${checked} of ${manifest.assets.length} offline files…`;
  }
  await cache.put(new URL('../asset-manifest.json',import.meta.url),new Response(JSON.stringify(manifest),{headers:{'content-type':'application/json'}}));
  await cache.put(new URL('../offline-ready',import.meta.url),new Response(manifest.version));
  if(!registration.active)await navigator.serviceWorker.ready;
  const activeVersion=await workerVersion(registration.active);
  const pending=activeVersion!==manifest.version;
  state.offlineVersion=activeVersion;state.pendingVersion=pending?manifest.version:null;
  if(pending){
    if(!registration.waiting)throw new Error('The new package is downloaded, but no update is waiting to activate. Stay connected and retry.');
    state.updateRegistration=registration;
    state.offlineReady=Boolean(activeVersion)&&await cachedPackageVerified(activeVersion);
    watchServiceWorkerUpdates(registration);
    const build=await queryWorkerBuild(registration.waiting);state.updateLabel=build?.label??null;state.updateReady=true;
    render();renderUpdateBanner();
    toast('Updated files verified. Tap "Reload now" to switch to the new version. Your library stays on this device.');
    const notice=document.querySelector('#notice');if(notice){const reload=document.createElement('button');reload.type='button';reload.className='button secondary';reload.dataset.reloadActivate='';reload.textContent='Reload now';notice.append(' ',reload);}
    return;
  }
  state.offlineReady=await cachedPackageVerified(activeVersion);
  if(!state.offlineReady){render();throw new Error('The active offline package did not verify. Stay connected and retry.');}
  await state.store.requestPersistence();render();toast('The full offline package is downloaded and integrity checked. Keep a backup of your library in Files.');
}
async function sampleJourney() {
  const sourceText = "Raga: Mohanam\nBPM: 60\nTala: Rupakam\nSong:\nS G3 P G3 R2 S ; S:2\nAlapana:\nS:2 R2 G3:3 P:2 G3:2 R2 S\nKalpana swaram:\nS R2 G3 P D2 S' ; S' D2 P G3 R2 S";
  const result = prepareLesson({ title: 'Mohanam · sample journey', sourceText }, state.catalog);
  const lesson = { id: crypto.randomUUID(), title: 'Mohanam · sample journey', originalText: sourceText, sourceText, phrases: result.phrases, profile: result.profile, settings: { ...result.settings, gamakaMode: 'plain' }, readingVersion: READING_PARSER_VERSION, selections: {}, issues: ['Illustrative notation for trying the interface, not a song or guru transcription.', ...result.issues], currentActivity: 'varisai', createdAt: new Date().toISOString() };
  state.lesson = await state.store.saveLesson(jsonClone(lesson)); await openLesson(state.lesson.id);
}
// ---- v36 B2: octave editing, notation options and paste notation ----
function notationOptionsMarkup(options, dialect = null, octaveFlow = null) {
  const styles = [['auto', 'Auto-detect'], ['kriti', 'Standard kriti (UPPER = long, dots = octave)'], ['case-octave', 'Case-octave (s = mid, S = high, n. = low)'], ['equal', 'Equal beats']];
  return `<div class="notation-options"><div class="field"><label for="notation-style">Notation style</label><select id="notation-style" name="notationStyle">${styles.map(([value, label]) => `<option value="${value}"${options.notationStyle === value ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select><small>Auto-detect reads the notation dialect from your notes. Choose a style when detection is wrong.</small></div><label class="check-row" for="smart-octave-flow"><input type="checkbox" id="smart-octave-flow" name="smartOctaveFlow"${options.smartOctaveFlow ? ' checked' : ''}>Smart octave flow</label>${dialect ? dialectStatusMarkup(dialect, octaveFlow) : ''}</div>`;  // G1: render #dialect-status only when a report is passed; an empty copy shadowed the Song-tab one.
}
// v36: the Prepare screen reports the dialect detected from the draft text (confidence as a fraction, as dialectStatusMarkup expects).
function draftDialectReport(draft) {
  const detection = notationDialect?.detectDialect?.(String(draft?.originalText ?? ''));
  return detection ? { detected: detection.style, confidence: detection.confidence } : null;
}
function dialectStatusMarkup(dialect, octaveFlow) {
  if (!dialect) return '<p id="dialect-status"></p>';
  const pct = Math.round((Number(dialect.confidence) || 0) * 100);
  const inferred = Number.isInteger(octaveFlow?.inferredCount) ? ` · inferred octaves: ${octaveFlow.inferredCount}` : '';
  return `<p id="dialect-status">Detected: ${esc(dialect.detected)} (${pct}%)${inferred}</p>`;
}
function songNotationControlsMarkup(lesson, phrase) {
  const on = document.body.classList.contains('edit-octave');
  return `<div class="octave-edit-row"><button class="button secondary" id="edit-octave" type="button" aria-pressed="${on ? 'true' : 'false'}">${on ? 'Done editing octaves' : 'Edit octave'}</button><small>${on ? 'Tap a swara to cycle mandra, madhya, tara.' : 'Playback taps are unchanged while this is off.'}</small></div>${notationOptionsMarkup(normalizeNotationOptions(lesson))}${dialectStatusMarkup(lesson.dialect, lesson.octaveFlow)}`;
}
function setNotationStatus(message, failed = false) {
  const status = document.querySelector('#paste-status'); if (!status) return;
  status.textContent = message; status.style.color = failed ? 'var(--danger)' : '';
}
function pasteNotationMarkup() {
  return `<section class="paste-notation" id="paste-notation" aria-labelledby="paste-notation-title"><h2 id="paste-notation-title">Paste notation</h2><p class="quiet">Paste swaras from a notation document, or type them. Rich text keeps superscript and subscript octave marks.</p><label for="paste-text" class="sr-only">Notation to paste</label><textarea id="paste-text" placeholder="Paste or type notation here" spellcheck="false"></textarea>${notationOptionsMarkup(normalizeNotationOptions({}))}<div class="button-row"><button class="button" id="paste-create" type="button">Create song from notation</button><button class="button secondary" id="paste-from-clipboard" type="button">Paste from clipboard</button></div><p id="paste-status" role="status"></p></section>`;
}
function htmlNotationText(html) {
  return typeof notationDialect?.htmlNotationToText === 'function' ? notationDialect.htmlNotationToText(html) : fallbackHtmlNotationText(html);
}
function insertAtCursor(box, text) {
  const start = box.selectionStart ?? box.value.length, end = box.selectionEnd ?? start;
  box.value = box.value.slice(0, start) + text + box.value.slice(end);
  box.setSelectionRange(start + text.length, start + text.length);
}
function handlePasteEvent(event) {
  if (!event.target?.closest?.('#paste-text')) return;
  event.preventDefault();
  const data = event.clipboardData, html = data?.getData('text/html') ?? '', plain = data?.getData('text/plain') ?? '';
  const text = (html ? htmlNotationText(html) : '') || plain;
  insertAtCursor(event.target, text);
  setNotationStatus(html ? 'Pasted with the octave marks from the rich text.' : 'Pasted as plain text.');
}
async function pasteFromClipboard() {
  if (!navigator.clipboard?.read) { setNotationStatus('Clipboard reading is not available here. Paste into the box instead.', true); return; }
  let text = '';
  for (const item of await navigator.clipboard.read()) {
    if (item.types.includes('text/html')) text = htmlNotationText(await (await item.getType('text/html')).text());
    if (!text && item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
    if (text) break;
  }
  if (!text) { setNotationStatus('The clipboard has no notation text.', true); return; }
  insertAtCursor(document.querySelector('#paste-text'), text);
  setNotationStatus('Pasted from the clipboard.');
}
async function createSongFromPaste() {
  const text = (document.querySelector('#paste-text')?.value ?? '').trim();
  if (!text) { setNotationStatus('Paste notation into the box first.', true); return; }
  const header = notationDialect?.parseNotationHeader?.(text) ?? {};
  const firstLine = text.split('\n').find(line => line.trim())?.trim() ?? '';
  const title = stripFootnoteMarkers(String(header.title ?? '').trim()) || firstLine.slice(0, 80) || 'Pasted notation';
  const ragaName = String(header.raga ?? header.ragaName ?? '').trim();
  const options = normalizeNotationOptions({ notationStyle: document.querySelector('#notation-style')?.value, smartOctaveFlow: document.querySelector('#smart-octave-flow')?.checked });
  setNotationStatus('Preparing the song…');
  const result = prepareLesson({ includeLegacyVarisais: false, title, sourceText: text, ragaName, settings: DEFAULT_SETTINGS, lowercaseMode: 'display' }, state.catalog, { ...options, octaveOverrides: {} });  // G1: prepareLesson reads notation options from its third argument only.
  const lesson = { id: crypto.randomUUID(), title, originalText: text, sourceText: text, phrases: result.phrases, profile: result.profile ?? null, settings: { ...result.settings }, selections: {}, issues: result.issues ?? [], currentActivity: 'song', createdAt: new Date().toISOString(), pastedNotation: true, readingVersion: READING_PARSER_VERSION, ragaName, songSource: { id: 'note', label: title, role: 'song', reason: 'user' }, lowercaseMode: 'display', ...options, octaveOverrides: {}, dialect: result.dialect ?? null, octaveFlow: result.octaveFlow ?? null };
  state.lesson = await state.store.saveLesson(jsonClone(lesson));
  await openLesson(state.lesson.id);
}
// Re-reads the lesson from the store, saves the override map, and refreshes the tile and playback pitch in place.
async function cycleTileOctave(index) {
  const phrase = state.currentPhrase, event = phrase?.events?.[index];
  if (!phrase || !event || event.kind !== 'pitch') return;
  const key = octaveTokenKey(phrase, event, index), next = cycleOctave(event.octave);
  const current = await state.store.getLesson(state.lesson.id);
  if (!current) throw new Error('This lesson is no longer available; restore your backup.');
  const overrides = mergeOctaveOverride(current.octaveOverrides, key, next);
  state.lesson = normalizeLessonView(await state.store.saveLesson({ ...current, octaveOverrides: overrides, updatedAt: new Date().toISOString() }));
  applyOctaveOverrides(state.lesson.phrases, state.lesson.octaveOverrides);
  state.currentPhrase = state.lesson.phrases.find(p => p.id === phrase.id) ?? state.currentPhrase;
  const notes = document.querySelector('.notes'); if (notes && state.currentPhrase) notes.innerHTML = noteMarkup(state.currentPhrase);
}
// Applies the Song-tab notation options. A song with retained source text is prepared again with them; a song without it keeps the options for its next preparation.
async function applyLessonNotationOptions() {
  const options = normalizeNotationOptions({ notationStyle: document.querySelector('#notation-style')?.value, smartOctaveFlow: document.querySelector('#smart-octave-flow')?.checked });
  const current = await state.store.getLesson(state.lesson.id);
  if (!current) throw new Error('This lesson is no longer available; restore your backup.');
  if (typeof current.sourceText !== 'string') {
    state.lesson = normalizeLessonView(await state.store.saveLesson({ ...current, ...options, updatedAt: new Date().toISOString() }));
    applyOctaveOverrides(state.lesson.phrases, state.lesson.octaveOverrides);
    toast('Saved. These options apply when this song is prepared again.');
    return;
  }
  const result = prepareLesson({ includeLegacyVarisais: false, title: current.title, sourceText: current.sourceText, ragaName: current.ragaName ?? '', settings: current.settings, lowercaseMode: 'display' }, state.catalog, { ...options, octaveOverrides: current.octaveOverrides ?? {} });  // G1: notation options go in the third argument.
  const selections = {};
  for (const activity of Object.keys(current.selections ?? {})) selections[activity] = result.phrases.find(p => p.activity === activity)?.id ?? null;
  state.lesson = normalizeLessonView(await state.store.saveLesson({ ...current, ...options, readingVersion: READING_PARSER_VERSION, phrases: result.phrases, profile: result.profile ?? null, selections, issues: result.issues ?? [], dialect: result.dialect ?? null, octaveFlow: result.octaveFlow ?? null, updatedAt: new Date().toISOString() }));
  applyOctaveOverrides(state.lesson.phrases, state.lesson.octaveOverrides);
  state.currentPhrase = null;
  render();
  toast('Notation options applied. The song was prepared again.');
}
let v36Bound = false;
function bindV36Controls() {
  if (v36Bound) return; v36Bound = true;
  document.addEventListener('click', event => {
    if (event.target.closest?.('#edit-octave')) {
      const on = !document.body.classList.contains('edit-octave'); document.body.classList.toggle('edit-octave', on);
      const toggle = document.querySelector('#edit-octave'); if (toggle) { toggle.setAttribute('aria-pressed', String(on)); toggle.textContent = on ? 'Done editing octaves' : 'Edit octave'; }
      const hint = document.querySelector('.octave-edit-row small'); if (hint) hint.textContent = on ? 'Tap a swara to cycle mandra, madhya, tara.' : 'Playback taps are unchanged while this is off.';
      return;
    }
    if (event.target.closest?.('#paste-create')) { void createSongFromPaste().catch(error => setNotationStatus(error.message, true)); return; }
    if (event.target.closest?.('#paste-from-clipboard')) { void pasteFromClipboard().catch(error => setNotationStatus(error.message || 'Clipboard reading failed. Paste into the box instead.', true)); return; }
    const tile = event.target.closest?.('.notes .note[data-note]');
    if (tile && state.view === 'journey' && document.body.classList.contains('edit-octave')) void cycleTileOctave(Number(tile.dataset.note)).catch(error => toast(error.message, true));
  });
  document.addEventListener('change', event => {
    if (event.target.id !== 'notation-style' && event.target.id !== 'smart-octave-flow') return;
    if (state.view === 'import') { captureDraft(); return; }
    if (state.view === 'journey' && state.lesson) void applyLessonNotationOptions().catch(error => toast(error.message, true));
  });
  document.addEventListener('paste', handlePasteEvent);
}
function bindCommon() {
  bindV36Controls();
  bind('home', () => action(library)); bind('backup-nav', () => action(async () => { stopForNavigation(); state.noteImport=null; if(state.backupURL)URL.revokeObjectURL(state.backupURL);state.backupURL=null;state.backup=null;state.importPlan=null;state.pending=await readPendingCaptures();state.view = 'backup'; render(); }));
  bind('offline-nav', () => action(async () => { stopForNavigation(); state.noteImport=null; state.view = 'offline'; render(); }));
  bind('back-library', () => action(library)); bind('download-offline', () => action(verifyOffline)); bind('offline-check', () => action(verifyOffline));
}
function bindView() {
  if(state.view==='noteSelection'){
    updateSelectionSize();root.querySelectorAll('[data-offline-choice]').forEach(e=>e.addEventListener('change',updateSelectionSize));root.querySelector('#archive-kept').addEventListener('change',captureNoteSelection);root.querySelector('#selection-quick-start')?.addEventListener('change',event=>{if(state.noteImport){state.noteImport.quickStart=event.target.checked;updateQuickStartNotice();}});
    bind('start-note-practice',()=>action(startSelectedNote));bind('save-original-archive',()=>{captureNoteSelection();saveFile(state.noteImport.archive,state.noteImport.archive.name)?.catch(e=>{if(e.name!=='AbortError')toast(e.message,true);});});
  } else if(state.view==='notesBundle'){
    document.querySelector('#notes-package').addEventListener('change',event=>{const file=event.target.files[0];event.target.value='';if(file)startNoteImport(file).catch(error=>showNoteError(error));});
    document.querySelector('#dismiss-note-error')?.addEventListener('click',clearNoteError);
    document.querySelector('#cancel-note-read')?.addEventListener('click',()=>{noteImports.cancel();const cancel=document.querySelector('#cancel-note-read');if(cancel)cancel.hidden=true;const status=document.querySelector('#notes-package-progress');if(status)status.textContent='';toast('Cancelled. Nothing was imported.');});
    if(state.noteError)document.querySelector('#notes-package-error')?.focus?.({preventScroll:true});
    document.querySelector('#quick-note-start')?.addEventListener('change',event=>{const notice=document.querySelector('#quick-start-notice');if(notice)notice.textContent=event.target.checked?QUICK_START_NOTICE.on:QUICK_START_NOTICE.off;});
  } else if(state.view === 'sharedPDF'){
    bind('read-shared-pdf',()=>action(readSharedPDF));
    bind('use-shared-pdf',()=>action(()=>receiveSharedPDF(document.querySelector('#shared-pdf-text').value)));
  } else if (state.view === 'library') {
    bind('add-notes-bundle',()=>action(async()=>{stopForNavigation();state.view='notesBundle';render();}));
    bind('paste-shared-pdf',()=>action(readSharedPDF));
    bind('resume-draft',()=>action(async()=>{const draft=state.retainedDraft;if(draft.existing&&state.lesson?.id!==draft.lessonID)await openLesson(draft.lessonID);state.draft=draft;state.view='import';render();}));
    bind('discard-draft',()=>{if(confirm('Discard only this unsaved draft? Your saved songs and original files stay unchanged.')){state.retainedDraft=null;state.draft=null;render();}});bind('add-song', () => action(()=>startImport())); bind('try-sample', () => action(sampleJourney));
    bind('import-library', () => action(async()=>{stopForNavigation();if(state.backupURL)URL.revokeObjectURL(state.backupURL);state.backupURL=null;state.backup=null;state.importPlan=null;state.pending=await readPendingCaptures();state.view='backup';render();document.querySelector('details').open=true;}));
    root.querySelectorAll('[data-delete]').forEach(b=>b.addEventListener('click',()=>action(()=>deleteImport(b.dataset.delete))));
    root.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => action(() => openLesson(b.dataset.open))));
  } else if (state.view === 'import') {
    bind('cancel-import', () => action(library));
    bind('cancel-preparation',()=>{if(!preparationController||preparationController.signal.aborted)return;preparationController.abort();const button=document.querySelector('#cancel-preparation');if(button)button.disabled=true;const progress=document.querySelector('#prepare-progress');if(progress)progress.textContent='Cancelling preparation…';preparationTermination=stopOCR();preparationTermination.catch(()=>{});});
    // v33l: delegated on the form, so selectors rebuilt by refreshSourceViews keep their change handling.
    document.querySelector('#source-form').addEventListener('change',event=>{if(event.target.id==='note-text'){captureDraft();void restoreStoredNoteRole();return;}if(!event.target.matches?.('select[data-source-role]'))return;captureDraft();(state.draft.roleTouched??=new Set()).add(event.target.dataset.sourceRole);void rememberRoleChoice(event.target.dataset.sourceRole,event.target.value);state.draft.reviewText=null;state.draft.reviewExtraction=null;const reuse=document.querySelector('#reuse-reading');if(reuse)reuse.checked=false;toast('Source roles changed. Prepare again to read the sources with the new roles.');updateSourceRoleHints();});
    document.querySelector('#reuse-reading')?.addEventListener('change',event=>{captureDraft();if(event.target.checked&&(state.draft.originalText!==state.lesson.originalText||state.draft.files.length)){event.target.checked=false;state.draft.reviewText=null;state.draft.reviewExtraction=null;toast('New sources need a fresh reading. Earlier reviewed versions remain retained.');}else {state.draft.reviewText=event.target.checked?state.lesson.sourceText:null;state.draft.reviewExtraction=event.target.checked?state.lesson.extraction:null;}});
    document.querySelector('#source-files').addEventListener('change', event => {
      captureDraft();const selected=[...event.target.files],rejected=selected.filter(f=>f.size>STORAGE_LIMITS.fileBytes),eligible=selected.filter(f=>f.size<=STORAGE_LIMITS.fileBytes),remaining=Math.max(0,STORAGE_LIMITS.filesPerBatch-state.draft.files.length-(state.draft.externalSources??[]).length),accepted=eligible.slice(0,remaining);if(accepted.length){state.draft.reviewText=null;state.draft.reviewExtraction=null;const reuse=document.querySelector('#reuse-reading');if(reuse)reuse.checked=false;state.draft.files.push(...accepted);}if(rejected.length)toast('Files over '+(STORAGE_LIMITS.fileBytes/(1024*1024))+' MiB were not added: '+rejected.map(f=>f.name).join(', ')+'. Your note and other selected files remain in the draft.',true);else if(eligible.length>remaining)toast('At most 20 file records can be saved in one batch, including originals kept outside the app. The extra files were not added; save this batch first.',true);
      refreshSourceViews(); event.target.value = '';
      collapseDuplicateDraftFiles().then(notices => { if (notices.length) { toast(sameContentMessage(notices)); refreshSourceViews(); } }).catch(error => toast(String(error?.message ?? error), true));
    });
    document.querySelector('#chosen-files').addEventListener('click',event=>{const button=event.target.closest('[data-remove-draft-file]');if(!button)return;action(async()=>{captureDraft();const i=Number(button.dataset.removeDraftFile),file=state.draft.files[i];if(!Number.isInteger(i)||!file)return;
      if(state.draft.bundleSummary&&file.sourceRelativePath){if(!confirm(`Keep “${file.name}” outside the app? Keep your complete original ZIP in Files. The app will retain its description and checksum.`))return;state.draft.externalSources??=[];state.draft.externalSources.push({offline:false,originalName:file.name,originalNames:file.originalNames??[file.name],type:file.type,bytes:file.size,sha256:await sha256(file),sourceRelativePath:file.sourceRelativePath,externalLocation:'User reports retaining the original archive in Files; provider location unverified'});}
      state.draft.files.splice(i,1);state.draft.reviewText=null;state.draft.reviewExtraction=null;refreshSourceViews();
    });});
    document.querySelector('#source-form').addEventListener('submit', event => {
      event.preventDefault(); document.querySelector('#prepare-progress').textContent = 'Reading your sources locally…';
      action(startPreparation).finally(() => { const p = document.querySelector('#prepare-progress'); if (p) p.textContent = ''; });
    });
  } else if (state.view === 'preview') {
    const back = () => {
      captureDraft();
      const baseline=[state.draft.originalText,state.preview.extraction?.text].filter(Boolean).join('\n\n');
      if(state.preview.extraction?.files?.some(file=>file.status==='deferred')&&state.draft.reviewText===baseline){state.draft.reviewText=null;state.draft.reviewExtraction=null;}
      state.view = 'import'; render();
    };
    bind('back-to-source', back); bind('back-to-source-2', back);
    document.querySelector('#review-text').addEventListener('input',()=>{document.querySelector('#save-prepared').textContent='Update preview';});
    bind('save-prepared', () => action(savePrepared)); bind('reprepare-text', () => action(() => prepareSourcesAndStopOCR(document.querySelector('#review-text').value)));
  } else if (state.view === 'journey') {
    bind('practice-settings', showSettings); bind('listen', listen); bind('play-whole', playWholeSong); bind('pause-whole', toggleWholePause);
    document.querySelector('#song-varisai-family')?.addEventListener('change',event=>action(async()=>{player.stop();const family=event.target.value,first=(state.lesson.phrases??[]).find(p=>p.activity==='varisai'&&(family==='source'?!p.songExercise:p.songExercise&&p.foundationFamily===family));await saveLessonFields({varisaiFamily:family,varisaiSelection:first?.songExercise?{family,number:first.foundationExercise,version:first.foundationVersion??null}:null,selections:{...state.lesson.selections,varisai:first?.id??null}});render();}));
    for(const [id,key] of [['foundation-density','foundationDensity'],['practice-rendering','practiceRendering']])document.querySelector('#'+id)?.addEventListener('change',event=>action(async()=>{player.stop();const value=key==='foundationDensity'?Number(event.target.value):event.target.value;await saveLessonFields({[key]:value});render();}));
    document.querySelector('#repeat-count')?.addEventListener('change', event => action(async () => {
      const repeatCount=Number(event.target.value);if(!Number.isInteger(repeatCount)||repeatCount<1||repeatCount>100)throw new Error('Choose 1 to 100 total plays.');
      player.stop();await saveLessonFields({repeatCounts:{...state.lesson.repeatCounts,[state.lesson.currentActivity]:repeatCount}});
    }));
    root.querySelectorAll('[data-activity]').forEach(b => b.addEventListener('click', () => action(() => chooseActivity(b.dataset.activity))));
    document.querySelector('#phrase-choice')?.addEventListener('change', event => action(async () => { player.stop();const selected=(state.lesson.phrases??[]).find(p=>p.id===event.target.value); await saveLessonFields({ selections: { ...state.lesson.selections, [state.lesson.currentActivity]: event.target.value },...(state.lesson.currentActivity==='varisai'?{varisaiSelection:selected?.songExercise?{family:selected.foundationFamily,number:selected.foundationExercise,version:selected.foundationVersion??null}:null}:{}) }); render(); }));
    document.querySelector('#variant-choice')?.addEventListener('change', event => action(async () => {
      player.stop(); let variant = state.lesson.variants?.find(v => v.id === event.target.value);const history=await state.store.getPreparationHistory(state.lesson.id),snapshot=history.map(h=>h.snapshot??h).reverse().find(s=>s.activeVariantID===event.target.value);
      if(!variant){if(!snapshot)throw new Error('This web version is already active or its snapshot is unavailable. Use Earlier preparations to choose another saved reading.');variant={id:event.target.value,profile:snapshot.profile,phrases:snapshot.phrases};}
      const variantStates={...(state.lesson.variantStates??{})};if(state.lesson.activeVariantID)variantStates[state.lesson.activeVariantID]={settings:state.lesson.settings,selections:state.lesson.selections,currentActivity:state.lesson.currentActivity};
      const saved=variantStates[variant.id];
      await saveLessonFields({ activeVariantID: variant.id, profile: variant.profile ?? null, phrases: variant.phrases, settings:saved?.settings??snapshot?.settings??state.lesson.settings,selections:saved?.selections??snapshot?.selections??{},currentActivity:saved?.currentActivity??state.lesson.currentActivity,variantStates,...(snapshot?{originalText:snapshot.originalText,sourceText:snapshot.sourceText??snapshot.originalText,issues:snapshot.issues??[],extraction:snapshot.extraction??null}:{}) }); render();
    }));
    document.querySelector('#movement-mode')?.addEventListener('change', event => action(async () => { player.stop(); await saveLessonFields({ settings: { ...state.lesson.settings, gamakaMode: event.target.value } }); render(); }));
    for (const id of ['prepare-existing', 'prepare-existing-empty']) bind(id, () => action(()=>startImport(true)));
    bind('change-sources', () => action(()=>startImport(true, null, null, { focusSourceRoles: true })));
    document.querySelector('#song-source-select')?.addEventListener('change', event => action(() => changeSongSource(event.target.value)));
    bind('set-raga', () => action(() => startImport(true, null, null, { focusRaga: true })));
    bind('use-raga-suggestion', () => action(() => startImport(true, null, null, { focusRaga: true, ragaName: ragaSuggestionFor(state.lesson) })));
    bind('reread-older-reading', () => action(() => startImport(true, null, null, { rereadOriginals: true })));
    bind('next-activity', () => action(async () => {
      stopForNavigation(); if(state.lesson.foundationFamily){await library();return;} const activity = state.lesson.currentActivity, completed = [...new Set([...(state.lesson.completedActivities ?? []),...(selectedPhrase()?[activity]:[])])];
      const index = ACTIVITIES.indexOf(activity); await saveLessonFields({ completedActivities: completed, currentActivity: index === 3 ? 'varisai' : ACTIVITIES[index + 1] });
      if (index === 3) { const missing=ACTIVITIES.filter(a=>!availablePhrases(a).length);await library();toast(missing.length?'Your choices are saved. Source notation is still needed for: '+missing.map(a=>LABELS[a]).join(', '):'Journey complete. Your choices are saved for next time.'); } else { render(); window.scrollTo(0, 0); }
    }));
    root.querySelectorAll('[data-cache-source]').forEach(b=>b.addEventListener('click',()=>action(()=>manageSourceCache(b.dataset.cacheSource))));
    root.querySelectorAll('[data-source]').forEach(b => b.addEventListener('click', () => action(()=>{const file=state.files.find(f=>f.id===b.dataset.source);if(!file)throw new Error('Source file is unavailable. Reopen the song or restore a verified backup.');openSourceFile(file);})));
    bind('record-take', () => action(recordTake));
    root.querySelectorAll('[data-capture]').forEach(b=>b.addEventListener('click',()=>action(()=>recoverRecording(b.dataset.capture))));
    root.querySelectorAll('[data-empty-capture]').forEach(b=>b.addEventListener('click',()=>action(async()=>{await discardEmptyCapture(b.dataset.emptyCapture);state.pending=await readPendingCaptures();})));
    bind('view-history',()=>action(showHistory));
  } else if (state.view === 'backup') {
    root.querySelectorAll('[data-export-capture]').forEach(b=>b.addEventListener('click',()=>action(async()=>{const id=b.dataset.exportCapture;if(state.recording?.id===id)throw new Error('Stop the recording first.');const {file}=await captureFile(id),digest=await sha256(file),url=URL.createObjectURL(file);const previous=state.captureDownloads.get(id);if(previous)URL.revokeObjectURL(previous.url);state.captureDownloads.set(id,{file,digest,url});toast('File ready. Tap Save capture to Files or Download file. Verify the independent file before clearing its spool.');})));
    root.querySelectorAll('[data-save-capture]').forEach(b=>b.addEventListener('click',()=>{if(state.busy)return;const ready=state.captureDownloads.get(b.dataset.saveCapture);if(!ready)return;const saving=saveFile(ready.file,ready.file.name);action(async()=>{await saving;state.captureExports.set(b.dataset.saveCapture,ready.digest);toast('Check the separate file in Files before clearing its spool.');});}));
    root.querySelectorAll('[data-download-capture]').forEach(b=>b.addEventListener('click',()=>{const ready=state.captureDownloads.get(b.dataset.downloadCapture);if(ready){state.captureExports.set(b.dataset.downloadCapture,ready.digest);setTimeout(()=>{if(state.view==='backup')render();},0);}}));
    root.querySelectorAll('[data-clear-exported-capture]').forEach(b=>b.addEventListener('click',()=>action(async()=>{const id=b.dataset.clearExportedCapture,{file}=await captureFile(id);if(await sha256(file)!==state.captureExports.get(id))throw new Error('Capture changed; save its current completed portion first.');if(confirm('Have you checked the exported capture in Files? Clear only its local spool after verifying that independent copy.')){await forgetSavedCapture(id);state.captureExports.delete(id);const prepared=state.captureDownloads.get(id);if(prepared)URL.revokeObjectURL(prepared.url);state.captureDownloads.delete(id);state.pending=await readPendingCaptures();}})));
    root.querySelectorAll('[data-empty-capture]').forEach(b=>b.addEventListener('click',()=>action(async()=>{await discardEmptyCapture(b.dataset.emptyCapture);state.pending=await readPendingCaptures();})));
    bind('confirm-restore', () => action(confirmRestore));
    bind('export-backup', () => action(async () => {
      const capturePending=await readPendingCaptures();if(state.captureError)throw new Error('Capture storage is unavailable; a complete backup cannot be verified.');if(capturePending.length)throw new Error('This backup would omit interrupted captures. Open their song and recover the completed chunks first.');
      let result,backupName='Raga-practice-backup.json';try{result=await state.store.exportBackupBlob();}catch(error){if(error.code!=='legacy-json-too-large')throw error;result=await state.store.exportArchiveBackupBlob();const checked=await state.store.previewArchiveBackup(result.blob);if(checked.backup.manifestSHA256!==result.backup.manifestSHA256)throw new Error('Archive backup readback failed.');backupName='Raga-practice-backup.zip';}const nextURL=URL.createObjectURL(result.blob);if(state.backupURL)URL.revokeObjectURL(state.backupURL);state.externalBackupCount=result.verification?.externalSourceCount??result.summary?.externalSourceCount??0;state.externalBackupSkipped=skippedCountIn(result.backup?.lessons);state.backup=result.blob;state.backupName=backupName;state.backupURL=nextURL; render(); toast('Backup verified. Tap Save backup and save an independent copy in Files.');
    }));
    bind('save-backup', () => { saveFile(state.backup, `Raga-practice-${new Date().toISOString().slice(0, 10)}.${state.backupName.endsWith('.zip')?'zip':'json'}`)?.catch(error => { if (error.name !== 'AbortError') toast(error.message, true); }); });
    document.querySelector('#backup-file').addEventListener('change', event => { const file = event.target.files[0]; if (file) action(() => previewBackup(file)); });
  } else if (state.view === 'offline') {
    bind('persist-storage', () => action(async () => { const result = await state.store.requestPersistence(); toast(result.granted ? 'The browser granted persistent storage. Still keep a backup in Files.' : 'Persistent storage was not granted. Keep independent backups in Files.'); }));
  }
}
player.addEventListener('state', updatePlayerState);
root.addEventListener('change', event => { if (event.target?.id === 'show-lyrics') setLyricsShown(event.target.checked); });
// v32e: manual lyric form and its remove button (delegated, because render() rebuilds the view).
root.addEventListener('submit', event => { if (event.target?.id === 'manual-lyric-form') { event.preventDefault(); action(() => saveManualLyric(false)); } });
root.addEventListener('click', event => { if (event.target?.id === 'clear-manual-lyric') action(() => saveManualLyric(true)); });
mountBuildTag();
player.addEventListener('progress', event => {
  const { index, elapsed, totalElapsed, duration, repetition, repeatCount } = event.detail;
  const repeatLabel=document.querySelector('#repeat-label');if(repeatLabel)repeatLabel.textContent=`Play ${repetition ?? 1} of ${repeatCount ?? 1}`;
  root.querySelectorAll('[data-note]').forEach(n => n.classList.toggle('is-current', Number(n.dataset.note) === index));
  root.querySelectorAll('[data-lyric-seg]').forEach(s => s.classList.toggle('is-current', lyricSegmentActive(Number(s.dataset.start), Number(s.dataset.end), index)));
  const fill = document.querySelector('#progress-fill'); if (fill) fill.style.width = `${Math.min(100, elapsed / duration * 100)}%`;
  const label = document.querySelector('#elapsed'); if (label) label.textContent = `${Math.floor(elapsed / 60)}:${String(Math.floor(elapsed % 60)).padStart(2, '0')}`;
  const beat=document.querySelector('#beat-label');if(beat&&state.currentPhrase){const count=effectiveCount(state.currentPhrase),pulse=60/effectiveBPM(state.currentPhrase)/(state.lesson.settings.speed??1);beat.textContent=`Pulse ${Math.floor((totalElapsed??elapsed)/pulse)%count+1}/${count}`;}
});
document.addEventListener('visibilitychange', () => { if (document.hidden) {player.stop();if(state.recording)state.recording.stop({isInterrupted:true});} });
let pageProgressShown = false;
document.addEventListener('extractionprogress', event => {
  if(preparationController?.signal.aborted)return;
  pageProgressShown = true;
  const label = document.querySelector('#prepare-progress'); if (label) label.textContent = `Read ${event.detail.done} of ${event.detail.total} pages locally from ${event.detail.sourceName}`;
});
document.addEventListener('ocrprogress', event => {
  if(preparationController?.signal.aborted||pageProgressShown)return;
  const label = document.querySelector('#prepare-progress'); if (label) label.textContent = `Reading locally: ${event.detail.status}${event.detail.progress ? ` · ${Math.round(event.detail.progress * 100)}%` : ''}`;
});
window.addEventListener('pagehide', () => { for(const release of state.sourceViewerReleases.values())release(); player.stop(); if (state.recording) state.recording.stop({isInterrupted:true}); });
window.addEventListener('beforeunload',event=>{if(state.retainedDraft||state.view==='import'||state.view==='preview'||state.recording){event.preventDefault();event.returnValue='';}});
async function start() {
  try {
    state.store = await openStore();
    const response = await fetch(new URL('../assets/ragas.json', import.meta.url)); if (!response.ok) throw new Error('Raga outlines are not downloaded yet. Reconnect once to open the app.');
    const catalog = await response.json(); state.catalog = Array.isArray(catalog) ? catalog : catalog.profiles;
    await alignAllImportedSongs();state.mediaUsage=await state.store.mediaUsage();state.lessons = await state.store.listLessons(); state.pending=await readPendingCaptures(); render();
    if(isSecureContext&&navigator.serviceWorker){
      // v34: an existing registration is checked for a newer worker on every start (its script bytes change per build).
      // A first-time download stays user-initiated through Download for offline.
      const registration=await navigator.serviceWorker.getRegistration(new URL('../',import.meta.url));
      // The update check runs in the background: awaiting it would delay the startup render below and reset open warning panels.
      if(registration){watchServiceWorkerUpdates(registration);registration.update().catch(()=>{}).then(()=>{if(registration.waiting&&navigator.serviceWorker.controller)activateWaitingIfAlone(registration.waiting);});}
      const activeVersion=registration?.active?await workerVersion(registration.active):null;
      if(activeVersion){state.offlineReady=await cachedPackageVerified(activeVersion);state.offlineVersion=state.offlineReady?activeVersion:null;if(!['import','preview'].includes(state.view))render();}
    }

  } catch (error) {
    root.innerHTML = `<main class="shell"><h1>Your library could not open.</h1><div class="card view-error spacer"><p>${esc(error.message)}</p><p class="small-spacer">Use Safari in normal browsing mode at the same HTTPS address. Your native app and original Notes are not changed.</p></div></main>`;
  }
}
document.addEventListener('click',event=>{if(event.target?.closest?.('[data-reload-activate]')){event.preventDefault();reloadToActivate();}});
navigator.serviceWorker?.addEventListener('message',event=>{const d=event.data;if(d?.type!=='download-progress'||!state.busy||!Number.isInteger(d.downloaded)||!Number.isInteger(d.total)||d.total<1||d.total>1000||d.downloaded<0||d.downloaded>d.total)return;const target=document.querySelector('#offline-progress')??document.querySelector('#notice');clearTimeout(toast.timer);target.hidden=false;target.textContent=`Downloading ${d.downloaded} of ${d.total} offline files…`;placeToast(null);});
start();

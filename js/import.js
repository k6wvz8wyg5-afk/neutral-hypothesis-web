/* Local extraction only; source files are retained separately from this draft reading. */
import { isReservedImportMetadataLine, sourceLines } from './music.js';
import { declaredStudyConventions } from './source-studies.js';
import { ocrPoolSize } from './ocr.js';

export const EXTRACTION_LIMITS = Object.freeze({ files: 20, pages: 64, fileBytes: 16 * 1024 * 1024, batchBytes: 32 * 1024 * 1024, characters: 500_000 });

export function decodeSourceText(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2));
  // Native Notes/text exports sometimes have UTF-16 without a byte-order mark.
  if (bytes.length >= 4 && bytes.length % 2 === 0) {
    const pairs = Math.min(bytes.length / 2, 2000);
    let evenZero = 0, oddZero = 0;
    for (let i = 0; i < pairs; i++) { evenZero += bytes[i * 2] === 0; oddZero += bytes[i * 2 + 1] === 0; }
    if (oddZero > pairs * 0.4 && evenZero < pairs * 0.1) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
    if (evenZero > pairs * 0.4 && oddZero < pairs * 0.1) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
export function pdfItemsText(items) {
  let result = '', lastY = null, previous=null;
  for (const item of items || []) {
    if (typeof item.str !== 'string') continue;
    const y = Array.isArray(item.transform) ? item.transform[5] : null;
    const x=Array.isArray(item.transform)?item.transform[4]:null,px=Array.isArray(previous?.transform)?previous.transform[4]:null;
    const tail=previous?.str??'',fragment=/^[123₁₂₃]$/.test(item.str)&&/(?:^|[\s.′'])[RGMDN]$/.test(tail)||/^['′]+$/.test(item.str)&&/(?:^|\s)[.]?[SRGMPDN][123₁₂₃]?$/.test(tail);
    const adjacent=fragment&&!previous?.hasEOL&&Number.isFinite(x)&&Number.isFinite(px)&&Number.isFinite(previous?.width)&&Number.isFinite(y)&&Number.isFinite(lastY)&&Math.abs(x-(px+previous.width))<=Math.max(1,Math.abs(previous.height||0)*.12)&&Math.abs(y-lastY)<=Math.max(2,Math.abs(previous.height||0)*.65);
    if(adjacent){result+=item.str;previous=item;lastY=y;continue;}
    if (lastY !== null && y !== null && Math.abs(y - lastY) > Math.max(2, Math.abs(item.height || 0) * 0.5) && result && !result.endsWith('\n')) result += '\n';
    if (item.str) {
      if (result && !/\s$/.test(result)) result += ' ';
      result += item.str;
    }
    if (item.hasEOL && !result.endsWith('\n')) result += '\n';
    if (y !== null) lastY = y;previous=item;
  }
  return result.trim();
}
const metadataKeys = new Set(['raga','ragam','raagam','arohanam','arohana','ascending','ascending path','scale ascending','avarohanam','avarohana','descending','descending path','scale descending','mela','melakarta','melakartha','melakarta number','melakartha number','mela number','bpm','tempo','tala','talam','sruti','tonic','page','teacher','guru','bani','version','source version','source']);
function recoverableHeading(line) {
  const match = /[:：=＝]| [—–-] /.exec(line), prefix = match ? line.slice(0, match.index) : line;
  const key = prefix.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^[#\s]+|\s+$/g, '').replace(/\s+/g, ' ');
  if (match && metadataKeys.has(key)) return line;
  if(/^\s*#/.test(line)&&!key.includes('?')&&/^(?:song|notation|swaras|pallavi|anupallavi|charanam|chitta\s*swara(?:m|s)?|muktayi|ettugada|alapana(?:i)?|kalpana\s*swara(?:m|s)?|swara\s*kalpana|swarakalpana)(?=$|\s|\d|\()/.test(key))return prefix.trim();
  if (/^(?:song|notation|swaras|pallavi|anupallavi|charanam|chitta\s*swaram?|chitta\s*swaras|muktayi|ettugada|alapana(?:i)?|swarakalpana|kalpana\s*swaram?|kalpana\s*swaras|swara\s*kalpana)(?:\s*[0-9]+)?(?:\s*\([^:\n]*\))?$/.test(key)) return prefix.trim();
  return null;
}
function normalizePitchNotation(line) {
  const dotted = { 'Ṡ':'S','Ṙ':'R','Ġ':'G','Ṁ':'M','Ṗ':'P','Ḋ':'D','Ṅ':'N','ṡ':'s','ṙ':'r','ġ':'g','ṁ':'m','ṗ':'p','ḋ':'d','ṅ':'n' };
  const normalized = line.replace(/[’‘]/g, '′').replace(/[₁₂₃]/g, x => ({ '₁':'1','₂':'2','₃':'3' })[x]).replace(/[ṠṘĠṀṖḊṄṡṙġṁṗḋṅ]/g, x => dotted[x] + '′').replace(/\u0307/g, '′');
  return normalized.replace(/′/g, "'").replace(/([SRGMPDN])([']+)([123])/g, '$1$3$2');
}
function pitchCount(line) {
  const normalized = normalizePitchNotation(line);
  const notes = /[.′']*[SRGMPDNsrgmpdn][123]?[.′'^_]*(?::[0-9]+(?:\/[0-9]+)?)?/g;
  const matches = [...normalized.matchAll(notes)], remainder = normalized.replace(notes, '').replace(/~[^\s]+/g, '');
  return normalized.trim() && /^[\s|,;\-_^()/\[\]:0123456789.?′']*$/.test(remainder) ? matches.length : null;
}
function readingContext(text){
  return {...declaredStudyConventions(text),sketch:/\balapana\b/i.test(text)&&/\bunmetered\b/i.test(text)};
}
// Declarations on a PDF's first page apply to later pages of the same study.
function mergeContexts(own,inherited){
  if(!inherited)return {...own,aliases:new Map(own.aliases),conflicts:[...new Set(own.conflicts)]};
  const aliases=new Map(inherited.aliases),conflicts=new Set([...inherited.conflicts,...own.conflicts]);
  for(const [bare,variant] of own.aliases){
    if(aliases.has(bare)&&aliases.get(bare)!==variant)conflicts.add(bare);
    else aliases.set(bare,variant);
  }
  return {...own,aliases,conflicts:[...conflicts],upper:own.upper||inherited.upper,lower:own.lower||inherited.lower,dwell:own.dwell||inherited.dwell,slash:own.slash||inherited.slash,sketch:own.sketch||inherited.sketch};
}
function contextDeclarationConflicts(nativeText='',ocrText=''){
  const native=declaredStudyConventions(nativeText),ocr=declaredStudyConventions(ocrText),conflicts=new Set([...native.conflicts,...ocr.conflicts]);
  for(const [bare,variant] of native.aliases)if(ocr.aliases.has(bare)&&ocr.aliases.get(bare)!==variant)conflicts.add(bare);
  return [...conflicts];
}
function studyActivityHints(...texts){
  const source=texts.filter(value=>typeof value==='string').join('\n'),activities=[];
  if(/\balapana(?:i)?\b/i.test(source))activities.push('alapana');
  if(/\b(?:kalpana\s*swara(?:m|s)?|swarakalpana|swara\s+practice)\b/i.test(source))activities.push('kalpanaSwara');
  return [...new Set(activities)];
}
function notationRow(line,context){
  if(pitchCount(line)!==null)return line;
  if(context.sketch&&context.dwell&&context.slash&&/^\s*Phrase sketch:/i.test(line))return line.slice(line.indexOf(':')+1);
  const heading=recoverableHeading(line),colon=line.indexOf(':');
  return colon>=0&&heading&&heading!==line?line.slice(colon+1):'';
}
function musicalCount(text, context=readingContext(text)) {
  return sourceLines(text).reduce((total, line) => {
    return total+(pitchCount(notationRow(line,context))||0);
  }, 0);
}
function pitchSequence(text, context=readingContext(text)){
 return sourceLines(text).flatMap(line=>{
  const row=notationRow(line,context);
  if(!(pitchCount(row)>0))return [];
  let normalized=normalizePitchNotation(row).replace(/([RGMDN])\s+([123₁₂₃])(?=\s|$)/g,'$1$2')
    .replace(/([SRGMPDN][123]?)\s+(['′^_]+)(?=\s|$)/g,(whole,note,mark)=>mark.includes('^')&&!context.upper||mark.includes('_')&&!context.lower?whole:note+mark);
  normalized=normalized.replace(/\b([RGMDN])(?![123])(?=[\s'^_.|,:;]|$)/g,(whole,note)=>context.aliases.get(note)??whole);
  // Preserve local marks as identities for comparison; never rewrite a reading
  // into a different notation vocabulary that its declared-study parser rejects.
  return normalized.match(/[.]?[SRGMPDN][123]?['′.^_]*(?::[0-9]+(?:\/[0-9]+)?)?/g)??[];
 }).join('|');
}
function splitFragmentCount(text, context=readingContext(text)){
 return sourceLines(text).reduce((count,line)=>{
  const row=notationRow(line,context);
  if(!(pitchCount(row)>0))return count;
  return count+row.trim().split(/\s+/).filter(t=>/^(?:[123₁₂₃]|['′.])$/.test(t)||t==='^'&&context.upper||t==='_'&&context.lower).length;
 },0);
}
export function selectPDFReading(nativeText, recognized, inheritedNative = '') {
  const rawReadings = { nativeText, ocrText: recognized };
  if (!nativeText.trim()) {
    // OCR-only page: conflicting declarations still block, with or without a page-1 context.
    const ocrOnly = mergeContexts(readingContext(recognized), inheritedNative ? readingContext(inheritedNative) : null);
    if (ocrOnly.conflicts.length) return { text: '', method: 'unresolved', ambiguous: true, rawReadings, unresolvedActivities: ['song','alapana','kalpanaSwara'], reason: 'Conflicting source-study conventions were declared in the OCR reading. Both raw readings are retained; correct the reading before relying on the study.' };
    return { text: recognized, method: 'ocr', ambiguous: false, rawReadings };
  }
  const inheritedCtx=inheritedNative?readingContext(inheritedNative):null;
  const nativePageContext=readingContext(nativeText),nativeContext=mergeContexts(nativePageContext,inheritedCtx),ocrContext=readingContext(recognized);
  const nativeNotation=nativeContext,ocrNotation=mergeContexts(ocrContext,inheritedCtx);
  const ocrCount=musicalCount(recognized,ocrNotation),nativeCount=musicalCount(nativeText,nativeNotation),splitTie=ocrCount===nativeCount&&ocrCount>0&&splitFragmentCount(nativeText,nativeNotation)>0&&splitFragmentCount(recognized,ocrNotation)===0&&pitchSequence(nativeText,nativeNotation)===pitchSequence(recognized,ocrNotation);
  const inheritedConflict=nativeContext.conflicts.length>0||ocrNotation.conflicts.length>0;
  const changedConventions=['upper','lower','dwell','slash'].some(key=>nativePageContext[key]&&!ocrContext[key])||
    [...nativePageContext.aliases].some(([note,variant])=>ocrContext.aliases.get(note)!==variant)||nativePageContext.conflicts.length>0||ocrContext.conflicts.length>0||inheritedConflict;
  if(changedConventions){
    const reason='OCR omitted or changed locally declared source-study conventions. Both raw readings are retained; correct the reading before relying on the study.';
    if(nativeCount>0&&!nativeContext.conflicts.length&&!ocrNotation.conflicts.length)return {text:nativeText,method:'nativeText',ambiguous:false,partial:true,rawReadings,selectionReason:reason};
    return {text:'',method:'unresolved',ambiguous:true,rawReadings,unresolvedActivities:['song','alapana','kalpanaSwara'],reason};
  }
  const nativeNotes=pitchSequence(nativeText,nativeNotation).split('|').filter(Boolean),ocrNotes=pitchSequence(recognized,ocrNotation).split('|').filter(Boolean);
  let kept=0;for(const candidate of ocrNotes){const wanted=nativeNotes[kept];if(!wanted)break;const a=wanted.match(/^(\.?[SRGMPDN])([123₁₂₃]?)(['′.^_]*)(?::([0-9]+(?:\/[0-9]+)?))?$/),b=candidate.match(/^(\.?[SRGMPDN])([123₁₂₃]?)(['′.^_]*)(?::([0-9]+(?:\/[0-9]+)?))?$/);if(a&&b&&a[1]===b[1]&&(!a[2]||a[2]===b[2])&&a[3]===b[3]&&(!a[4]||a[4]===b[4]))kept++;}
  if (ocrCount < nativeCount || ocrCount===nativeCount&&!splitTie) return { text: nativeText, method: 'nativeText', ambiguous: false, rawReadings };
  // Keep a single musical reading. Recover metadata/headings, never append native music.
  const normalize = value => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const recognizedKey = normalize(recognized), seen = new Set(), headings = [];
  const recognizedSections = new Set(sourceLines(recognized).map(line => recoverableHeading(line.trim())).filter(Boolean).filter(heading => !/[:：=＝]| [—–-] /.test(heading)).map(normalize));
  const sectionKeys = new Set(), nativeActivities = new Set();
  for (const line of sourceLines(nativeText)) {
    const heading = recoverableHeading(line.trim());
    if (!heading) continue;
    const field = /[:：=＝]| [—–-] /.exec(heading);
    const headingKey = (field ? heading.slice(0, field.index) : heading).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^[#\s]+|\s+$/g, '').replace(/\s+/g, ' ');
    if (!metadataKeys.has(headingKey)) sectionKeys.add(normalize(heading));
    if (/^alapana(?:i)?(?:\s|\d|\(|$)/.test(headingKey)) nativeActivities.add('alapana');
    else if (/^(?:kalpana|swara\s*kalpana|swarakalpana)/.test(headingKey)) nativeActivities.add('kalpanaSwara');
    else if (!metadataKeys.has(headingKey)) nativeActivities.add('song');
    const key = normalize(heading);
    if (key && !(metadataKeys.has(headingKey) ? recognizedKey.includes(key) : recognizedSections.has(key)) && !seen.has(key)) { seen.add(key); headings.push(heading); }
  }
  const missingSectionHeading = headings.some(heading => {
    const field = /[:：=＝]| [—–-] /.exec(heading), key = (field ? heading.slice(0, field.index) : heading).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^[#\s]+|\s+$/g, '').replace(/\s+/g, ' ');
    return !metadataKeys.has(key);
  });
  if (sectionKeys.size > 1 && missingSectionHeading) return { text: '', method: 'unresolved', ambiguous: true, rawReadings, unresolvedActivities: [...nativeActivities],
    reason: 'Multiple source section headings cannot be placed into unlabelled OCR music. Both readings are retained; classify/correct the reading before preparation.' };
  if(ocrCount>nativeCount&&nativeNotes.length&&kept<nativeNotes.length)return {text:nativeText,method:'nativeText',ambiguous:false,partial:true,rawReadings,selectionReason:'OCR contains extra pitches but conflicts with known native note/variant/register/timing information. Native reading retained; additional OCR content needs review.'};
  return { text: [...headings, recognized].join('\n'), method: 'ocr', ambiguous: false, rawReadings,...(splitTie?{selectionReason:'Equal notation counts; OCR selected because native text contains separated variant/register fragments. Both readings remain unconfirmed.'}:{}) };
}
async function localPDFJS(provided) {
  const lib = provided || await import('../vendor/pdf.mjs');
  if (lib.GlobalWorkerOptions && !lib.GlobalWorkerOptions.workerSrc) lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.mjs', import.meta.url).href;
  if (typeof lib.getDocument !== 'function') throw new Error('The local PDF reader is unavailable.');
  return lib;
}
function throwIfAborted(signal) { if (signal?.aborted) throw signal.reason || new DOMException('Extraction cancelled.', 'AbortError'); }
function kindFor(name, type) {
  const ext = name.toLowerCase().split('.').pop();
  if (['rtf','rtfd','html','htm','xhtml','doc','docx','odt','pages'].includes(ext) || ['text/rtf','application/rtf','text/html','application/xhtml+xml','application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(type)) return 'unsupportedText';
  if (type === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'heic', 'heif', 'tif', 'tiff', 'gif', 'bmp'].includes(ext)) return 'image';
  if (['text/plain','text/markdown','text/csv'].includes(type) || ['txt', 'text', 'md', 'csv'].includes(ext)) return 'text';
  return 'attachment';
}

function isPageOneStudyContextCandidate(name,nativeText,ocrText,pageCount){
  if(pageCount<2)return false;
  const source=`${name}\n${nativeText}\n${ocrText}`;
  if(!/\b(?:swara\s+practice|alapana)\b/i.test(source))return false;
  const native=declaredStudyConventions(nativeText),ocr=declaredStudyConventions(ocrText);
  if(![native,ocr].some(context=>context.aliases.size||context.upper||context.lower||context.dwell||context.slash))return false;
  if(/^\s*Phrase sketch:/im.test(source))return false;
  if(/six\s+columns\s+are\s+pulses\s+1\s+through\s+6/i.test(source)&&/^\s*\d{1,4}\s+[124]\s+\S+(?:\s+\S+){5,}\s*$/m.test(source))return false;
  return true;
}
async function pageImage(page) {
  let viewport = page.getViewport({ scale: 1.5 });
  const limit = 8_000_000;
  if (viewport.width * viewport.height > limit) viewport = page.getViewport({ scale: 1.5 * Math.sqrt(limit / (viewport.width * viewport.height)) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The PDF page could not be rendered for local OCR.');
    await page.render({ canvasContext: context, viewport }).promise;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('The PDF page image could not be read.');
    return blob;
  } finally {
    // Release the bounded render canvas on failure too; raw PDF/text stays retained.
    canvas.width = 0; canvas.height = 0;
  }
}

const MAX_PAGE_LANES = 4;
// Progress is a page counter for the UI; it is dispatched on the document (module scope, so the global document is used).
function reportPageProgress(done, total, sourceName) {
  // Progress is best-effort: a reporting failure must never fail the extraction it describes.
  try {
    if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function' && typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent('extractionprogress', { detail: { done, total, sourceName } }));
  } catch { /* ignore */ }
}
export async function extractSources(inputs, { pdfjs, ocr, signal, concurrency } = {}) {
  if (!Array.isArray(inputs) || inputs.length > EXTRACTION_LIMITS.files) throw new Error('Choose at most 20 source files for extraction. Originals remain preserved.');
  const pages = [], studyContexts = [], issues = [], files = [], readings = [];
  const labelDigests = new Map();
  for (const input of inputs) {
    const name = input?.name || input?.originalName || 'Untitled source', digest = input?.sha256;
    if (typeof name === 'string' && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)) {
      const key = name + '\0' + digest.slice(0, 12);
      if (!labelDigests.has(key)) labelDigests.set(key, new Set());
      labelDigests.get(key).add(digest);
    }
  }
  let totalBytes = 0, totalCharacters = 0, rawReadingCharacters = 0, processedPages = 0;
  for (const input of inputs) {
    throwIfAborted(signal);
    const blob = input instanceof Blob ? input : input?.blob;
    const name = input?.name ?? input?.originalName ?? 'Untitled source';
    const digest = input?.sha256 ?? null;
    const validDigest = typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest);
    const originalNames = Array.isArray(input?.originalNames) ? [...input.originalNames] : [name];
    const validLabel = typeof name === 'string' && name.length > 0 && name.length <= 1024 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(name) &&
      (input?.originalNames === undefined || Array.isArray(input.originalNames)) && originalNames.length <= 100 &&
      originalNames.every(n => typeof n === 'string' && n.length > 0 && n.length <= 1024 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(n));
    const shortLabelCollision = validLabel && validDigest && labelDigests.get(name + '\0' + digest.slice(0, 12))?.size > 1;
    const sourceName = !validLabel ? 'Unsupported source label' : validDigest ? name + ' · revision ' + (shortLabelCollision ? digest : digest.slice(0, 12)) : name;
    const type = blob?.type || input?.type || '';
    const file = { id: input?.id || null, originalName: name, sourceName, originalNames, aliasNames: originalNames.filter(n => n !== name), type, bytes: blob?.size || 0, sha256: digest, extractedPages: 0, method: null, studyActivityHints: studyActivityHints(name), status: 'retained', issues: [] };
    files.push(file);
    function notice(message) { const value = sourceName + ': ' + message; issues.push(value); file.issues.push(value); }
    function append(text, pageNumber, method) {
      if (typeof text !== 'string' || !text.trim()) { notice('page ' + pageNumber + ' has no readable text. Original retained.'); file.status = 'partial'; return; }
      if (text.length > EXTRACTION_LIMITS.characters - totalCharacters) { notice('page ' + pageNumber + ' exceeds the 500,000-character extraction limit; no partial page was added.'); file.status = 'partial'; return; }
      if (text.includes('\0')) { notice('page ' + pageNumber + ' contains unresolved null characters; no musical text was added.'); file.status = 'partial'; return; }
      totalCharacters += text.length;
      pages.push({ sourceName, originalName: name, sha256: digest, pageNumber, text, method });
      file.studyActivityHints = [...new Set([...file.studyActivityHints, ...studyActivityHints(text)])];
      file.extractedPages++; file.method = file.method && file.method !== method ? 'mixed' : method;
      if (file.status !== 'partial') file.status = 'extracted';
    }
    function appendStudyContext(text, method, nativeText='', ocrText='', reading=null){
      if(typeof text!=='string'||!text.trim()){notice('page 1 context was empty; no later study declarations were inferred. Original retained.');file.status='partial';return {stored:false,contextText:'',declarationConflicts:[]};}
      if(!validDigest){notice('page 1 study context was not used because the exact PDF revision checksum is unavailable. Original retained.');file.status='partial';return {stored:false,contextText:'',declarationConflicts:[]};}
      if(text.length>EXTRACTION_LIMITS.characters-totalCharacters){notice('page 1 context exceeds the 500,000-character extraction limit; no context was added. Original retained.');file.status='partial';return {stored:false,contextText:'',declarationConflicts:[]};}
      if(text.includes('\0')){notice('page 1 context contains unresolved null characters; no study context was added. Original retained.');file.status='partial';return {stored:false,contextText:'',declarationConflicts:[]};}
      const declarationConflicts=contextDeclarationConflicts(nativeText||text,ocrText);
      totalCharacters+=text.length;
      studyContexts.push({sourceName,originalName:name,sha256:digest,pageNumber:1,contextOnly:true,text,nativeText,ocrText,method,selectedMethod:reading?.method??method,ambiguous:Boolean(reading?.ambiguous),declarationConflicts,...(reading?.reason?{reason:reading.reason}:{}),...(reading?.selectionReason?{selectionReason:reading.selectionReason}:{})});
      file.studyActivityHints=[...new Set([...file.studyActivityHints,...studyActivityHints(text,nativeText,ocrText)])];
      file.contextPages=[...new Set([...(file.contextPages??[]),1])];file.contextMethod=file.contextMethod&&file.contextMethod!==method?'mixed':method;
      notice('page 1 supplies declarations as context for later pages of this exact PDF. It is not included as playable study notation.');
      return {stored:true,contextText:declarationConflicts.length?'':text,declarationConflicts};
    }
    if (!validLabel) { notice('filename or aliases are empty, oversized, or contain control characters or line separators. Original retained; no text extracted.'); file.status = 'failed'; continue; }
    if (digest !== null && !validDigest) { notice('source revision checksum is invalid; no text extracted.'); file.status = 'failed'; continue; }
    if (!(blob instanceof Blob)) { notice('could not read the local file; no text extracted.'); file.status = 'failed'; continue; }
    const kind = kindFor(name, type);
    if (kind === 'unsupportedText') { notice('rich-text/HTML/office-document extraction is not supported. Original retained; paste plain note text or export a PDF/plain-text copy. Raw markup was not treated as notation.'); file.status = 'partial'; continue; }
    if (kind === 'attachment') { notice(type.startsWith('audio/') ? 'audio retained as a reference; audio-to-melody transcription is not supported.' : 'file format is not supported for text extraction. Original retained; use plain text, a PDF, or a supported image.'); continue; }
    if (!blob.size || blob.size > EXTRACTION_LIMITS.fileBytes || blob.size > EXTRACTION_LIMITS.batchBytes - totalBytes) { notice('empty, larger than 16 MiB, or beyond the 32 MiB batch limit; no text extracted.'); file.status = 'partial'; continue; }
    totalBytes += blob.size;
    const available = EXTRACTION_LIMITS.pages - processedPages;
    if (available <= 0) { notice('64-page extraction limit reached; no text extracted.'); file.status = 'partial'; continue; }
    try {
      if (kind === 'text') {
        processedPages++;
        append(decodeSourceText(await blob.arrayBuffer()), 1, 'plainText');
      } else if (kind === 'image') {
        processedPages++;
        if (typeof ocr !== 'function') { notice('image OCR is not installed in this offline version. Original retained; paste/transliterate its notation as text.'); file.status = 'partial'; continue; }
        const text = await ocr(blob, { sourceName, pageNumber: 1, signal });
        throwIfAborted(signal);
        append(text, 1, 'ocr');
        notice('OCR is an unconfirmed draft; check swaras, octave marks and rhythm against the original image.');
      } else {
        const lib = await localPDFJS(pdfjs), data = new Uint8Array(await blob.arrayBuffer());
        const loading = lib.getDocument({ data, isEvalSupported: false, useSystemFonts: true, stopAtErrors: false,
          standardFontDataUrl: new URL('../vendor/standard_fonts/', import.meta.url).href,
          cMapUrl: new URL('../vendor/cmaps/', import.meta.url).href, cMapPacked: true });
        const abort = () => { void loading.destroy(); };
        signal?.addEventListener('abort', abort, { once: true });
        let document;
        try {
          document = await loading.promise;
          if (!Number.isInteger(document.numPages) || document.numPages <= 0) throw new Error('No PDF pages were found.');
          const count = Math.min(document.numPages, available);
          if (count < document.numPages) { notice('only the first ' + count + ' of ' + document.numPages + ' pages fit the 64-page batch limit. Remaining pages are retained in the original.'); file.status = 'partial'; }
          processedPages += count;
          let pageOneContextText = '';
          // Pages are read in bounded parallel lanes. Every decision that depends on earlier pages (page-1 study context,
          // character and raw-reading budgets, notices, file status) is made in page order by the commit loop below.
          const width = Math.max(1, Math.min(MAX_PAGE_LANES, concurrency ?? (typeof ocr === 'function' ? ocrPoolSize() : 2), count));
          const pending = Array.from({ length: count + 1 }, () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; });
          const readPage = async index => {
            if (signal?.aborted) return { cancelled: true };
            let page = null, nativeText = '', pageError = null, recognized, ocrError = null;
            try { page = await document.getPage(index); nativeText = pdfItemsText((await page.getTextContent()).items); }
            catch (error) { pageError = error; }
            if (!pageError && typeof ocr === 'function') {
              try { recognized = await ocr(await pageImage(page), { sourceName, pageNumber: index, signal }); }
              catch (error) { ocrError = error; }
            }
            return { page, nativeText, pageError, recognized, ocrError };
          };
          let nextToRead = 1, committed = 0; const gates = [], lookahead = 2 * width;
          const lane = async () => {
            while (nextToRead <= count) {
              const index = nextToRead++;
              while (index > committed + lookahead && !signal?.aborted) await new Promise(open => gates.push(open));
              pending[index].resolve(await readPage(index).catch(error => ({ pageError: error, nativeText: '' })));
            }
          };
          const lanes = Array.from({ length: width }, lane);
          void Promise.all(lanes).catch(() => {});
          try {
          for (let index = 1; index <= count; index++) {
            throwIfAborted(signal);
            const ready = await pending[index].promise;
            throwIfAborted(signal);
            const { page, nativeText, pageError, recognized, ocrError } = ready;
            try {
              if (pageError) throw pageError;
              file.studyActivityHints=[...new Set([...file.studyActivityHints,...studyActivityHints(name,nativeText)])];
              if (typeof ocr === 'function') {
                try {
                  if (ocrError) throw ocrError;
                  throwIfAborted(signal);
                  const contextCandidate=index===1&&isPageOneStudyContextCandidate(name,nativeText,recognized,document.numPages);
                  file.studyActivityHints=[...new Set([...file.studyActivityHints,...studyActivityHints(recognized)])];
                  if (typeof recognized !== 'string' || !recognized.trim()) {
                    const contextResult=contextCandidate&&nativeText?appendStudyContext(nativeText,'nativeText',nativeText,''):null,contextUsed=Boolean(contextResult?.stored);
                    if(contextUsed&&index===1)pageOneContextText=contextResult.contextText;
                    if (nativeText&&!contextUsed&&!contextCandidate) append(nativeText, index, 'nativeText');
                    notice(contextUsed?'page 1: rendered-page OCR found no text. Native declarations are retained as context only; check the original before relying on them.':contextCandidate?'page 1 study context was unavailable; it was not treated as playable notation.':'page ' + index + ': rendered-page OCR found no text. Native text retained if present; image/vector notation may be missing.'); file.status = 'partial';
                  } else {
                    const reading = selectPDFReading(nativeText, recognized, index > 1 ? pageOneContextText : '');
                    let rawReadingRetained=false;
                    if (nativeText.length + recognized.length <= EXTRACTION_LIMITS.characters - rawReadingCharacters) {
                      readings.push({ sourceName, originalName: name, sha256: digest, pageNumber: index, ...reading.rawReadings, selectedMethod: reading.method, ambiguous: reading.ambiguous, ...(reading.selectionReason?{selectionReason:reading.selectionReason}:{}) });
                      rawReadingCharacters += nativeText.length + recognized.length;
                      rawReadingRetained=true;
                    } else { notice('page ' + index + ': both raw text readings exceed the 500,000-character retention limit. Original PDF retained; no partial raw reading was stored.'); file.status = 'partial'; }
                    const contextText=nativeText.trim()?nativeText:(!reading.ambiguous&&reading.method==='ocr'?reading.text:'');
                    const contextResult=contextCandidate&&rawReadingRetained?appendStudyContext(contextText,nativeText.trim()?'nativeText':'ocr',nativeText,recognized,reading):null,contextUsed=Boolean(contextResult?.stored);
                    if(contextUsed&&index===1)pageOneContextText=contextResult.contextText;
                    if (reading.ambiguous) {
                      notice('page ' + index + ': ' + reading.reason); file.status = 'partial';
                      const pageOneContextLoss=contextUsed&&index===1&&!contextResult.declarationConflicts.length&&/^OCR omitted or changed locally declared source-study conventions/.test(reading.reason??'');
                      if(!pageOneContextLoss)file.unresolvedActivities = [...new Set([...(file.unresolvedActivities || []), ...(reading.unresolvedActivities || [])])];
                    }
                    else if(!contextUsed&&!contextCandidate) append(reading.text, index, reading.method);
                    else if(contextCandidate&&!contextUsed) file.status='partial';
                    if(reading.partial){file.status='partial';if(!(contextUsed&&index===1))file.unresolvedActivities=[...new Set([...(file.unresolvedActivities??[]),'alapana','kalpanaSwara'])];}
                    if(reading.selectionReason)notice('page '+index+': '+reading.selectionReason);
                    notice('page ' + index + ': rendered-page OCR checked. A notation-count heuristic is not proof of correct pitches, octave marks, rhythm or complete image content.');
                  }
                } catch (error) {
                  throwIfAborted(signal);
                  const contextCandidate=index===1&&isPageOneStudyContextCandidate(name,nativeText,'',document.numPages);
                  const contextResult=contextCandidate&&nativeText?appendStudyContext(nativeText,'nativeText',nativeText,''):null,contextUsed=Boolean(contextResult?.stored);
                  if(contextUsed&&index===1)pageOneContextText=contextResult.contextText;
                  if (nativeText&&!contextUsed&&!contextCandidate) append(nativeText, index, 'nativeText');
                  notice(contextUsed?'page 1: rendered-page OCR failed (' + (error.message || 'unreadable page image') + '). Native declarations are retained as context only; check the original before relying on them.':contextCandidate?'page 1 study context was unavailable; it was not treated as playable notation.':'page ' + index + ': rendered-page OCR failed (' + (error.message || 'unreadable page image') + '). Native text retained if present; image/vector notation may be missing.'); file.status = 'partial';
                }
              } else if (nativeText) {
                const contextCandidate=index===1&&isPageOneStudyContextCandidate(name,nativeText,'',document.numPages);
                if(contextCandidate){const contextResult=appendStudyContext(nativeText,'nativeText',nativeText,'');if(contextResult.stored&&index===1)pageOneContextText=contextResult.contextText;}
                else append(nativeText,index,'nativeText');
              }
              else { notice('page ' + index + ' has no extractable text; scanned/vector notation needs local OCR or manual text entry. Original retained.'); file.status = 'partial'; }
              page.cleanup?.();
            } catch (error) {
              throwIfAborted(signal);
              notice('page ' + index + ' extraction failed (' + (error.message || 'unreadable PDF page') + '). Original retained.'); file.status = 'partial';
            }
            // Release this page's read result; its text is already in the committed output, and the file-wide array must not keep it alive.
            pending[index] = null;
            committed = index; for (const open of gates.splice(0)) open();
            reportPageProgress(index, count, sourceName);
          }
          } finally {
            committed = Infinity; for (const open of gates.splice(0)) open();
          }
          notice('PDF text order, octave marks, rhythm and image/vector notation may be incomplete. Text extraction is not a faithful musical transcription.');
        } finally {
          signal?.removeEventListener('abort', abort);
          if (document) await document.destroy(); else await loading.destroy();
        }
      }
    } catch (error) {
      throwIfAborted(signal);
      notice('extraction failed (' + (error.message || 'unsupported encoding or source') + '). Original retained.'); file.status = file.extractedPages ? 'partial' : 'failed';
    }
  }
  const preparedText = pages.map(p => {
    const literalText = sourceLines(p.text).map(line => isReservedImportMetadataLine(line) ? 'Literal source metadata: ' + line : line).join('\n');
    return 'Imported file: ' + p.sourceName + '\nImported page: ' + p.pageNumber + '\n' + literalText;
  }).join('\n\n');
  return { text: preparedText, pages, studyContexts, issues, files, readings };
}

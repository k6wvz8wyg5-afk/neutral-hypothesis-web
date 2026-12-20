import {readZip,MAX_ARCHIVE_BYTES,MAX_EXTRACTED_BYTES,formatBytes,isNoteMetadataEntry} from './zip.js';
import {STORAGE_LIMITS} from './storage.js';
import {decodeSourceText} from './import.js';
import {songTitleDefault} from './music.js';
// Note-import budget, separate from the offline-library quota (STORAGE_LIMITS.batchBytes, 256 MiB, which limits the originals kept offline).
// zipBytes: largest picked ZIP file (512 MiB). extractedBytes: largest total of the entries kept from it (512 MiB). Ignored Finder metadata (isNoteMetadataEntry in zip.js) is not budgeted; an orphan ._ file is budgeted only when admitted, and parseNoteEntries leaves it out of the note's files when it has the AppleDouble magic; an over-limit one is skipped and listed. The entry-count limit (2000 directory entries) counts every entry, metadata included.
// Per-file limit: STORAGE_LIMITS.fileBytes (96 MiB). An attachment over it, one whose compressed data is bloated for its declared size, or one that does not fit the remaining extractedBytes budget,
// is skipped and listed (bundle.skippedAttachments), one attachment at a time. Skipped entries are never decompressed or checksummed for import. Other import checks (for example multiple Markdown files, the file-count limit, oversized note text, missing referenced attachments) can still refuse a whole note.
// The Markdown note text is admitted first (it reserves budget); the other attachments are admitted in a canonical order (NFC path, then size; orphan ._ candidates last),
// so, for the same entries (names, declared unpacked sizes, the compressed sizes of DEFLATE entries, and the canIgnore and canSkip results, which read the whole name set), reordering the ZIP entries does not change which attachments are kept or skipped (duplicate and NFC/case-colliding names are rejected before admission). The listed file order still follows the archive.
export const NOTE_IMPORT_LIMITS=Object.freeze({zipBytes:MAX_ARCHIVE_BYTES,extractedBytes:MAX_EXTRACTED_BYTES});
// Display strings are generated from the same constants that the parser enforces.
export const NOTE_LIMIT_TEXT=Object.freeze({zipCeiling:formatBytes(NOTE_IMPORT_LIMITS.zipBytes),extractedTotal:formatBytes(NOTE_IMPORT_LIMITS.extractedBytes),perFile:formatBytes(STORAGE_LIMITS.fileBytes),libraryQuota:formatBytes(STORAGE_LIMITS.batchBytes)});
export const NOTE_LIMIT_NOTICE=` The source ZIP limits are ${NOTE_LIMIT_TEXT.zipCeiling} for the ZIP file and ${NOTE_LIMIT_TEXT.extractedTotal} of extracted entries in total (.DS_Store, __MACOSX/ and ._ files that have a matching file are not counted), with ${NOTE_LIMIT_TEXT.perFile} per file. They are separate from the ${NOTE_LIMIT_TEXT.libraryQuota} offline-library quota, and choosing fewer offline copies cannot bypass them. Nothing was imported.`;
// Shown in the note selection screen for each skipped attachment, by reason (app.js renders it with escaped text).
export const NOTE_SKIP_TEXT=Object.freeze({
  headings:Object.freeze({file:'Skipped (too large to keep offline)',total:'Skipped (over the note import size budget)',damaged:'Skipped (looks damaged)'}),
  perFile:`This app keeps files up to ${NOTE_LIMIT_TEXT.perFile} offline. Attachments are skipped one at a time; other import checks can still refuse a whole note.`,
  total:`The files in this note, not counting .DS_Store, __MACOSX/ and ._ files that have a matching file, add up to more than ${NOTE_LIMIT_TEXT.extractedTotal} when unpacked; this file was skipped. Attachments are skipped one at a time; other import checks can still refuse a whole note.`,
  damaged:'This file looks damaged: its stored size is much larger than expected for its declared size, so it was not imported. Export the note again, compress the folder again, and choose the ZIP again.',
  action:'To include it, shorten or split the file, compress the folder again, and choose the ZIP again.',
});
export const NOTE_TEXT_TOO_LARGE='The note text exceeds the supported 2 MB reading size.';
// Only a note over the 2 MB reading limit (the requiredLimit path) gets NOTE_TEXT_TOO_LARGE. A Markdown-named entry over the per-file limit (96 MiB) may be an attachment, so its message does not say it is the note text: it names the file and its size and says what to do.
// The error code is unchanged (zip-limit-file on the ZIP error that caused it).
export function markdownLimitMessage(error){
 if(error?.requiredLimit!==undefined||!Number.isFinite(error?.entrySize))return NOTE_TEXT_TOO_LARGE;
 const name=displayName(String(error.entryName??'').split('/').pop());
 const mib=(error.entrySize/1048576).toFixed(1);
 return 'The Markdown file "'+name+'" in this ZIP is '+mib+' MiB, over the '+(STORAGE_LIMITS.fileBytes/1048576)+' MiB per-file limit. If it is an attachment rather than the note, rename it so its name does not end in .md, or remove it from the note folder, then choose the ZIP again. If it is the note itself, shorten it to 2 MB or less, then choose the ZIP again.';
}
const NOTE_TEXT_BYTES=2_000_000;
// Size limit for the one note candidate, applied to its declared size during ZIP admission, before the note's data is decompressed. Returns undefined for other entries and when the archive has more than one candidate (the existing 'choose one note' error then applies).
function noteTextLimit(name,names){
  if(!isNoteCandidate(name,names))return undefined;
  const candidates=[...names].filter(n=>isNoteCandidate(n,names)).length;
  return candidates===1?NOTE_TEXT_BYTES:undefined;
}
// A note candidate is a .md entry that is neither Finder metadata nor a ._-named entry. The ._ rule is by NAME only: admission decides from the entry name, not its content, so it cannot tell an AppleDouble sidecar from a Markdown file whose name starts with ._.
// A ._-named .md entry is therefore not a candidate for the 2 MB note limit (noteTextLimit), and admission may skip it by name (noteAttachmentSkippable). parseNoteEntries still decides a ._ entry that was admitted by its content (AppleDouble magic 0x00051607).
export function isNoteCandidate(name,names){
  return /\.md$/i.test(name)&&!isNoteMetadataEntry(name,names)&&!String(name).split('/').at(-1).startsWith('._');
}
// Note candidates (non-._ .md entries) are never skipped. parseNoteEntries picks the note only by count (exactly one .md entry, at any depth; the notes.length check below), never by folder, size or position, so admission cannot tell which of several candidates is the note: skipping one could import the wrong file as the note. Every such candidate therefore stays required. A Markdown-named file over 96 MiB that is not Finder metadata and not `._`-prefixed, beside the note, refuses the import with the Markdown-file message from markdownLimitMessage, which names that file and its size (the readNotesBundle catch). A note over 2 MB keeps the plain NOTE_TEXT_TOO_LARGE text (requiredLimit).
// Exact residuals for ._-named .md entries: (a) one over the per-file limit, or one that does not fit the budget, is skipped by name, listed in skippedAttachments with its size and reason. Skipped entries are never decompressed or checksummed for import; the rest of the note imports only if the other checks pass. If it is the only .md entry, the choose-one-note error applies. (b) one within the limits is admitted and read; parseNoteEntries excludes it only if its content has the AppleDouble magic. Without the magic it counts as a Markdown file, so beside a real note the import is refused with the choose-one-note error.
// Other entries, including ._ files and non-Markdown files, can be skipped. names defaults to the entry's own name for single-name callers.
export const noteAttachmentSkippable=(name,names=new Set([name]))=>!isNoteCandidate(name,names);
// Every attachment that will not be kept offline: omitted on the selection screen (origin 'omitted', with its File) and skipped while reading the ZIP
// (origin 'skipped', with its listed name). One list feeds the selection notice, the save confirmation and its acknowledgement check.
export function unkeptAttachments(files,selectedIndexes,skippedAttachments){
 const selected=new Set(selectedIndexes);
 return [...files.map((file,i)=>({origin:'omitted',name:file.name,file})).filter((_,i)=>!selected.has(i)),...(skippedAttachments??[]).map(s=>({origin:'skipped',name:s.name,file:null}))];
}
// Control characters replaced; names longer than 60 characters shortened to 59 plus an ellipsis.
function displayName(name){const clean=String(name).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'?');return clean.length>60?clean.slice(0,59)+'…':clean;}

const mime=name=>({pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',heic:'image/heic',gif:'image/gif',avif:'image/avif',mp3:'audio/mpeg',m4a:'audio/mp4',wav:'audio/wav',caf:'audio/x-caf',aac:'audio/aac',ogg:'audio/ogg',webm:'video/webm',mp4:'video/mp4',md:'text/markdown',txt:'text/plain',text:'text/plain'})[name.split('.').pop().toLowerCase()]||'application/octet-stream';
function linkedPath(markdownPath,target){
  target=target.trim();if(target.startsWith('<')&&target.endsWith('>'))target=target.slice(1,-1);
  if(/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target))return null;
  target=target.split('#')[0];try{target=decodeURIComponent(target);}catch{throw new Error('A note attachment link has invalid URL encoding.');}
  if(target.includes('\\')||target.startsWith('/'))throw new Error('A note attachment link leaves its exported folder.');
  const parts=markdownPath.split('/').slice(0,-1);
  for(const part of target.split('/')){if(!part||part==='.')continue;if(part==='..'){if(!parts.length)throw new Error('A note attachment link leaves its exported folder.');parts.pop();}else parts.push(part);}
  return parts.join('/');
}
// Parse only attachment destinations; retain the original Markdown unchanged.
// The limit bounds malformed destinations without adding a Markdown dependency.
function* attachmentLinks(text){
 const prefix=/!?\[([^\]\n]*)\]\(/g;
 for(let match;(match=prefix.exec(text));){
  let cursor=prefix.lastIndex,target='',closed=false;
  const limit=Math.min(text.length,cursor+32768);
  while(cursor<limit&&/[ \t]/.test(text[cursor]))cursor++;
  if(text[cursor]==='<'){
   cursor++;let angleClosed=false;
   while(cursor<limit&&!/[\r\n]/.test(text[cursor])){
    if(text[cursor]==='>'){angleClosed=true;cursor++;break;}
    if(text[cursor]==='\\'&&/[()<>]/.test(text[cursor+1]??'')){target+=text[cursor+1];cursor+=2;}else target+=text[cursor++];
   }
   if(angleClosed){while(cursor<limit&&/[ \t]/.test(text[cursor]))cursor++;if(text[cursor]===')'){closed=true;cursor++;}}
  }else{
   let depth=1;
   while(cursor<limit&&!/[\r\n]/.test(text[cursor])){
    const char=text[cursor++];
    if(char==='\\'&&/[()]/.test(text[cursor]??'')){target+=text[cursor++];continue;}
    if(char==='(')depth++;
    if(char===')'&&--depth===0){closed=true;break;}
    target+=char;
   }
  }
  if(!closed)throw new Error('A note attachment link has unmatched delimiters or exceeds the supported destination length.');
  prefix.lastIndex=cursor;yield {label:match[1],target};
 }
}
// Name shown for an attachment: its link label when the note gives one (with the original extension), else its file name.
function attachmentName(original,label){
  const extension=original.includes('.')?'.'+original.split('.').pop():'';
  let name=label?label.replace(/[\/\\\u0000-\u001f]/g,'_'):original;
  if(label&&extension&&!name.toLowerCase().endsWith(extension.toLowerCase()))name+=extension;
  return name.slice(0,500);
}
// skipped: [{name,size,reason}] from readZip (reason 'file': over the per-file limit; 'total': over the remaining budget; 'damaged': compressed data bloated for its declared size). They are not in entries.
export async function parseNoteEntries(entries,options={}){
  if(!Array.isArray(entries)||entries.some(e=>typeof e?.name!=='string'||!(e.blob instanceof Blob))||new Set(entries.map(e=>e.name)).size!==entries.length)throw new Error('The note package has invalid or duplicate files.');
  const skipped=options.skipped??[],skippedPaths=new Map(skipped.map(s=>[s.name,s]));
  // Metadata is classified by the same predicate readZip uses for admission; entries readZip already ignored arrive in options.ignored.
  const meaningful=[],excludedMetadata=[...(options.ignored??[])],paths=new Set(entries.map(e=>e.name));
  for(const entry of entries){
    // Orphan AppleDouble files (._name with no same-named sibling) are excluded here by the AppleDouble magic 0x00051607. Admission does not decompress entry content before budgeting, so this one case stays a parse-time rule.
    const base=entry.name.split('/').at(-1);let magic=false;
    if(base.startsWith('._')){const header=new Uint8Array(await entry.blob.slice(0,4).arrayBuffer());magic=header.length===4&&header[0]===0&&header[1]===5&&header[2]===22&&header[3]===7;}
    if(isNoteMetadataEntry(entry.name,paths)||magic)excludedMetadata.push(entry.name);else meaningful.push(entry);
  }
  const notes=meaningful.filter(e=>/\.md$/i.test(e.name));
  if(notes.length!==1)throw new Error('Choose a ZIP containing one exported Apple Note (.md) and its Attachments folder.');
  if(meaningful.length>STORAGE_LIMITS.filesPerBatch)throw new Error(`This note exceeds the ${STORAGE_LIMITS.filesPerBatch}-source-file count supported in one import. Split it into separate exported notes; nothing has been imported.`);
  const markdown=notes[0];if(markdown.blob.size>NOTE_TEXT_BYTES)throw new Error(NOTE_TEXT_TOO_LARGE);
  const originalText=decodeSourceText(await markdown.blob.arrayBuffer()),byPath=new Map(meaningful.map(e=>[e.name,e]));
  const labels=new Map(),references=[];
  for(const {label,target} of attachmentLinks(originalText)){
    const path=linkedPath(markdown.name,target);if(path===null)continue;
    if(!byPath.has(path)&&!skippedPaths.has(path))throw new Error('The exported note is missing an attachment: '+path+'. Export the whole note folder, not only the Markdown file.');
    labels.set(path,label);references.push({path,label});
  }
  let total=0;
  const files=meaningful.map(entry=>{
    total+=entry.blob.size;if(entry.blob.size>STORAGE_LIMITS.fileBytes||total>NOTE_IMPORT_LIMITS.extractedBytes)throw new Error('This note exceeds the supported source-storage size; nothing has been imported.');
    const original=entry.name.split('/').pop(),label=labels.get(entry.name);
    const name=attachmentName(original,label);
    const file=new File([entry.blob],name,{type:mime(original)});
    file.sourceRelativePath=entry.name;file.originalNames=[...new Set([name,original,entry.name])];return file;
  });
  const skippedAttachments=skipped.map(s=>({name:displayName(attachmentName(s.name.split('/').pop(),labels.get(s.name))),sizeBytes:s.size,reason:s.reason}));
  const title=songTitleDefault(markdown.name.split('/').pop().replace(/\.md$/i,''),originalText);
  return {title,originalText,files,skippedAttachments,summary:{fileCount:files.length,attachmentCount:files.length-1,mediaBytes:total,referencedAttachments:references.length,skippedCount:skippedAttachments.length},sourceMarkdownPath:markdown.name,excludedMetadata,issues:excludedMetadata.length?['Recognized OS metadata excluded from the offline file list (retained in your original ZIP): '+excludedMetadata.join(', ')]:[]};
}
// options.signal (AbortSignal) and options.onProgress are forwarded to readZip for cancellation and progress.
export async function readNotesBundle(blob,options={}){
  const skipped=[],ignored=[];let entries;
  try{entries=await readZip(blob,{maxFileBytes:STORAGE_LIMITS.fileBytes,maxTotalBytes:NOTE_IMPORT_LIMITS.extractedBytes,maxArchiveBytes:NOTE_IMPORT_LIMITS.zipBytes,maxEntries:2000,skipped,ignored,canIgnore:isNoteMetadataEntry,canSkip:noteAttachmentSkippable,requiredLimit:noteTextLimit,signal:options.signal,onProgress:options.onProgress});}
  catch(error){if(error?.code==='zip-limit-file'&&/\.md$/i.test(error.entryName??''))throw new Error(markdownLimitMessage(error));throw error;}
  return parseNoteEntries(entries,{skipped,ignored});
}
// Textareas normalize line endings. Preserve the original spelling when the
// displayed text has not actually been edited; changed text remains editable.
export function retainUneditedNoteText(original,displayed){
  const normalized=value=>value.replace(/\r\n?/g,'\n');
  return normalized(original)===normalized(displayed)?original:displayed;
}
// Attachments that can carry printed or photographed notation. Audio and video are not read as notation, so they never make a song unread.
const NOTATION_ATTACHMENT_NAME = /\.(?:pdf|png|jpe?g|webp|heic|gif|avif)$/i;
export function isNotationAttachment(name) { return NOTATION_ATTACHMENT_NAME.test(String(name ?? '')); }
// Notice shown beside the Continue control while Quick start is on and attached PDFs/images would be left unread. Empty when nothing is deferred.
export function quickStartNotationNotice(notationCount, quickStart) {
  const n = Number(notationCount) || 0;
  if (!quickStart || n === 0) return '';
  return `Quick start is on: ${n} attachment${n === 1 ? '' : 's'} (PDFs/images) will not be read. Untick Quick start to read ${n === 1 ? 'it' : 'them'}.`;
}

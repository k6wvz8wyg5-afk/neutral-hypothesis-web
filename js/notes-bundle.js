import {readZip,MAX_ARCHIVE_BYTES,MAX_EXTRACTED_BYTES,formatBytes} from './zip.js';
import {STORAGE_LIMITS} from './storage.js';
import {decodeSourceText} from './import.js';
// Note-import budget, separate from the offline-library quota (STORAGE_LIMITS.batchBytes, 256 MiB, which limits the originals kept offline).
// zipBytes: largest picked ZIP file. extractedBytes: largest total of its entries. Both 512 MiB (536,870,912 bytes).
// Per-file limit (STORAGE_LIMITS.fileBytes, 96 MiB) is unchanged.
export const NOTE_IMPORT_LIMITS=Object.freeze({zipBytes:MAX_ARCHIVE_BYTES,extractedBytes:MAX_EXTRACTED_BYTES});
// Display strings are generated from the same constants that the parser enforces.
export const NOTE_LIMIT_TEXT=Object.freeze({zipCeiling:formatBytes(NOTE_IMPORT_LIMITS.zipBytes),extractedTotal:formatBytes(NOTE_IMPORT_LIMITS.extractedBytes),perFile:formatBytes(STORAGE_LIMITS.fileBytes),libraryQuota:formatBytes(STORAGE_LIMITS.batchBytes)});
export const NOTE_LIMIT_NOTICE=` The source ZIP limits are ${NOTE_LIMIT_TEXT.zipCeiling} for the ZIP file and ${NOTE_LIMIT_TEXT.extractedTotal} of extracted entries in total, with ${NOTE_LIMIT_TEXT.perFile} per file. They are separate from the ${NOTE_LIMIT_TEXT.libraryQuota} offline-library quota, and choosing fewer offline copies cannot bypass them. Nothing was imported.`;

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
export async function parseNoteEntries(entries){
  if(!Array.isArray(entries)||entries.some(e=>typeof e?.name!=='string'||!(e.blob instanceof Blob))||new Set(entries.map(e=>e.name)).size!==entries.length)throw new Error('The note package has invalid or duplicate files.');
  const meaningful=[],excludedMetadata=[],paths=new Set(entries.map(e=>e.name));
  for(const entry of entries){
    const segments=entry.name.split('/'),name=segments.at(-1),header=new Uint8Array(await entry.blob.slice(0,4).arrayBuffer());
    // Archive Utility's __MACOSX/ folder holds only resource-fork sidecars (ditto --sequesterRsrc); the whole folder is ignored.
    const macosx=segments[0]==='__MACOSX';
    // Finder folder-view file, ignored by name.
    const dsStore=name==='.DS_Store';
    // AppleDouble sidecar (._name): ignored when it has the AppleDouble magic 0x00051607 or sits beside a same-named entry.
    const magic=header.length===4&&header[0]===0&&header[1]===5&&header[2]===22&&header[3]===7;
    const sibling=[...segments.slice(0,-1),name.slice(2)].join('/');
    const appleDouble=name.startsWith('._')&&(magic||paths.has(sibling));
    if(macosx||dsStore||appleDouble)excludedMetadata.push(entry.name);else meaningful.push(entry);
  }
  const notes=meaningful.filter(e=>/\.md$/i.test(e.name));
  if(notes.length!==1)throw new Error('Choose a ZIP containing one exported Apple Note (.md) and its Attachments folder.');
  if(meaningful.length>STORAGE_LIMITS.filesPerBatch)throw new Error(`This note exceeds the ${STORAGE_LIMITS.filesPerBatch}-source-file count supported in one import. Split it into separate exported notes; nothing has been imported.`);
  const markdown=notes[0];if(markdown.blob.size>2_000_000)throw new Error('The note text exceeds the supported 2 MB reading size.');
  const originalText=decodeSourceText(await markdown.blob.arrayBuffer()),byPath=new Map(meaningful.map(e=>[e.name,e]));
  const labels=new Map(),references=[];
  for(const {label,target} of attachmentLinks(originalText)){
    const path=linkedPath(markdown.name,target);if(path===null)continue;
    if(!byPath.has(path))throw new Error('The exported note is missing an attachment: '+path+'. Export the whole note folder, not only the Markdown file.');
    labels.set(path,label);references.push({path,label});
  }
  let total=0;
  const files=meaningful.map(entry=>{
    total+=entry.blob.size;if(entry.blob.size>STORAGE_LIMITS.fileBytes||total>NOTE_IMPORT_LIMITS.extractedBytes)throw new Error('This note exceeds the supported source-storage size; nothing has been imported.');
    const original=entry.name.split('/').pop(),label=labels.get(entry.name),extension=original.includes('.')?'.'+original.split('.').pop():'';
    let name=label?label.replace(/[\/\\\u0000-\u001f]/g,'_'):original;
    if(label&&extension&&!name.toLowerCase().endsWith(extension.toLowerCase()))name+=extension;
    name=name.slice(0,500);
    const file=new File([entry.blob],name,{type:mime(original)});
    file.sourceRelativePath=entry.name;file.originalNames=[...new Set([name,original,entry.name])];return file;
  });
  const title=markdown.name.split('/').pop().replace(/\.md$/i,'');
  return {title,originalText,files,summary:{fileCount:files.length,attachmentCount:files.length-1,mediaBytes:total,referencedAttachments:references.length},sourceMarkdownPath:markdown.name,excludedMetadata,issues:excludedMetadata.length?['Recognized OS metadata excluded from the offline file list (retained in your original ZIP): '+excludedMetadata.join(', ')]:[]};
}
// options.signal (AbortSignal) and options.onProgress are forwarded to readZip for cancellation and progress.
export async function readNotesBundle(blob,options={}){
  const entries=await readZip(blob,{maxFileBytes:STORAGE_LIMITS.fileBytes,maxTotalBytes:NOTE_IMPORT_LIMITS.extractedBytes,maxArchiveBytes:NOTE_IMPORT_LIMITS.zipBytes,maxEntries:2000,signal:options.signal,onProgress:options.onProgress});
  return parseNoteEntries(entries);
}
// Textareas normalize line endings. Preserve the original spelling when the
// displayed text has not actually been edited; changed text remains editable.
export function retainUneditedNoteText(original,displayed){
  const normalized=value=>value.replace(/\r\n?/g,'\n');
  return normalized(original)===normalized(displayed)?original:displayed;
}

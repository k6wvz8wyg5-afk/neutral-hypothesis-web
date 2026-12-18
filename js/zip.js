/* Bounded ZIP32 I/O for local note bundles and binary backups. No network access. */
// maxTotalBytes default stays at the legacy 256 MiB: with no explicit maxArchiveBytes the derived gate (maxTotalBytes + directory allowance) must stay within MAX_ARCHIVE_BYTES. Every app caller passes an explicit maxTotalBytes (notes-bundle.js, storage.js).
// maxFileBytes = 96 MiB: the per-file offline limit (storage.js fileBytes). Entries above it are not returned as files.
const DEFAULTS = Object.freeze({maxFileBytes:96*1024*1024,maxTotalBytes:256*1024*1024,maxEntries:2000});
const CENTRAL_LIMIT=4*1024*1024, CHUNK=1024*1024, INFLATE_YIELD_BYTES=1024*1024;
// Largest picked ZIP file accepted (note imports). The stored-library quota (storage.js batchBytes, 256 MiB) is separate: the user chooses which originals stay offline.
export const MAX_ARCHIVE_BYTES=512*1024*1024;
// Largest total uncompressed size of entries in one ZIP (bounds readZip's maxTotalBytes option).
export const MAX_EXTRACTED_BYTES=512*1024*1024;
// Finder and Archive Utility metadata that a note import ignores, matching the earlier parseNoteEntries rule: any entry whose first
// path segment is __MACOSX (the folder's entries and a top-level entry named exactly __MACOSX, which the original parser also excluded; nested __MACOSX is kept), .DS_Store (exact basename at any depth), and
// AppleDouble ._name files that have a same-named sibling in the same archive (names is a Set of every entry name). readZip admission (canIgnore) uses this predicate; ignored entries are not budgeted.
// parseNoteEntries also excludes an orphan ._name file (no sibling) that has the AppleDouble magic. readZip cannot test that before budgeting, so such a file is counted against the total only if it fits the budget left after the ordinary attachments.
export function isNoteMetadataEntry(name,names){
 const segments=String(name).split('/'),base=segments.at(-1);
 if(segments[0]==='__MACOSX')return true;
 if(base==='.DS_Store')return true;
 if(base.startsWith('._'))return names.has([...segments.slice(0,-1),base.slice(2)].join('/'));
 return false;
}
// Orphan AppleDouble candidate: a ._name entry with no same-named sibling (the complement of the sibling case of isNoteMetadataEntry). Admission ranks these last among skippable entries; parseNoteEntries still excludes one whose content has the AppleDouble magic.
export function isOrphanAppleDouble(name,names){return String(name).split('/').at(-1).startsWith('._')&&!isNoteMetadataEntry(name,names);}
// Largest compressed size accepted for a DEFLATE entry with this declared unpacked size. Fixed-Huffman blocks cost at most 9 bits per output byte and stored blocks add 5 bytes per 65535 bytes; zlib-style encoders keep the smallest block type, so their output stays under this bound. Dynamic-Huffman streams can be formally larger, so the bound is a policy that reports bloated data as damaged, not a format guarantee. It is computed from the declared size, so a small declared entry cannot make the reader buffer a large compressed payload.
export const deflateCompressedBound=size=>size+Math.ceil(size/8)+65536;
export const EMPTY_ZIP_MESSAGE='This file appears empty or has not finished downloading from iCloud. Download it in the Files app first, then choose it again.';
export const INVALID_ZIP_MESSAGE='This file is not a valid ZIP archive: its internal structure is damaged or not in ZIP format. Export the note again as a ZIP, then choose the new file.';
// Must equal the joined TEXT.invalid entry below (checked in zip-limits.test.mjs).
// Errors carry a stable code, a cause (problem), a next action, the internal reason for diagnosis, and a short technical detail (code and reason only).
export class ZipError extends Error{
 constructor(code,problem,action='',reason=problem,entryName){
  super(action?`${problem} ${action}`:problem);this.name='ZipError';this.code=code;this.problem=problem;this.action=action;this.reason=reason;
  if(entryName!==undefined)this.entryName=entryName;
  this.technical=(code+': '+String(reason??'')).slice(0,200);
 }
}
// Thrown by require() for a structural defect in the archive bytes. Only these map to zip-invalid. Exceptions from reading one entry's data are reported by entryFailure as zip-damaged-entry, except the pass-through classes listed there.
class StructureError extends Error{}
// One decimal MiB (whole numbers without ".0"); KiB below 1 MiB.
export function formatBytes(bytes){const mib=bytes/1048576;return mib<1?(bytes/1024).toFixed(1).replace(/\.0$/,'')+' KiB':mib.toFixed(1).replace(/\.0$/,'')+' MiB';}
// Exact bytes below 1 KiB, where formatBytes would show "0 KiB".
const sizeText=bytes=>bytes<1024?bytes+' bytes':formatBytes(bytes);
// User-facing text for each failure: [cause, next action]. The action is empty for cancellation.
const TEXT=Object.freeze({
 empty:['This file appears empty or has not finished downloading from iCloud.','Download it in the Files app first, then choose it again.'],
 truncated:['This file is not a complete ZIP archive: its end record is missing, so it may be cut short, still downloading from iCloud, or not a ZIP at all.','In the Files app, wait for the full download to finish or export the note again, then choose the ZIP again.'],
 invalid:['This file is not a valid ZIP archive: its internal structure is damaged or not in ZIP format.','Export the note again as a ZIP, then choose the new file.'],
 split:['This ZIP is split across several files, which this app cannot read.','Export the note again as one single ZIP file, then choose it.'],
 zip64:['This ZIP uses the ZIP64 format, which this app cannot read.','Compress the note folder again in Files with fewer or smaller attachments, then choose the new ZIP.'],
 encrypted:['This ZIP is password-protected or encrypted, which this app cannot open.','Export the note again without a password, or compress the folder again in Files, then choose the new ZIP.'],
 method:n=>[`This ZIP stores a file with compression method ${n}, which this app cannot read.`,'Compress the note folder again in Files so that it uses Deflate or Store, then choose the new ZIP.'],
 symlink:n=>[`The ZIP contains a symbolic link (alias) "${n}", which this app cannot read.`,'Remove aliases and links from the note folder, compress the folder again, then choose the new ZIP.'],
 unsafe:n=>[`The ZIP contains an unsafe file name: "${n}". Names cannot start with "/", contain ".." or contain control or text-direction characters.`,'Rename that file in the note folder, compress the folder again, then choose the new ZIP.'],
 folded:(a,b)=>[`The ZIP contains two names that differ only by letter case or Unicode form: "${a}" and "${b}".`,'Rename one of them in the note folder, compress the folder again, then choose the new ZIP.'],
 count:(found,max)=>[`This ZIP lists ${found} entries, but this app reads at most ${max}.`,'Export fewer attachments or split the note, then choose the ZIP again.'],
 directory:['The file index of this ZIP is inconsistent: the archive may have been cut short or damaged.','Export the note again, then choose the new ZIP.'],
 trailing:['This file has extra data after the end of the ZIP archive.','Export the note again, or compress the folder again in Files, then choose the new ZIP.'],
 unreadable:['This file could not be read: it may have been moved, or iCloud removed its local copy.','Download it in Files and choose it again.'],
 unexpected:['An unexpected problem occurred while reading the ZIP.','Choose the ZIP again. If it keeps happening, export the note again.'],
 duplicate:n=>[`Two files in the ZIP have the same name: "${n}".`,'Rename one of them in the note folder, compress the folder again, then choose the new ZIP.'],
 damaged:n=>[`The file "${n}" inside this ZIP is damaged: its checksum or size does not match.`,'Export the note again, compress the folder again, then choose the new ZIP.'],
 bloated:n=>[`The file "${n}" inside this ZIP looks damaged: its stored size is much larger than expected for its declared size.`,'Export the note again, compress the folder again, then choose the new ZIP.'],
 memory:['There is not enough memory on this device to read this note.','Close other tabs and apps and try again; or tick Quick start from note text and import a smaller note; or export the note without its large attachments.'],
 storage:['Device storage is full, so this note could not be read.','Free space on this device, or open Your songs and tap Delete on a song you no longer need, then choose the ZIP again.'],
 cancelled:['Cancelled.',''],
 interrupted:['Reading this file was interrupted by the browser or the device.','Choose the ZIP again. If it keeps happening, close other tabs and apps first.'],
 limitFile:(bytes,n)=>[`One file in this ZIP is larger than ${sizeText(bytes)}: "${n}".`,'Remove or shrink that attachment in the note folder, compress the folder again, then choose the new ZIP.'],
 limitTotal:(bytes,ignoring)=>[`The files in this ZIP${ignoring?' (not counting .DS_Store, __MACOSX/ and ._ files that have a matching file)':''} add up to more than ${sizeText(bytes)} when unpacked.`,'Remove some attachments from the note folder, compress the folder again, then choose the new ZIP.'],
});
function fail(code,[problem,action=''],reason,entryName){return new ZipError(code,problem,action,reason,entryName);}
// Note-import skipping: when options.skipped (an array) is given, a skippable entry over the per-file limit or over the remaining total budget
// is recorded there as {name,size,reason:'file'|'total'|'damaged'}. Skipped entries are never decompressed or checksummed for import. A skippable DEFLATE (method 8) entry whose compressed size exceeds deflateCompressedBound(declared size) is recorded as 'damaged' for the same reason. A stored (method 0) entry whose compressed size differs from its declared size is not skipped for that reason; it fails when read (zip-damaged-entry). canSkip(name, names) can refuse (the entry then fails the read).
function skipOrFail(ctx,name,names,reason,error){
 if(ctx.skipped&&ctx.canSkip(name,names)){ctx.skipped.push({name,size:reason.size,reason:reason.kind});return true;}
 throw error;
}
// Declared-size admission for one entry: returns null when its declared unpacked size fits the per-file limit, else 'file'.
// Admission reads the declared unpacked size. The compressed size is used only by the bloated check (a DEFLATE entry above deflateCompressedBound of its declared size, see readZipEntries). The reader bounds the output at the declared unpacked size (inflate stops and fails past it; a stored entry needs compressed === size).
const fileLimitFailure=(cap,entry)=>entry.size<=cap.maxFileBytes?null:'file';
function limitError(cap,entry){const e=fail('zip-limit-file',TEXT.limitFile(cap.maxFileBytes,shortName(entry.name)),'ZIP source exceeds file limit',entry.name);e.entrySize=entry.size;return e;}
function totalError(cap,ignoring=false){return fail('zip-limit-total',TEXT.limitTotal(cap.maxTotalBytes,ignoring),'ZIP contents exceed total limit');}
// Names shown in messages: control characters replaced, long names shortened to about 60 characters.
// Also hides C1 controls and bidi override/isolate marks, which would otherwise change how the name is displayed.
const UNSAFE_CHARS=/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
function shortName(name){const clean=String(name).replace(new RegExp(UNSAFE_CHARS.source,'g'),'?');return clean.length>60?clean.slice(0,59)+'…':clean;}
function report(ctx,step,index=0,count=0){ctx?.onProgress?.({step,index,count});}
function abortError(){return new DOMException('Cancelled.','AbortError');}
// Yields to the event loop so the page can repaint and handle input between entries.
export function yieldToEventLoop(){return new Promise(resolve=>{if(typeof MessageChannel!=='function'){setTimeout(resolve,0);return;}const channel=new MessageChannel();channel.port1.onmessage=()=>{channel.port1.close();resolve();};channel.port2.postMessage(0);});}
async function checkpoint(ctx){if(ctx?.signal?.aborted)throw abortError();await yieldToEventLoop();if(ctx?.signal?.aborted)throw abortError();}
const require=(ok,message)=>{if(!ok)throw new StructureError(message);};
const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function updateCRC(crc,bytes){for(const byte of bytes)crc=crcTable[(crc^byte)&255]^(crc>>>8);return crc>>>0;}
async function blobCRC(blob,ctx){let crc=0xffffffff;for(let offset=0;offset<blob.size;offset+=CHUNK){await checkpoint(ctx);crc=updateCRC(crc,new Uint8Array(await blob.slice(offset,offset+CHUNK).arrayBuffer()));}return (crc^0xffffffff)>>>0;}
async function bytesCRC(bytes,ctx){let crc=0xffffffff;for(let offset=0;offset<bytes.length;offset+=CHUNK){await checkpoint(ctx);crc=updateCRC(crc,bytes.subarray(offset,offset+CHUNK));}return (crc^0xffffffff)>>>0;}
const limitRequire=(ok,message)=>{if(!ok)throw new ZipError('zip-limit-option',message,'',message);};
function limits(options){const result={...DEFAULTS,...options};for(const name of Object.keys(DEFAULTS))limitRequire(Number.isSafeInteger(result[name])&&result[name]>0&&result[name]<=0xfffffffe,'Invalid ZIP limit: '+name);limitRequire(result.maxFileBytes<=DEFAULTS.maxFileBytes&&result.maxTotalBytes<=MAX_EXTRACTED_BYTES&&result.maxEntries<=2001,'ZIP limits exceed supported bounds');
 // Without an explicit maxArchiveBytes, keep the historical gate (maxTotalBytes + directory allowance) so existing callers are unchanged.
 if(result.maxArchiveBytes===undefined)result.maxArchiveBytes=result.maxTotalBytes+CENTRAL_LIMIT+result.maxEntries*128;limitRequire(Number.isSafeInteger(result.maxArchiveBytes)&&result.maxArchiveBytes>0&&result.maxArchiveBytes<=MAX_ARCHIVE_BYTES,'ZIP limits exceed supported bounds');return result;}
function pathName(name){require(typeof name==='string'&&name.length>0&&name.length<=4096&&!/[\\\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(name)&&!name.startsWith('/')&&!/^[A-Za-z]:/.test(name),'Unsafe ZIP path');const parts=name.replace(/\/$/,'').split('/');require(parts.every(part=>part!==''&&part!=='.'&&part!=='..'),'Unsafe ZIP path');return name;}
// Path checks for names read from an archive. The same checks as pathName, with a classified failure.
function checkedName(text){try{return pathName(text);}catch{throw fail('zip-unsafe-name',TEXT.unsafe(shortName(text)),'Unsafe ZIP path',shortName(text));}}
function extraSafe(bytes){const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let offset=0;while(offset<bytes.length){require(offset+4<=bytes.length,'Malformed ZIP extra field');const id=view.getUint16(offset,true),length=view.getUint16(offset+2,true);require(offset+4+length<=bytes.length,'Malformed ZIP extra field');if(id===1)throw fail('zip-zip64',TEXT.zip64,'ZIP64 extra field is not supported');offset+=4+length;}}
// Code page 437 (the ZIP specification's encoding for names without flag 0x800), high half 0x80-0xFF.
const CP437_HIGH="\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00a2\u00a3\u00a5\u20a7\u0192\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u2310\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255d\u255c\u255b\u2510\u2514\u2534\u252c\u251c\u2500\u253c\u255e\u255f\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u2567\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256b\u256a\u2518\u250c\u2588\u2584\u258c\u2590\u2580\u03b1\u00df\u0393\u03c0\u03a3\u03c3\u00b5\u03c4\u03a6\u0398\u03a9\u03b4\u221e\u03c6\u03b5\u2229\u2261\u00b1\u2265\u2264\u2320\u2321\u00f7\u2248\u00b0\u2219\u00b7\u221a\u207f\u00b2\u25a0\u00a0";
function cp437(bytes){let text='';for(const byte of bytes)text+=byte<128?String.fromCharCode(byte):CP437_HIGH[byte-128];return text;}
// Flag 0x800 set: strict UTF-8 as before. Flag clear: valid UTF-8 is accepted; other bytes decode as CP437.
function decodeName(bytes,flags){
 let text;
 const strict=()=>{try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new StructureError('Invalid UTF-8 ZIP name');}};
 if(flags&0x800)text=strict();
 else{try{text=strict();}catch{text=cp437(bytes);}}
 return checkedName(text);
}
function bytesEqual(a,b){return a.length===b.length&&a.every((v,i)=>v===b[i]);}
function huffman(lengths){
 const counts=new Uint16Array(16);let max=0;for(const length of lengths){require(Number.isInteger(length)&&length>=0&&length<=15,'Invalid DEFLATE code length');if(length){counts[length]++;max=Math.max(max,length);}}
 if(!max)return null;
 let left=1;for(let length=1;length<=15;length++){left=left*2-counts[length];require(left>=0,'Oversubscribed DEFLATE tree');}
 const next=new Uint16Array(16);let code=0;for(let length=1;length<=15;length++){code=(code+counts[length-1])*2;next[length]=code;}
 const maps=Array.from({length:max+1},()=>new Map());for(let symbol=0;symbol<lengths.length;symbol++){const length=lengths[symbol];if(!length)continue;let value=next[length]++,reverse=0;for(let i=0;i<length;i++){reverse=reverse*2+(value&1);value>>>=1;}maps[length].set(reverse,symbol);}
 return {maps,max};
}
const LENGTH_BASE=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LENGTH_EXTRA=[0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DIST_BASE=[1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DIST_EXTRA=[0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
/* Fallback decoder as a generator: it pauses after about every 1 MiB of output so the async caller can yield. Output is identical to the synchronous wrapper. */
function* inflateSteps(input,expectedSize){
 require(input instanceof Uint8Array&&Number.isSafeInteger(expectedSize)&&expectedSize>=0&&expectedSize<=DEFAULTS.maxFileBytes,'Invalid bounded DEFLATE input');
 const output=new Uint8Array(expectedSize);let bit=0,position=0,nextYield=INFLATE_YIELD_BYTES;
 const read=count=>{require(bit+count<=input.length*8,'Truncated DEFLATE data');let value=0;for(let i=0;i<count;i++,bit++)value|=((input[bit>>>3]>>>(bit&7))&1)<<i;return value;};
 const decode=tree=>{require(tree!==null,'Missing DEFLATE tree');let code=0;for(let length=1;length<=tree.max;length++){code|=read(1)<<(length-1);const symbol=tree.maps[length].get(code);if(symbol!==undefined)return symbol;}throw new StructureError('Invalid DEFLATE symbol');};
 let final=false;
 while(!final){final=!!read(1);const type=read(2);require(type!==3,'Invalid DEFLATE block');
  if(type===0){bit=(bit+7)&~7;const size=read(16),complement=read(16);require((size^complement)===65535,'Invalid DEFLATE stored block');require(position+size<=expectedSize,'DEFLATE output exceeds declared size');for(let i=0;i<size;i++){if(position>=nextYield){nextYield+=INFLATE_YIELD_BYTES;yield;}output[position++]=read(8);}continue;}
  let literal,distance;
  if(type===1){literal=huffman(Array.from({length:288},(_,n)=>n<=143?8:n<=255?9:n<=279?7:8));distance=huffman(Array(32).fill(5));}
  else{
   const literalCount=read(5)+257,distanceCount=read(5)+1,codeCount=read(4)+4;require(literalCount<=286&&distanceCount<=32,'Invalid DEFLATE tree count');
   const sequence=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15],codeLengths=Array(19).fill(0);for(let i=0;i<codeCount;i++)codeLengths[sequence[i]]=read(3);
   const codeTree=huffman(codeLengths),lengths=[];while(lengths.length<literalCount+distanceCount){const symbol=decode(codeTree);if(symbol<=15)lengths.push(symbol);else{require(symbol<=18,'Invalid DEFLATE repeat');let count,value;if(symbol===16){require(lengths.length>0,'DEFLATE repeat lacks previous length');count=read(2)+3;value=lengths[lengths.length-1];}else{count=read(symbol===17?3:7)+(symbol===17?3:11);value=0;}require(lengths.length+count<=literalCount+distanceCount,'DEFLATE repeat exceeds tree');for(let i=0;i<count;i++)lengths.push(value);}}
   require(lengths[256]>0,'DEFLATE tree lacks end-of-block');literal=huffman(lengths.slice(0,literalCount));distance=huffman(lengths.slice(literalCount));
  }
  for(;;){
   if(position>=nextYield){nextYield+=INFLATE_YIELD_BYTES;yield;}
   const symbol=decode(literal);if(symbol<256){require(position<expectedSize,'DEFLATE output exceeds declared size');output[position++]=symbol;}else if(symbol===256)break;else{require(symbol>=257&&symbol<=285,'Invalid DEFLATE length');const index=symbol-257,length=LENGTH_BASE[index]+read(LENGTH_EXTRA[index]),distSymbol=decode(distance);require(distSymbol<30,'Invalid DEFLATE distance');const dist=DIST_BASE[distSymbol]+read(DIST_EXTRA[distSymbol]);require(dist<=position&&position+length<=expectedSize,'Invalid DEFLATE copy bounds');for(let i=0;i<length;i++){output[position]=output[position-dist];position++;}}
  }
 }
 require(position===expectedSize,'DEFLATE size differs from declared size');require(Math.ceil(bit/8)===input.length,'Trailing DEFLATE bytes');return output;
}
/* Fallback never allocates more output than the directory's already bounded size. */
export function inflateRawBounded(input,expectedSize){const steps=inflateSteps(input,expectedSize);for(;;){const step=steps.next();if(step.done)return step.value;}}
// Same output as inflateRawBounded; yields to the event loop about every 1 MiB of output.
export async function inflateRawAsync(input,expectedSize,ctx){const steps=inflateSteps(input,expectedSize);for(;;){const step=steps.next();if(step.done)return step.value;await checkpoint(ctx);}}
async function inflateBlob(blob,size,expectedCRC,ctx){
 // Backstop only: admission already rejects bloated entries from their directory sizes. This check runs before either the stream or the fallback arrayBuffer read.
 require(blob.size<=deflateCompressedBound(size),'ZIP source compressed size exceeds its bound');
 let stream;
 try{stream=new DecompressionStream('deflate-raw');}catch{
  // Fallback memory bound (accepted difference from a stream-only read): the whole compressed entry is held here, plus the output. The input is at most deflateCompressedBound(size) = size+ceil(size/8)+65536 bytes (checked above), and the output is at most size bytes (inflateSteps allocates it once). At the 96 MiB per-file limit that is at most 108 MiB+64 KiB of input and 96 MiB of output; the input exceeds a size-only read by at most ceil(size/8)+65536. This bounds this path only; it is not a peak-memory guarantee for the browser.
  const bytes=await inflateRawAsync(new Uint8Array(await blob.arrayBuffer()),size,ctx);require(((await bytesCRC(bytes,ctx))===expectedCRC),'ZIP source CRC failed');return new Blob([bytes]);
 }
 const reader=blob.stream().pipeThrough(stream).getReader(),parts=[];let length=0,crc=0xffffffff;
 try{for(;;){if(ctx?.signal?.aborted)throw abortError();const {done,value}=await reader.read();if(done)break;require(value instanceof Uint8Array,'Invalid decompression chunk');length+=value.length;require(length<=size,'ZIP source exceeds declared size');crc=updateCRC(crc,value);parts.push(value);}}catch(error){await reader.cancel(error).catch(()=>{});throw error;}
 require(length===size,'ZIP source size differs');require(((crc^0xffffffff)>>>0)===expectedCRC,'ZIP source CRC failed');return new Blob(parts);
}
// Failures while reading one entry's data are reported as a damaged entry with its name. Read, cancel and memory failures keep their own class.
const PASS_THROUGH=['NotReadableError','NotFoundError','AbortError','QuotaExceededError','RangeError'];
function entryFailure(error,name){
 if(error instanceof ZipError||error instanceof RangeError||PASS_THROUGH.includes(error?.name))return error;
 const label=shortName(name);return fail('zip-damaged-entry',TEXT.damaged(label),`${label}: ${error?.message??error}`,label);
}
// ctx (optional): {signal, onProgress}. Reads yield to the event loop between entries and stop when signal aborts.
export async function readZip(blob,options={}){
 const cap=limits(options),ctx={signal:options.signal,onProgress:options.onProgress,firstReadDone:false};
 limitRequire(options.skipped===undefined||Array.isArray(options.skipped),'Invalid ZIP limit: skipped');
 limitRequire(options.ignored===undefined||Array.isArray(options.ignored),'Invalid ZIP limit: ignored');
 ctx.skipped=options.skipped;ctx.canSkip=typeof options.canSkip==='function'?options.canSkip:()=>true;
 // canIgnore(name,names) marks an entry as ignored metadata: it is neither budgeted nor listed as skipped, and its name is pushed to options.ignored.
 ctx.ignored=options.ignored;ctx.ignoring=typeof options.canIgnore==='function';ctx.canIgnore=ctx.ignoring?options.canIgnore:()=>false;
 ctx.requiredLimit=typeof options.requiredLimit==='function'?options.requiredLimit:null;
 try{
  if(!(blob instanceof Blob))throw fail('zip-invalid',TEXT.invalid,'input is not a Blob');
  if(blob.size<22)throw fail('zip-empty',TEXT.empty,'size '+blob.size+' bytes is below the 22-byte minimum');
  if(blob.size>cap.maxArchiveBytes){const exact=n=>n.toString().replace(/\B(?=(\d{3})+(?!\d))/g,',')+' bytes',same=formatBytes(blob.size)===formatBytes(cap.maxArchiveBytes);const actualText=same?exact(blob.size):formatBytes(blob.size),limitText=same?exact(cap.maxArchiveBytes):formatBytes(cap.maxArchiveBytes);throw fail('zip-too-large',[`This ZIP is ${actualText}, but the largest supported ZIP is ${limitText}.`,'Export the note again with fewer or smaller attachments.'],'size '+blob.size+' bytes exceeds the '+cap.maxArchiveBytes+'-byte ceiling')}
  await checkpoint(ctx);
  return await readZipEntries(blob,cap,ctx);
 }catch(error){
  if(error instanceof ZipError)throw error;
  const name=error?.name;
  // A not-downloaded iCloud file fails its first read (or the file is shorter than an end record): the download message. A later read failure means the file changed or was removed while reading.
  if(name==='NotReadableError'||name==='NotFoundError'){
   if(blob.size<22||!ctx.firstReadDone)throw fail('zip-empty',TEXT.empty,'file not readable (iCloud placeholder not downloaded or removed): '+name);
   throw fail('zip-unreadable',TEXT.unreadable,'file not readable after reading started: '+name);
  }
  if(name==='AbortError'){if(ctx.signal?.aborted)throw fail('zip-cancelled',TEXT.cancelled,'read cancelled');throw fail('zip-interrupted',TEXT.interrupted,'AbortError without a cancel request');}
  if(name==='RangeError'||error instanceof RangeError)throw fail('zip-memory',TEXT.memory,'RangeError: '+error.message);
  if(name==='QuotaExceededError')throw fail('zip-storage-full',TEXT.storage,'QuotaExceededError: '+error.message);
  // Only structural defects are an invalid archive. Faults not classified above are unexpected and keep their technical detail.
  if(error instanceof StructureError)throw fail('zip-invalid',TEXT.invalid,String(error.message));
  throw fail('zip-unexpected',TEXT.unexpected,(name??'Error')+': '+String(error?.message??error));
 }
}
async function readZipEntries(blob,cap,ctx){
 report(ctx,'index');
 // Reads up to the last 65,557 bytes to find the central directory.
 const tailOffset=Math.max(0,blob.size-65557);
 const tail=new Uint8Array(await blob.slice(tailOffset).arrayBuffer()),tailView=new DataView(tail.buffer);let end=-1;
 ctx.firstReadDone=true;
 for(let i=tail.length-22;i>=0;i--)if(tailView.getUint32(i,true)===0x06054b50&&i+22+tailView.getUint16(i+20,true)===tail.length){end=i;break;}
 if(end<0){
  // A complete end record with a consistent directory, followed by extra bytes, is reported separately from a cut-off archive.
  for(let i=tail.length-22;i>=0;i--)if(tailView.getUint32(i,true)===0x06054b50&&i+22+tailView.getUint16(i+20,true)<tail.length&&tailView.getUint32(i+16,true)+tailView.getUint32(i+12,true)===tailOffset+i)throw fail('zip-trailing',TEXT.trailing,'extra bytes after the ZIP end record');
  throw fail('zip-truncated',TEXT.truncated,'ZIP end directory not found');
 }
 const eocd=tailOffset+end,disk=tailView.getUint16(end+4,true),centralDisk=tailView.getUint16(end+6,true),diskCount=tailView.getUint16(end+8,true),count=tailView.getUint16(end+10,true),centralSize=tailView.getUint32(end+12,true),centralOffset=tailView.getUint32(end+16,true);
 if(!(disk===0&&centralDisk===0&&diskCount===count))throw fail('zip-split',TEXT.split,'Split ZIP archives are unsupported');
 if(count===65535||centralSize===0xffffffff||centralOffset===0xffffffff)throw fail('zip-zip64',TEXT.zip64,'ZIP64 archives are unsupported');
 if(count>cap.maxEntries)throw fail('zip-limit-count',TEXT.count(count,cap.maxEntries),'entry count '+count+' exceeds the limit '+cap.maxEntries);
 if(!(centralSize<=CENTRAL_LIMIT&&centralOffset+centralSize===eocd))throw fail('zip-directory-bounds',TEXT.directory,'central directory size '+centralSize+' at offset '+centralOffset+' does not end at the end record ('+eocd+')');
 const bytes=new Uint8Array(await blob.slice(centralOffset,eocd).arrayBuffer()),view=new DataView(bytes.buffer),entries=[],seen=new Set(),foldedSeen=new Map();let cursor=0;
 for(let i=0;i<count;i++){
  report(ctx,'check',i+1,count);await checkpoint(ctx);
  require(cursor+46<=bytes.length&&view.getUint32(cursor,true)===0x02014b50,'Malformed ZIP directory record');const flags=view.getUint16(cursor+8,true),method=view.getUint16(cursor+10,true),crc=view.getUint32(cursor+16,true),compressed=view.getUint32(cursor+20,true),size=view.getUint32(cursor+24,true),nameLength=view.getUint16(cursor+28,true),extraLength=view.getUint16(cursor+30,true),commentLength=view.getUint16(cursor+32,true),startDisk=view.getUint16(cursor+34,true),attrs=view.getUint32(cursor+38,true),offset=view.getUint32(cursor+42,true),endRecord=cursor+46+nameLength+extraLength+commentLength;
  if(compressed===0xffffffff||size===0xffffffff||offset===0xffffffff)throw fail('zip-zip64',TEXT.zip64,'ZIP64 directory record');
  require(endRecord<=bytes.length&&startDisk===0,'Invalid ZIP directory record');
  if(flags&0x41)throw fail('zip-encrypted',TEXT.encrypted,'Encrypted ZIP entry flags 0x'+flags.toString(16));
  require((flags&~0x80e)===0,'Unsupported ZIP flags 0x'+flags.toString(16));
  if(method!==0&&method!==8)throw fail('zip-method',TEXT.method(method),'Unsupported ZIP compression method '+method);
  const nameBytes=bytes.slice(cursor+46,cursor+46+nameLength),name=decodeName(nameBytes,flags);
  if((attrs>>>16&0xf000)===0xa000)throw fail('zip-symlink',TEXT.symlink(shortName(name)),'ZIP symlinks are unsupported',shortName(name));
  const key=name.replace(/\/$/,'');if(seen.has(key))throw fail('zip-duplicate-name',TEXT.duplicate(shortName(key)),'Duplicate ZIP path',shortName(key));
  // Names that differ only by case or Unicode form would collide on case-insensitive or NFC-normalising file systems.
  const folded=key.normalize('NFC').toLowerCase();if(foldedSeen.has(folded)){const other=foldedSeen.get(folded);throw fail('zip-unsafe-name',TEXT.folded(shortName(other),shortName(key)),'Case or Unicode-form collision: '+shortName(other)+' and '+shortName(key),shortName(key));}
  foldedSeen.set(folded,key);seen.add(key);
  extraSafe(bytes.subarray(cursor+46+nameLength,cursor+46+nameLength+extraLength));
  // Admission (skip or fail) is decided after the whole directory is read; see below. A skipped entry keeps its local-header checks. Skipped entries are never decompressed or checksummed for import.
  require(offset+30+nameLength+compressed<=centralOffset,'ZIP local entry exceeds data region');if(name.endsWith('/'))require(size===0,'ZIP directory contains data');
  entries.push({name,nameBytes,flags,method,crc,compressed,size,offset,skipped:false});cursor=endRecord;
 }
 require(cursor===bytes.length,'Unexpected ZIP directory bytes');
 // Which skippable entries are kept or skipped depends on the whole entry set: each entry's name (through canSkip, which also receives the whole name set), its declared unpacked size, the compressed size of a DEFLATE entry (the bloated check), the Finder-metadata decision (canIgnore, which also reads the whole name set; an ignored entry uses no budget), and the other entries' names and sizes. It does not depend on ZIP entry order. Duplicate paths and names that collide after NFC
 // normalization and case folding are rejected while the directory is read, so each name is unique in the sort below and the size key is only a fallback. Entries that cannot be skipped (canSkip false, e.g. the note's Markdown text) are admitted first
 // and reserve the unpacked budget. Skippable entries are then admitted in a canonical order (NFC-normalized path, then declared size) against what remains.
 // Only the order of the returned file list follows the archive; a failing entry named in an error may depend on archive order.
 // Ignored metadata is decided from the full name set before any budgeting, so it cannot consume the unpack budget or appear in the skipped list.
 const names=new Set(entries.map(entry=>entry.name));
 for(const entry of entries){if(!entry.name.endsWith('/')&&ctx.canIgnore(entry.name,names)){entry.ignored=true;ctx.ignored?.push(entry.name);}}
 // Bloated DEFLATE data (compressed size above deflateCompressedBound of the declared size) is refused from the directory alone. A required entry fails with zip-damaged-entry; a skippable one is listed with reason 'damaged' and not budgeted.
 const bloated=entry=>entry.method===8&&entry.compressed>deflateCompressedBound(entry.size);
 const damagedError=entry=>fail('zip-damaged-entry',TEXT.bloated(shortName(entry.name)),'Compressed size '+entry.compressed+' exceeds the bound '+deflateCompressedBound(entry.size)+' for declared size '+entry.size,shortName(entry.name));
 let reserved=0;
 for(const entry of entries){
  if(entry.ignored||ctx.canSkip(entry.name,names))continue;
  if(bloated(entry))throw damagedError(entry);
  if(fileLimitFailure(cap,entry))throw limitError(cap,entry);
  if(reserved+entry.size>cap.maxTotalBytes)throw totalError(cap,ctx.ignoring);
  // Optional per-entry limit for a required entry (requiredLimit(name,names)). Decided from the directory size, before the local headers and entry data are read in the loop below.
  const requiredLimit=ctx.requiredLimit?.(entry.name,names);
  if(requiredLimit!==undefined&&entry.size>requiredLimit){const e=fail('zip-limit-file',TEXT.limitFile(requiredLimit,shortName(entry.name)),'ZIP source exceeds required-entry limit',entry.name);e.entrySize=entry.size;e.requiredLimit=requiredLimit;throw e;}
  reserved+=entry.size;
 }
 // Canonical admission order for skippable entries: ordinary attachments first (NFC path, then declared size), orphan ._ candidates last, so one can never displace an ordinary attachment.
 const orphan=entry=>isOrphanAppleDouble(entry.name,names);
 const skippable=entries.filter(entry=>!entry.ignored&&ctx.canSkip(entry.name,names)).sort((a,b)=>{const ca=orphan(a)?1:0,cb=orphan(b)?1:0;if(ca!==cb)return ca-cb;const x=a.name.normalize('NFC'),y=b.name.normalize('NFC');return x<y?-1:x>y?1:a.size-b.size;});
 for(const entry of skippable){
  const kind=bloated(entry)?'damaged':fileLimitFailure(cap,entry)?'file':reserved+entry.size>cap.maxTotalBytes?'total':null;
  if(!kind){reserved+=entry.size;continue;}
  entry.skipped=skipOrFail(ctx,entry.name,names,{size:entry.size,kind},kind==='damaged'?damagedError(entry):kind==='file'?limitError(cap,entry):totalError(cap,ctx.ignoring));
 }
 const ordered=[...entries].sort((a,b)=>a.offset-b.offset);let previousEnd=0;
 for(const entry of ordered){
  await checkpoint(ctx);
  require(entry.offset>=previousEnd,'Overlapping ZIP local entries');const raw=new Uint8Array(await blob.slice(entry.offset,entry.offset+30).arrayBuffer()),local=new DataView(raw.buffer);require(raw.length===30&&local.getUint32(0,true)===0x04034b50,'ZIP local header missing');const flags=local.getUint16(6,true),method=local.getUint16(8,true),nameLength=local.getUint16(26,true),extraLength=local.getUint16(28,true),dataOffset=entry.offset+30+nameLength+extraLength,dataEnd=dataOffset+entry.compressed;require(flags===entry.flags&&method===entry.method&&dataEnd<=centralOffset,'ZIP local header differs from directory');
  const rest=new Uint8Array(await blob.slice(entry.offset+30,dataOffset).arrayBuffer());require(bytesEqual(rest.subarray(0,nameLength),entry.nameBytes),'ZIP local name differs');extraSafe(rest.subarray(nameLength));
  if(!(flags&8))require(local.getUint32(14,true)===entry.crc&&local.getUint32(18,true)===entry.compressed&&local.getUint32(22,true)===entry.size,'ZIP local sizes/checksum differ');
  else{const rawDescriptor=new Uint8Array(await blob.slice(dataEnd,Math.min(dataEnd+16,centralOffset)).arrayBuffer()),descriptor=new DataView(rawDescriptor.buffer);const valid=skip=>rawDescriptor.length>=skip+12&&descriptor.getUint32(skip,true)===entry.crc&&descriptor.getUint32(skip+4,true)===entry.compressed&&descriptor.getUint32(skip+8,true)===entry.size;const signed=rawDescriptor.length>=4&&descriptor.getUint32(0,true)===0x08074b50&&valid(4);const skip=signed?4:0;require(signed||valid(0),'ZIP data descriptor differs');previousEnd=dataEnd+skip+12;}
  if(!(flags&8))previousEnd=dataEnd;entry.dataOffset=dataOffset;
 }
 const fileNames=new Set(entries.filter(e=>!e.name.endsWith('/')).map(e=>e.name));for(const entry of entries){let parent=entry.name.replace(/\/$/,'');while(parent.includes('/')){parent=parent.slice(0,parent.lastIndexOf('/'));require(!fileNames.has(parent),'ZIP file/directory path conflict');}}
 const result=[];let index=0;
 for(const entry of entries){
  index++;report(ctx,'read',index,entries.length);
  if(entry.skipped||entry.ignored)continue;
  await checkpoint(ctx);
  try{
   const compressed=blob.slice(entry.dataOffset,entry.dataOffset+entry.compressed);let data;
   if(entry.method===0){require(entry.compressed===entry.size,'Stored ZIP size differs');require(await blobCRC(compressed,ctx)===entry.crc,'ZIP source CRC failed');data=compressed;}
   else data=await inflateBlob(compressed,entry.size,entry.crc,ctx);
   if(!entry.name.endsWith('/'))result.push({name:entry.name,blob:data});
  }catch(error){throw entryFailure(error,entry.name);}
 }
 return result;
}
export async function writeZip(entries,options={}){
 const cap=limits(options);require(Array.isArray(entries)&&entries.length<=cap.maxEntries,'Too many ZIP entries');const encoder=new TextEncoder(),seen=new Set(),records=[];let total=0,centralSize=0;
 for(const entry of entries){const name=pathName(entry.name);require(!name.endsWith('/')&&!seen.has(name)&&entry.blob instanceof Blob,'Invalid ZIP source entry');seen.add(name);const nameBytes=encoder.encode(name),size=entry.blob.size;require(nameBytes.length<=4096&&size<=cap.maxFileBytes,'ZIP source exceeds file/name limit');total+=size;require(total<=cap.maxTotalBytes,'ZIP contents exceed total limit');centralSize+=46+nameBytes.length;require(centralSize<=CENTRAL_LIMIT,'ZIP directory exceeds metadata limit');records.push({nameBytes,size,blob:entry.blob});}
 for(const name of seen){let parent=name;while(parent.includes('/')){parent=parent.slice(0,parent.lastIndexOf('/'));require(!seen.has(parent),'ZIP file/directory path conflict');}}
 const parts=[],central=[];let offset=0;
 for(const {nameBytes,size,blob} of records){const crc=await blobCRC(blob),header=new Uint8Array(30+nameBytes.length),local=new DataView(header.buffer);local.setUint32(0,0x04034b50,true);local.setUint16(4,20,true);local.setUint16(6,0x800,true);local.setUint16(12,33,true);local.setUint32(14,crc,true);local.setUint32(18,size,true);local.setUint32(22,size,true);local.setUint16(26,nameBytes.length,true);header.set(nameBytes,30);
  const directory=new Uint8Array(46+nameBytes.length),record=new DataView(directory.buffer);record.setUint32(0,0x02014b50,true);record.setUint16(4,20,true);record.setUint16(6,20,true);record.setUint16(8,0x800,true);record.setUint16(14,33,true);record.setUint32(16,crc,true);record.setUint32(20,size,true);record.setUint32(24,size,true);record.setUint16(28,nameBytes.length,true);record.setUint32(42,offset,true);directory.set(nameBytes,46);parts.push(header,blob);central.push(directory);offset+=header.length+size;require(offset<0xffffffff,'ZIP exceeds ZIP32 offsets');
 }
 const eocd=new Uint8Array(22),end=new DataView(eocd.buffer);end.setUint32(0,0x06054b50,true);end.setUint16(8,entries.length,true);end.setUint16(10,entries.length,true);end.setUint32(12,centralSize,true);end.setUint32(16,offset,true);return new Blob([...parts,...central,eocd],{type:'application/zip'});
}

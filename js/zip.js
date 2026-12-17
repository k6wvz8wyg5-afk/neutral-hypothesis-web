/* Bounded ZIP32 I/O for local note bundles and binary backups. No network access. */
// maxTotalBytes default stays at the legacy 256 MiB: with no explicit maxArchiveBytes the derived gate (maxTotalBytes + directory allowance) must stay within MAX_ARCHIVE_BYTES. Every app caller passes an explicit maxTotalBytes (notes-bundle.js, storage.js).
const DEFAULTS = Object.freeze({maxFileBytes:96*1024*1024,maxTotalBytes:256*1024*1024,maxEntries:2000});
const CENTRAL_LIMIT=4*1024*1024, CHUNK=1024*1024;
// Largest picked ZIP file accepted (note imports). The stored-library quota (storage.js batchBytes, 256 MiB) is separate: the user chooses which originals stay offline.
export const MAX_ARCHIVE_BYTES=512*1024*1024;
// Largest total uncompressed size of entries in one ZIP (bounds readZip's maxTotalBytes option).
export const MAX_EXTRACTED_BYTES=512*1024*1024;
export const EMPTY_ZIP_MESSAGE='This file appears empty or has not finished downloading from iCloud. Download it in the Files app first, then choose it again.';
export const INVALID_ZIP_MESSAGE='This file is not a valid ZIP archive, or its structure is corrupt. Export the note again and choose the new ZIP.';
// Errors carry a stable code, the user-facing message, and the internal reason for diagnosis.
export class ZipError extends Error{constructor(code,message,reason){super(message);this.name='ZipError';this.code=code;this.reason=reason;}}
// One decimal MiB (whole numbers without ".0"); KiB below 1 MiB.
export function formatBytes(bytes){const mib=bytes/1048576;return mib<1?(bytes/1024).toFixed(1).replace(/\.0$/,'')+' KiB':mib.toFixed(1).replace(/\.0$/,'')+' MiB';}
const require=(ok,message)=>{if(!ok)throw new Error(message);};
const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function updateCRC(crc,bytes){for(const byte of bytes)crc=crcTable[(crc^byte)&255]^(crc>>>8);return crc>>>0;}
async function blobCRC(blob){let crc=0xffffffff;for(let offset=0;offset<blob.size;offset+=CHUNK)crc=updateCRC(crc,new Uint8Array(await blob.slice(offset,offset+CHUNK).arrayBuffer()));return (crc^0xffffffff)>>>0;}
const limitRequire=(ok,message)=>{if(!ok)throw new ZipError('zip-limit-option',message,message);};
function limits(options){const result={...DEFAULTS,...options};for(const name of Object.keys(DEFAULTS))limitRequire(Number.isSafeInteger(result[name])&&result[name]>0&&result[name]<=0xfffffffe,'Invalid ZIP limit: '+name);limitRequire(result.maxFileBytes<=DEFAULTS.maxFileBytes&&result.maxTotalBytes<=MAX_EXTRACTED_BYTES&&result.maxEntries<=2001,'ZIP limits exceed supported bounds');
 // Without an explicit maxArchiveBytes, keep the historical gate (maxTotalBytes + directory allowance) so existing callers are unchanged.
 if(result.maxArchiveBytes===undefined)result.maxArchiveBytes=result.maxTotalBytes+CENTRAL_LIMIT+result.maxEntries*128;limitRequire(Number.isSafeInteger(result.maxArchiveBytes)&&result.maxArchiveBytes>0&&result.maxArchiveBytes<=MAX_ARCHIVE_BYTES,'ZIP limits exceed supported bounds');return result;}
function pathName(name){require(typeof name==='string'&&name.length>0&&name.length<=4096&&!/[\\\u0000-\u001f\u007f]/.test(name)&&!name.startsWith('/')&&!/^[A-Za-z]:/.test(name),'Unsafe ZIP path');const parts=name.replace(/\/$/,'').split('/');require(parts.every(part=>part!==''&&part!=='.'&&part!=='..'),'Unsafe ZIP path');return name;}
function extraSafe(bytes){const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let offset=0;while(offset<bytes.length){require(offset+4<=bytes.length,'Malformed ZIP extra field');const id=view.getUint16(offset,true),length=view.getUint16(offset+2,true);require(offset+4+length<=bytes.length,'Malformed ZIP extra field');require(id!==1,'ZIP64 archives are not supported');offset+=4+length;}}
function decodeName(bytes,flags){if(!(flags&0x800))require(bytes.every(byte=>byte<128),'Legacy non-UTF8 ZIP names are unsupported; create a Unicode ZIP');return pathName(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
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
/* Fallback never allocates more output than the directory's already bounded size. */
export function inflateRawBounded(input,expectedSize){
 require(input instanceof Uint8Array&&Number.isSafeInteger(expectedSize)&&expectedSize>=0&&expectedSize<=DEFAULTS.maxFileBytes,'Invalid bounded DEFLATE input');
 const output=new Uint8Array(expectedSize);let bit=0,position=0;
 const read=count=>{require(bit+count<=input.length*8,'Truncated DEFLATE data');let value=0;for(let i=0;i<count;i++,bit++)value|=((input[bit>>>3]>>>(bit&7))&1)<<i;return value;};
 const decode=tree=>{require(tree!==null,'Missing DEFLATE tree');let code=0;for(let length=1;length<=tree.max;length++){code|=read(1)<<(length-1);const symbol=tree.maps[length].get(code);if(symbol!==undefined)return symbol;}throw new Error('Invalid DEFLATE symbol');};
 let final=false;
 while(!final){final=!!read(1);const type=read(2);require(type!==3,'Invalid DEFLATE block');
  if(type===0){bit=(bit+7)&~7;const size=read(16),complement=read(16);require((size^complement)===65535,'Invalid DEFLATE stored block');require(position+size<=expectedSize,'DEFLATE output exceeds declared size');for(let i=0;i<size;i++)output[position++]=read(8);continue;}
  let literal,distance;
  if(type===1){literal=huffman(Array.from({length:288},(_,n)=>n<=143?8:n<=255?9:n<=279?7:8));distance=huffman(Array(32).fill(5));}
  else{
   const literalCount=read(5)+257,distanceCount=read(5)+1,codeCount=read(4)+4;require(literalCount<=286&&distanceCount<=32,'Invalid DEFLATE tree count');
   const sequence=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15],codeLengths=Array(19).fill(0);for(let i=0;i<codeCount;i++)codeLengths[sequence[i]]=read(3);
   const codeTree=huffman(codeLengths),lengths=[];while(lengths.length<literalCount+distanceCount){const symbol=decode(codeTree);if(symbol<=15)lengths.push(symbol);else{require(symbol<=18,'Invalid DEFLATE repeat');let count,value;if(symbol===16){require(lengths.length>0,'DEFLATE repeat lacks previous length');count=read(2)+3;value=lengths[lengths.length-1];}else{count=read(symbol===17?3:7)+(symbol===17?3:11);value=0;}require(lengths.length+count<=literalCount+distanceCount,'DEFLATE repeat exceeds tree');for(let i=0;i<count;i++)lengths.push(value);}}
   require(lengths[256]>0,'DEFLATE tree lacks end-of-block');literal=huffman(lengths.slice(0,literalCount));distance=huffman(lengths.slice(literalCount));
  }
  for(;;){const symbol=decode(literal);if(symbol<256){require(position<expectedSize,'DEFLATE output exceeds declared size');output[position++]=symbol;}else if(symbol===256)break;else{require(symbol>=257&&symbol<=285,'Invalid DEFLATE length');const index=symbol-257,length=LENGTH_BASE[index]+read(LENGTH_EXTRA[index]),distSymbol=decode(distance);require(distSymbol<30,'Invalid DEFLATE distance');const dist=DIST_BASE[distSymbol]+read(DIST_EXTRA[distSymbol]);require(dist<=position&&position+length<=expectedSize,'Invalid DEFLATE copy bounds');for(let i=0;i<length;i++){output[position]=output[position-dist];position++;}}}
 }
 require(position===expectedSize,'DEFLATE size differs from declared size');require(Math.ceil(bit/8)===input.length,'Trailing DEFLATE bytes');return output;
}
async function inflateBlob(blob,size,expectedCRC){
 let stream;
 try{stream=new DecompressionStream('deflate-raw');}catch{
  const bytes=inflateRawBounded(new Uint8Array(await blob.arrayBuffer()),size);require(((updateCRC(0xffffffff,bytes)^0xffffffff)>>>0)===expectedCRC,'ZIP source CRC failed');return new Blob([bytes]);
 }
 const reader=blob.stream().pipeThrough(stream).getReader(),parts=[];let length=0,crc=0xffffffff;
 try{for(;;){const {done,value}=await reader.read();if(done)break;require(value instanceof Uint8Array,'Invalid decompression chunk');length+=value.length;require(length<=size,'ZIP source exceeds declared size');crc=updateCRC(crc,value);parts.push(value);}}catch(error){await reader.cancel(error).catch(()=>{});throw error;}
 require(length===size,'ZIP source size differs');require(((crc^0xffffffff)>>>0)===expectedCRC,'ZIP source CRC failed');return new Blob(parts);
}
export async function readZip(blob,options={}){
 const cap=limits(options);
 if(!(blob instanceof Blob))throw new ZipError('zip-invalid',INVALID_ZIP_MESSAGE,'input is not a Blob');
 if(blob.size<22)throw new ZipError('zip-empty',EMPTY_ZIP_MESSAGE,'size '+blob.size+' bytes is below the 22-byte minimum');
 if(blob.size>cap.maxArchiveBytes){const exact=n=>n.toString().replace(/\B(?=(\d{3})+(?!\d))/g,',')+' bytes',same=formatBytes(blob.size)===formatBytes(cap.maxArchiveBytes);const actualText=same?exact(blob.size):formatBytes(blob.size),limitText=same?exact(cap.maxArchiveBytes):formatBytes(cap.maxArchiveBytes);throw new ZipError('zip-too-large',`This ZIP is ${actualText}, but the largest supported ZIP is ${limitText}. Export the note again with fewer or smaller attachments.`,'size '+blob.size+' bytes exceeds the '+cap.maxArchiveBytes+'-byte ceiling')}
 try{return await readZipEntries(blob,cap);}catch(error){
  if(error instanceof ZipError)throw error;
  // Any read of a not-downloaded iCloud file, first or later, gets the download message.
  if(error?.name==='NotReadableError'||error?.name==='NotFoundError')throw new ZipError('zip-empty',EMPTY_ZIP_MESSAGE,'file not readable (iCloud placeholder not downloaded or removed): '+error.name);
  throw new ZipError('zip-invalid',INVALID_ZIP_MESSAGE,String(error?.message??error));}
}
async function readZipEntries(blob,cap){
 const tailOffset=Math.max(0,blob.size-65557);let tailBytes;
 tailBytes=await blob.slice(tailOffset).arrayBuffer();
 const tail=new Uint8Array(tailBytes),tailView=new DataView(tail.buffer);let end=-1;
 for(let i=tail.length-22;i>=0;i--)if(tailView.getUint32(i,true)===0x06054b50&&i+22+tailView.getUint16(i+20,true)===tail.length){end=i;break;}
 require(end>=0,'ZIP end directory not found');const eocd=tailOffset+end,disk=tailView.getUint16(end+4,true),centralDisk=tailView.getUint16(end+6,true),diskCount=tailView.getUint16(end+8,true),count=tailView.getUint16(end+10,true),centralSize=tailView.getUint32(end+12,true),centralOffset=tailView.getUint32(end+16,true);
 require(disk===0&&centralDisk===0&&diskCount===count,'Split ZIP archives are unsupported');require(count!==65535&&centralSize!==0xffffffff&&centralOffset!==0xffffffff,'ZIP64 archives are unsupported');require(count<=cap.maxEntries&&centralSize<=CENTRAL_LIMIT&&centralOffset+centralSize===eocd,'Invalid ZIP directory bounds');
 const bytes=new Uint8Array(await blob.slice(centralOffset,eocd).arrayBuffer()),view=new DataView(bytes.buffer),entries=[],seen=new Set();let cursor=0,total=0;
 for(let i=0;i<count;i++){
  require(cursor+46<=bytes.length&&view.getUint32(cursor,true)===0x02014b50,'Malformed ZIP directory record');const flags=view.getUint16(cursor+8,true),method=view.getUint16(cursor+10,true),crc=view.getUint32(cursor+16,true),compressed=view.getUint32(cursor+20,true),size=view.getUint32(cursor+24,true),nameLength=view.getUint16(cursor+28,true),extraLength=view.getUint16(cursor+30,true),commentLength=view.getUint16(cursor+32,true),startDisk=view.getUint16(cursor+34,true),attrs=view.getUint32(cursor+38,true),offset=view.getUint32(cursor+42,true),endRecord=cursor+46+nameLength+extraLength+commentLength;
  require(endRecord<=bytes.length&&startDisk===0&&compressed!==0xffffffff&&size!==0xffffffff&&offset!==0xffffffff,'Invalid or ZIP64 directory record');require((flags&~0x80e)===0,'Encrypted or unsupported ZIP flags');require(method===0||method===8,'Unsupported ZIP compression');require((attrs>>>16&0xf000)!==0xa000,'ZIP symlinks are unsupported');
  const nameBytes=bytes.slice(cursor+46,cursor+46+nameLength),name=decodeName(nameBytes,flags),key=name.replace(/\/$/,'');require(!seen.has(key),'Duplicate ZIP path');seen.add(key);extraSafe(bytes.subarray(cursor+46+nameLength,cursor+46+nameLength+extraLength));
  if(!(size<=cap.maxFileBytes&&compressed<=cap.maxFileBytes+65536))throw new ZipError('zip-limit-file','ZIP source exceeds file limit');total+=size;if(total>cap.maxTotalBytes)throw new ZipError('zip-limit-total','ZIP contents exceed total limit');require(offset+30+nameLength+compressed<=centralOffset,'ZIP local entry exceeds data region');if(name.endsWith('/'))require(size===0,'ZIP directory contains data');entries.push({name,nameBytes,flags,method,crc,compressed,size,offset});cursor=endRecord;
 }
 require(cursor===bytes.length,'Unexpected ZIP directory bytes');
 const ordered=[...entries].sort((a,b)=>a.offset-b.offset);let previousEnd=0;
 for(const entry of ordered){
  require(entry.offset>=previousEnd,'Overlapping ZIP local entries');const raw=new Uint8Array(await blob.slice(entry.offset,entry.offset+30).arrayBuffer()),local=new DataView(raw.buffer);require(raw.length===30&&local.getUint32(0,true)===0x04034b50,'ZIP local header missing');const flags=local.getUint16(6,true),method=local.getUint16(8,true),nameLength=local.getUint16(26,true),extraLength=local.getUint16(28,true),dataOffset=entry.offset+30+nameLength+extraLength,dataEnd=dataOffset+entry.compressed;require(flags===entry.flags&&method===entry.method&&dataEnd<=centralOffset,'ZIP local header differs from directory');
  const rest=new Uint8Array(await blob.slice(entry.offset+30,dataOffset).arrayBuffer());require(bytesEqual(rest.subarray(0,nameLength),entry.nameBytes),'ZIP local name differs');extraSafe(rest.subarray(nameLength));
  if(!(flags&8))require(local.getUint32(14,true)===entry.crc&&local.getUint32(18,true)===entry.compressed&&local.getUint32(22,true)===entry.size,'ZIP local sizes/checksum differ');
  else{const rawDescriptor=new Uint8Array(await blob.slice(dataEnd,Math.min(dataEnd+16,centralOffset)).arrayBuffer()),descriptor=new DataView(rawDescriptor.buffer);const valid=skip=>rawDescriptor.length>=skip+12&&descriptor.getUint32(skip,true)===entry.crc&&descriptor.getUint32(skip+4,true)===entry.compressed&&descriptor.getUint32(skip+8,true)===entry.size;const signed=rawDescriptor.length>=4&&descriptor.getUint32(0,true)===0x08074b50&&valid(4);const skip=signed?4:0;require(signed||valid(0),'ZIP data descriptor differs');previousEnd=dataEnd+skip+12;}
  if(!(flags&8))previousEnd=dataEnd;entry.dataOffset=dataOffset;
 }
 const fileNames=new Set(entries.filter(e=>!e.name.endsWith('/')).map(e=>e.name));for(const entry of entries){let parent=entry.name.replace(/\/$/,'');while(parent.includes('/')){parent=parent.slice(0,parent.lastIndexOf('/'));require(!fileNames.has(parent),'ZIP file/directory path conflict');}}
 const result=[];for(const entry of entries){const compressed=blob.slice(entry.dataOffset,entry.dataOffset+entry.compressed);let data;if(entry.method===0){require(entry.compressed===entry.size,'Stored ZIP size differs');require(await blobCRC(compressed)===entry.crc,'ZIP source CRC failed');data=compressed;}else data=await inflateBlob(compressed,entry.size,entry.crc);if(!entry.name.endsWith('/'))result.push({name:entry.name,blob:data});}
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

import {readZip} from './zip.js';
import {STORAGE_LIMITS} from './storage.js';
import {decodeSourceText} from './import.js';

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
export async function parseNoteEntries(entries){
  if(!Array.isArray(entries)||entries.some(e=>typeof e?.name!=='string'||!(e.blob instanceof Blob))||new Set(entries.map(e=>e.name)).size!==entries.length)throw new Error('The note package has invalid or duplicate files.');
  const meaningful=entries.filter(e=>!e.name.split('/').some(p=>p==='__MACOSX'||p==='.DS_Store'||p.startsWith('._')));
  const notes=meaningful.filter(e=>/\.md$/i.test(e.name));
  if(notes.length!==1)throw new Error('Choose a ZIP containing one exported Apple Note (.md) and its Attachments folder.');
  if(meaningful.length>STORAGE_LIMITS.filesPerBatch)throw new Error('This note exceeds the source-file count supported in one import. Split it into separate exported notes; nothing has been imported.');
  const markdown=notes[0];if(markdown.blob.size>2_000_000)throw new Error('The note text exceeds the supported 2 MB reading size.');
  const originalText=decodeSourceText(await markdown.blob.arrayBuffer()),byPath=new Map(meaningful.map(e=>[e.name,e]));
  const labels=new Map(),references=[];
  for(const match of originalText.matchAll(/!?\[([^\]\n]*)\]\(([^)\n]+)\)/g)){
    const path=linkedPath(markdown.name,match[2]);if(path===null)continue;
    if(!byPath.has(path))throw new Error('The exported note is missing an attachment: '+path+'. Export the whole note folder, not only the Markdown file.');
    labels.set(path,match[1]);references.push({path,label:match[1]});
  }
  let total=0;
  const files=meaningful.map(entry=>{
    total+=entry.blob.size;if(entry.blob.size>STORAGE_LIMITS.fileBytes||total>STORAGE_LIMITS.batchBytes)throw new Error('This note exceeds the supported source-storage size; nothing has been imported.');
    const original=entry.name.split('/').pop(),label=labels.get(entry.name),extension=original.includes('.')?'.'+original.split('.').pop():'';
    let name=label?label.replace(/[\/\\\u0000-\u001f]/g,'_'):original;
    if(label&&extension&&!name.toLowerCase().endsWith(extension.toLowerCase()))name+=extension;
    name=name.slice(0,500);
    const file=new File([entry.blob],name,{type:mime(original)});
    file.sourceRelativePath=entry.name;file.originalNames=[...new Set([name,original,entry.name])];return file;
  });
  const title=markdown.name.split('/').pop().replace(/\.md$/i,'');
  return {title,originalText,files,summary:{fileCount:files.length,attachmentCount:files.length-1,mediaBytes:total,referencedAttachments:references.length},sourceMarkdownPath:markdown.name,issues:[]};
}
export async function readNotesBundle(blob){
  const entries=await readZip(blob,{maxFileBytes:STORAGE_LIMITS.fileBytes,maxTotalBytes:STORAGE_LIMITS.batchBytes,maxEntries:2000});
  return parseNoteEntries(entries);
}

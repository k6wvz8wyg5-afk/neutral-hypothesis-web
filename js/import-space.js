import {sha256} from './storage.js';
// Capture the original bundle before its display title or working note is edited.
export async function createNoteImportOrigin(bundle){
 return {format:'AppleNotesZIP',title:bundle.title,sourceMarkdownPath:bundle.sourceMarkdownPath??null,originalTextSHA256:await sha256(bundle.originalText)};
}
function sameOrigin(saved,incoming){
 return saved?.format==='AppleNotesZIP'&&typeof saved.title==='string'&&
  (saved.sourceMarkdownPath===null||typeof saved.sourceMarkdownPath==='string')&&
  /^[a-f0-9]{64}$/.test(saved.originalTextSHA256??'')&&
  saved.title===incoming.title&&saved.sourceMarkdownPath===incoming.sourceMarkdownPath&&saved.originalTextSHA256===incoming.originalTextSHA256;
}
// Only a complete byte match can suggest reusing an import. Titles alone never match.
export async function findExistingNote(bundle,lessons,readFiles,hashBlob=sha256){
 const origin=lessons.some(l=>Object.hasOwn(l,'noteImportOrigin'))?await createNoteImportOrigin(bundle):null;
 const candidates=lessons.filter(l=>!l.foundationFamily&&(Object.hasOwn(l,'noteImportOrigin')?sameOrigin(l.noteImportOrigin,origin):l.title===bundle.title&&l.originalText===bundle.originalText));
 if(!candidates.length)return null;
 const keys=(file,size,hash)=>{
  const paths=[...new Set([...(file.sourceRelativePaths??[]),file.sourceRelativePath].filter(Boolean))];
  return (paths.length?paths:[null]).map(path=>JSON.stringify([size,hash,path]));
 };
 const incoming=[];for(const file of bundle.files)incoming.push(...keys(file,file.size,await hashBlob(file)));incoming.sort();
 for(const lesson of candidates){
  const takes=lesson.takes??[];
  const files=(await readFiles(lesson.id)).filter(f=>f.role!=='preservedNativeMetadata'&&(f.sourceRelativePath||!(f.role==='personalTake'||takes.some(t=>t.sha256===f.sha256&&(t.role==='personalTake'||t.captureID)))));
  const saved=files.flatMap(f=>keys(f,f.bytes,f.sha256)).sort();
  if(incoming.length===saved.length&&incoming.every((key,index)=>key===saved[index]))return lesson;
 }
 return null;
}

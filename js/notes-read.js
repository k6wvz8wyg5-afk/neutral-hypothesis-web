
// Pure helpers for the note-import screen: progress wording, failure mapping, cancellable reads and the import session.
// No DOM access here; app.js renders the results.
import {ZipError} from './zip.js';

const DEFAULT_ACTION='Export the note again as a ZIP, then choose the new file. Nothing was imported.';
// Shown as a toast (#notice) by app.js, not in the inline alert.
export const DRAFT_CONFLICT_MESSAGE='Finish or discard your unfinished source draft before importing an Apple Note.';
export const DRAFT_CONFLICT_ACTION='Choose Resume draft on Your songs, save or discard the draft, then choose the ZIP again.';

// Live text for #notes-package-progress. step comes from readZip's onProgress.
export function noteProgressText({step,index=0,count=0}={}){
  if(step==='index')return 'Reading the ZIP index…';
  if(step==='check')return `Reading file ${index} of ${count}… checking its entry`;
  if(step==='read')return `Reading file ${index} of ${count}… unpacking and verifying`;
  return 'Reading the note…';
}

// Maps any import failure to the parts of the inline alert. cancelled=true means show nothing.
// fallbackAction is used for plain errors that carry no next step of their own.
export function noteFailure(error,fallbackAction=DEFAULT_ACTION){
  if(error?.name==='AbortError'||error?.code==='zip-cancelled')return {cancelled:true};
  if(error instanceof ZipError)return {cancelled:false,code:error.code,problem:error.problem,action:error.action,technical:error.technical};
  const message=String(error?.message??'The note could not be read.');
  return {cancelled:false,code:'note-error',problem:message,action:fallbackAction,technical:('note-error: '+message).slice(0,200)};
}

// Inline alert markup. Every value is escaped, so an entry name such as <img onerror=...> is shown as text.
const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function noteErrorMarkup(e){
  return `<section id="notes-package-error" class="card view-error small-spacer" role="alert" tabindex="-1"><p><strong>This note could not be imported</strong></p><p>${escapeHTML(e.problem)}</p>${e.action?`<p><strong>What to do:</strong> ${escapeHTML(e.action)}</p>`:''}<details><summary>Technical detail</summary><p class="quiet"><code>${escapeHTML(e.technical)}</code></p></details><button class="text-button" id="dismiss-note-error">Dismiss</button></section>`;
}

// Runs one read at a time. A new read or cancel() aborts the previous one; a read that resolves after its signal aborted rejects.
export function createNoteReader(readFn){
  let current=null;
  return {
    busy(){return current!==null;},
    async read(file,onProgress){
      if(current)current.controller.abort();
      const token={controller:new AbortController()};
      current=token;
      try{
        // A superseded read must not write progress into the newer read's screen state.
        const result=await readFn(file,{signal:token.controller.signal,onProgress:p=>{if(current===token)onProgress?.(p);}});
        if(token.controller.signal.aborted)throw new DOMException('Cancelled.','AbortError');
        return result;
      }finally{
        if(current===token)current=null;
      }
    },
    cancel(){
      if(current){current.controller.abort();current=null;}
    },
  };
}

// One import at a time: the read, then the post-read analysis. Starting another import, cancel() and leaving the screen end the current one in both phases.
// run() does not reject for read or analysis failures. It resolves to {status:'ready',bundle,analysis}, {status:'failed',error} or {status:'stale'} (superseded, cancelled or left the screen: show nothing). An exception thrown by the caller's isOnScreen callback is not caught here.
export function createNoteImportSession(readFn){
  const reader=createNoteReader(readFn);
  let current=null;
  return {
    busy(){return current!==null;},
    cancel(){
      reader.cancel();
      if(current){current.controller.abort();current=null;}
    },
    async run(file,{onProgress,isOnScreen=()=>true,analyze}){
      this.cancel();
      const session={controller:new AbortController()};
      current=session;
      const live=()=>current===session&&!session.controller.signal.aborted&&isOnScreen();
      try{
        const bundle=await reader.read(file,p=>{if(current===session)onProgress?.(p);});
        if(!live())return {status:'stale'};
        const analysis=await analyze(bundle,session.controller.signal);
        if(!live())return {status:'stale'};
        return {status:'ready',bundle,analysis};
      }catch(error){
        if(!live())return {status:'stale'};
        return {status:'failed',error};
      }finally{
        if(current===session)current=null;
      }
    },
  };
}

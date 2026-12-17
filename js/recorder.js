// Browser capture spool. Completed chunks remain recoverable after interruption.
const MAX_BYTES = 16 * 1024 * 1024;
function request(req) { return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);}); }
function completion(tx) { const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||new Error('Capture storage failed.'));tx.onerror=()=>{};});done.catch(()=>{});return done; }
async function database() {
  const req=indexedDB.open('raga-practice-capture',1);
  req.onupgradeneeded=()=>{req.result.createObjectStore('captures',{keyPath:'id'});};
  return request(req);
}
async function updateCapture(id, change) {
  const db=await database(), tx=db.transaction('captures','readwrite'),done=completion(tx);
  try{const store=tx.objectStore('captures'),current=await request(store.get(id));if(!current)throw new Error('Capture record is unavailable.');const next=change(current);await request(store.put(next));await done;return next;}
  catch(error){try{tx.abort();}catch{}await done.catch(()=>{});throw error;}finally{db.close();}
}
export async function pendingCaptures(lessonID) {
  const db=await database();try{const values=await request(db.transaction('captures').objectStore('captures').getAll());return values.filter(v=>!lessonID||v.lessonID===lessonID).map(({chunks,...metadata})=>metadata);}finally{db.close();}
}
export async function captureFile(id) {
  const db=await database();try{const value=await request(db.transaction('captures').objectStore('captures').get(id));if(!value||!value.chunks.length)throw new Error('No completed capture chunks are available.');const blob=new Blob(value.chunks,{type:value.mimeType});return {metadata:{...value,chunks:undefined},file:new File([blob],value.filename,{type:value.mimeType})};}finally{db.close();}
}
export async function forgetSavedCapture(id) {
  const db=await database();try{const tx=db.transaction('captures','readwrite'),done=completion(tx);await request(tx.objectStore('captures').delete(id));await done;}finally{db.close();}
}
export async function discardEmptyCapture(id) {
  const db=await database();try{const tx=db.transaction('captures','readwrite'),done=completion(tx),store=tx.objectStore('captures'),value=await request(store.get(id));if(value&&(value.bytes||value.chunks?.length)){tx.abort();await done.catch(()=>{});throw new Error('This capture contains completed data. Recover it before backing up.');}await request(store.delete(id));await done;}finally{db.close();}
}
export async function beginCapture(metadata,{onReady,onError}={}) {
  if(!navigator.mediaDevices?.getUserMedia||!globalThis.MediaRecorder)throw new Error('Recording is unavailable here. Import a recording from Files instead.');
  const stream=await navigator.mediaDevices.getUserMedia({audio:true});
  const mime=['audio/mp4','audio/webm;codecs=opus','audio/webm'].find(t=>MediaRecorder.isTypeSupported(t));
  let recorder;try{recorder=mime?new MediaRecorder(stream,{mimeType:mime}):new MediaRecorder(stream);}catch(error){stream.getTracks().forEach(t=>t.stop());throw error;}
  const mimeType=recorder.mimeType||mime||'application/octet-stream';const id=crypto.randomUUID(),createdAt=new Date().toISOString(),filename=`Practice ${createdAt.replaceAll(':','-')}.${mimeType.includes('mp4')?'m4a':mimeType.includes('webm')?'webm':'bin'}`;
  const record={...metadata,id,createdAt,filename,mimeType,chunks:[],bytes:0,status:'recording'};
  let db;try{db=await database();const tx=db.transaction('captures','readwrite'),done=completion(tx);await request(tx.objectStore('captures').add(record));await done;}catch(error){stream.getTracks().forEach(t=>t.stop());throw error;}finally{db?.close();}
  let queue=Promise.resolve(),error=null,interrupted=false;
  const reportedErrors=new Set();const reportError=failure=>{if(!reportedErrors.has(failure)){reportedErrors.add(failure);onError?.(failure);}};
  recorder.ondataavailable=event=>{
    if(!event.data.size)return;
    queue=queue.then(()=>updateCapture(id,current=>{
      if(current.bytes+event.data.size>MAX_BYTES||current.chunks.length>=1200)throw new Error('Recording reached this version’s capture limit. Completed chunks are retained for recovery.');
      const actualType=current.mimeType==='application/octet-stream'?(event.data.type||current.mimeType):current.mimeType;const actualName=current.filename.endsWith('.bin')&&actualType.startsWith('audio/')?current.filename.slice(0,-4)+(actualType.includes('mp4')?'.m4a':actualType.includes('webm')?'.webm':'.audio'):current.filename;return {...current,mimeType:actualType,filename:actualName,chunks:[...current.chunks,event.data],bytes:current.bytes+event.data.size,lastChunkAt:new Date().toISOString()};
    })).catch(failure=>{error=failure;reportError(failure);if(recorder.state!=='inactive')recorder.stop();});
  };
  recorder.onerror=event=>{error=event.error||new Error('Recording interrupted.');reportError(error);if(recorder.state!=='inactive')recorder.stop();};
  recorder.onstop=async()=>{
    stream.getTracks().forEach(t=>t.stop());
    await queue;
    try{await updateCapture(id,current=>({...current,status:error||interrupted?'interrupted':'ready',endedAt:new Date().toISOString()}));if(error)reportError(error);else await onReady?.(id,interrupted);}catch(failure){reportError(failure);}
  };
  try{recorder.start(1000);}catch(error){stream.getTracks().forEach(t=>t.stop());await discardEmptyCapture(id).catch(()=>{});throw error;}
  return {id,recorder,stream,stop({isInterrupted=false}={}){interrupted=isInterrupted;if(recorder.state!=='inactive')recorder.stop();}};
}

const BASELINE_PAGE_MODE='6'; // Bundled TessBaseAPI defaults to SINGLE_BLOCK before and after eng/OEM1 Init.
const directory = new URL('../vendor/tesseract/', import.meta.url);
async function loadScript() {
  if (globalThis.Tesseract) return;
  await new Promise((resolve, reject) => {
    const script = document.createElement('script'); script.src = new URL('tesseract.min.js', directory);
    script.onload = resolve; script.onerror = () => reject(new Error('Offline image recognition has not downloaded. Connect once and finish Download for offline.'));
    document.head.append(script);
  });
}
function abortable(task,signal){
  if(!signal)return task;
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(new DOMException('Cancelled','AbortError'));
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(task).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
    if(signal.aborted)abort();
  });
}
// A row retry is limited to clear, horizontal text on a light background.
// It changes segmentation only; it never substitutes expected notes or words.
export function separatedTextRows({width,height,data}) {
  if (!Number.isInteger(width)||!Number.isInteger(height)||width<16||height<16||width*height>4000000||data.length!==width*height*4) return [];
  const counts=new Uint32Array(height);let dark=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*4,a=data[i+3]/255;
    if(a*(.299*data[i]+.587*data[i+1]+.114*data[i+2])+(1-a)*255<160){counts[y]++;dark++;}
  }
  // Dense pictures, inverse text and blank scans keep the normal page reading.
  if(dark<16||dark>width*height*.2)return [];
  const runs=[];let start=null;
  for(let y=0;y<=height;y++){
    if(y<height&&counts[y]>=2){if(start===null)start=y;}
    else if(start!==null){runs.push({top:start,bottom:y});start=null;}
  }
  if(!runs.length||runs.length>128)return [];
  const sizes=runs.map(r=>r.bottom-r.top).sort((a,b)=>a-b);
  const typical=sizes[Math.floor(sizes.length*.75)];
  if(typical<6)return [];
  const gap=Math.max(3,Math.floor(typical*.55)),rows=[];
  for(const run of runs){const previous=rows.at(-1);if(previous&&run.top-previous.bottom<=gap)previous.bottom=run.bottom;else rows.push({...run});}
  if(rows.length<1||rows.length>16)return [];
  for(const row of rows){
    if(row.bottom-row.top<6||row.bottom-row.top>typical*3)return [];
    // A very wide blank interval suggests independent columns, not one text row.
    const columns=new Uint32Array(width);
    for(let y=row.top;y<row.bottom;y++)for(let x=0;x<width;x++){
      const i=(y*width+x)*4,a=data[i+3]/255;
      if(a*(.299*data[i]+.587*data[i+1]+.114*data[i+2])+(1-a)*255<160)columns[x]++;
    }
    const first=columns.findIndex(n=>n>0);let last=width-1;while(last>=0&&!columns[last])last--;
    let blank=0;for(let x=first;x<=last;x++){if(!columns[x]){if(++blank>typical*4)return [];}else blank=0;}
  }
  return rows.map((row,index)=>{
    const padding=Math.max(4,Math.ceil((row.bottom-row.top)*.35));
    return {top:Math.max(index?Math.ceil((rows[index-1].bottom+row.top)/2):0,row.top-padding),bottom:Math.min(index+1<rows.length?Math.floor((row.bottom+rows[index+1].top)/2):height,row.bottom+padding)};
  });
}
async function readSeparatedRows(active,blob,baseline,signal) {
  if(typeof createImageBitmap!=='function'||typeof document==='undefined'||typeof active.setParameters!=='function')return null;
  const bitmap=await createImageBitmap(blob);let canvas;
  try{
    if(bitmap.width*bitmap.height>4000000)return null;
    canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    const context=canvas.getContext('2d',{willReadFrequently:true});context.drawImage(bitmap,0,0);
    const rows=separatedTextRows(context.getImageData(0,0,canvas.width,canvas.height));
    const original=String(baseline).trim().split(/\n+/).filter(line=>line.trim());
    if(!rows.length||rows.length!==original.length)return null;
    await abortable(active.setParameters({tessedit_pageseg_mode:'7'}),signal);
    const readings=[];
    for(const row of rows){
      if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
      const crop=document.createElement('canvas');crop.width=canvas.width;crop.height=row.bottom-row.top;
      crop.getContext('2d').drawImage(canvas,0,row.top,canvas.width,crop.height,0,0,crop.width,crop.height);
      const result=await abortable(active.recognize(crop),signal),text=result.data.text.trim();
      if(!text||text.includes('\n')||!(result.data.confidence>=70))return null;
      readings.push(text);
    }
    const text=readings.join('\n')+'\n',ratio=text.length/Math.max(1,String(baseline).length);
    return ratio>=.65&&ratio<=1.5?text:null;
  }finally{bitmap.close();await abortable(active.setParameters({tessedit_pageseg_mode:BASELINE_PAGE_MODE}),signal);}
}
// Preparation reads several pages at once. A lease holds one Tesseract worker from acquisition until release, so the
// row retry (which changes page-segmentation mode on the worker) runs on a worker that no other page is using.
const MAX_OCR_POOL = 4;
// Bounded waits (v30). A stalled or failed engine must not hang preparation: a stall terminates the entry's worker when the engine exists,
// and discards the pool entry. A creation that never resolves returns no handle, so it is abandoned (and terminated only if it later
// resolves). The rest of the run refuses OCR while native text and already-read pages are kept.
const DEFAULT_TIMEOUTS = { createMs: 60000, recognizeMs: 90000 };
let timeouts = { ...DEFAULT_TIMEOUTS };
let poolOverride = null, pool = [], waiters = [];
// Latched by the first stall or failure; cleared by stopOCR at the end of each preparation or on cancel.
let stalled = null;
export class OCRStallError extends Error {
  constructor(kind, seconds) {
    super(kind === 'worker'
      ? "Local page reading stopped unexpectedly on this device. Your files and the text already read are kept. Retry, or untick 'Read scanned pages and images locally' to use the text you typed."
      : `Local page reading did not finish on this device within ${seconds} seconds. Your files and the text already read are kept. Retry, or untick 'Read scanned pages and images locally' to use the text you typed.`);
    this.name = 'OCRStallError';
    this.kind = kind;
  }
}
// Test hook: tiny timeouts exercise the stall path. Pass null to restore the defaults.
export function setOCRTimeouts(value) {
  if (value === null) { timeouts = { ...DEFAULT_TIMEOUTS }; return; }
  for (const key of ['createMs', 'recognizeMs']) {
    if (value[key] === undefined) continue;
    if (!Number.isInteger(value[key]) || value[key] < 1) throw new Error('OCR timeouts must be positive integers of milliseconds.');
    timeouts[key] = value[key];
  }
}
// iPhone/iPod/iPad, iPadOS reporting as Macintosh with touch points, Safari-family browsers and standalone web apps.
export function constrainedDevice(environment = globalThis.navigator) {
  const agent = String(environment?.userAgent ?? '');
  const iPadOS = /Macintosh/.test(agent) && Number(environment?.maxTouchPoints) > 1;
  const standalone = environment?.standalone === true || environment?.displayMode === 'standalone';
  return /iPhone|iPad|iPod/.test(agent) || iPadOS || (/Safari\//.test(agent) && !/Chrome|Chromium|Android|Edg\//.test(agent)) || standalone;
}
export function ocrPoolSize(environment = globalThis.navigator) {
  if (poolOverride !== null) return poolOverride;
  const cores = Number(environment?.hardwareConcurrency) || 2;
  // Constrained devices run exactly one OCR worker: each worker loads its own engine and language data.
  return constrainedDevice(environment) ? 1 : Math.min(MAX_OCR_POOL, Math.max(1, cores - 1));
}
export function setOCRPoolSize(size) {
  if (size === null) { poolOverride = null; return; }
  if (!Number.isInteger(size) || size < 1 || size > MAX_OCR_POOL) throw new Error('OCR pool size must be an integer from 1 to ' + MAX_OCR_POOL + '.');
  poolOverride = size;
}
// Each engine is terminated at most once, whichever path reaches it first (stall, cancel, abandoned creation, late setParameters).
const terminatedEngines = new WeakSet();
function terminateWorkerQuietly(worker) {
  if (terminatedEngines.has(worker)) return Promise.resolve();
  terminatedEngines.add(worker);
  try { return Promise.resolve(worker.terminate()).catch(() => {}); } catch { return Promise.resolve(); }
}
// Marks the entry stalled: its pending waits reject, its worker is terminated and the pool drops it. Later OCR in this run is refused.
function stallEntry(entry, kind, ms) {
  if (entry.killed) return;
  const error = new OCRStallError(kind, Math.round(ms / 1000));
  stalled ??= error;
  entry.fail(error);
  if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('ocrprogress', { detail: { status: 'stopped on this device; text already read is kept' } }));
  void terminateEntry(entry);
}
// Races a worker call against the entry's failure latch and a timer. The timer is cleared when the call settles or the entry is terminated.
function guard(entry, promise, ms, kind) {
  const timer = setTimeout(() => { entry.timers.delete(timer); stallEntry(entry, kind, ms); }, ms);
  entry.timers.add(timer);
  const clear = () => { clearTimeout(timer); entry.timers.delete(timer); };
  const raced = Promise.race([promise, entry.failed]);
  raced.then(clear, clear);
  return raced;
}
// Per-worker error reporting, where the engine exposes its Web Worker. The vendored build's exposure was not confirmed; the timers remain the primary guard.
function watchWorker(entry, worker) {
  const target = worker?.worker;
  if (target && typeof target.addEventListener === 'function') target.addEventListener('error', () => stallEntry(entry, 'worker', 0));
}
function workerCreation(entry) {
  const created = (async () => {
    await loadScript();
    const worker = await globalThis.Tesseract.createWorker('eng', 1, {
      workerPath: new URL('worker.min.js', directory).href,
      corePath: directory.href,
      langPath: new URL('langs/', directory).href,
      workerBlobURL: false, gzip: true, cacheMethod: 'none',
      logger: info => document.dispatchEvent(new CustomEvent('ocrprogress', { detail: info }))
    });
    watchWorker(entry, worker);
    // Stopped while the engine was loading: addEntry terminates it once, as before.
    if (entry.killed) return worker;
    // Recorded before setParameters, so terminateEntry can reach the engine if that call never settles.
    entry.worker = worker;
    try { if (typeof worker.setParameters === 'function') await worker.setParameters({ tessedit_pageseg_mode: BASELINE_PAGE_MODE }); }
    catch (error) { entry.worker = null; await terminateWorkerQuietly(worker); throw error; }
    return worker;
  })();
  // A creation that settles after its wait was abandoned (timeout, stall) is terminated here; a creation that resolves into a live wait is terminated by addEntry.
  const raced = guard(entry, created, timeouts.createMs, 'create');
  let abandoned = false;
  raced.then(() => {}, () => { abandoned = true; });
  created.then(worker => { if (abandoned) terminateWorkerQuietly(worker); }, () => {});
  return raced;
}
function wake() { const list = waiters; waiters = []; for (const resume of list) resume(); }
function addEntry() {
  const entry = { worker: null, busy: true, killed: false, creation: null, timers: new Set(), failed: null, fail: null };
  entry.failed = new Promise((_, reject) => { entry.fail = reject; });
  entry.failed.catch(() => {});
  entry.creation = workerCreation(entry);
  entry.creation.then(worker => {
    // A worker that finishes creating after its entry was stopped is terminated here, exactly once.
    if (entry.killed) void terminateWorkerQuietly(worker); else entry.worker = worker;
  }, () => { entry.killed = true; pool = pool.filter(e => e !== entry); wake(); });
  pool.push(entry);
  return entry;
}
async function terminateEntry(entry) {
  if (entry.killed) return;
  entry.killed = true; pool = pool.filter(e => e !== entry); wake();
  for (const timer of entry.timers) clearTimeout(timer);
  entry.timers.clear();
  // Not awaited: a hung terminate must not block cancel or the next attempt.
  if (entry.worker) void terminateWorkerQuietly(entry.worker);
}
function release(entry) {
  if (entry.killed) pool = pool.filter(e => e !== entry); else entry.busy = false;
  wake();
}
async function lease(signal) {
  for (;;) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (stalled) throw stalled;
    const idle = pool.find(e => !e.busy && !e.killed && e.worker);
    if (idle) { idle.busy = true; return { entry: idle, worker: idle.worker }; }
    if (pool.length < ocrPoolSize()) {
      const entry = addEntry();
      try { return { entry, worker: await abortable(entry.creation, signal) }; }
      catch (error) { await terminateEntry(entry); throw error; }
    }
    await new Promise((resolve, reject) => {
      const resume = () => { signal?.removeEventListener('abort', onAbort); resolve(); };
      const onAbort = () => { waiters = waiters.filter(w => w !== resume); reject(new DOMException('Cancelled', 'AbortError')); };
      waiters.push(resume);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
export async function recognizeLocal(blob, options = {}) {
  if (options.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  if (stalled) throw stalled;
  const { entry, worker } = await lease(options.signal);
  try {
    let result;
    try { result = await abortable(guard(entry, worker.recognize(blob), timeouts.recognizeMs, 'recognize'), options.signal); }
    catch (error) { await terminateEntry(entry); throw error; }
    if (options.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const baseline = result.data.text;
    let timer;
    try {
      // A slow or failed optional retry must not discard the page's acquired draft.
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Row OCR retry timed out')), 15000); });
      return await Promise.race([readSeparatedRows(worker, blob, baseline, options.signal), timeout]) ?? baseline;
    } catch (error) {
      await terminateEntry(entry);
      if (options.signal?.aborted || error.name === 'AbortError') throw new DOMException('Cancelled', 'AbortError');
      return baseline;
    } finally { clearTimeout(timer); }
  } finally { release(entry); }
}
// Called at the end of every preparation and on cancel: terminates every engine that exists and clears the stall latch. A creation still pending has no engine yet; it is terminated when it settles (see workerCreation).
export async function stopOCR() {
  const entries = pool;
  pool = []; stalled = null; wake();
  // Entries still creating are terminated when their creation settles (see workerCreation).
  await Promise.all(entries.map(entry => terminateEntry(entry)));
}

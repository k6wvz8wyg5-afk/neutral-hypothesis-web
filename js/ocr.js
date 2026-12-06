const BASELINE_PAGE_MODE='6'; // Bundled TessBaseAPI defaults to SINGLE_BLOCK before and after eng/OEM1 Init.
const directory = new URL('../vendor/tesseract/', import.meta.url);
let ready,currentWorker;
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
export async function recognizeLocal(blob, options = {}) {
  if (options.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  if (!ready) {const attempt = (async () => {
    await loadScript();
    const worker = await globalThis.Tesseract.createWorker('eng', 1, {
      workerPath: new URL('worker.min.js', directory).href,
      corePath: directory.href,
      langPath: new URL('langs/', directory).href,
      workerBlobURL: false, gzip: true, cacheMethod: 'none',
      logger: info => document.dispatchEvent(new CustomEvent('ocrprogress', { detail: info }))
    });
    try{if(typeof worker.setParameters==='function')await worker.setParameters({tessedit_pageseg_mode:BASELINE_PAGE_MODE});}
    catch(error){await worker.terminate().catch(()=>{});throw error;}
    return worker;
  })().catch(error => { if(ready===attempt)ready = null; throw error; });ready=attempt;}
  const pending=ready,active=await abortable(pending,options.signal);
  if(options.signal?.aborted)throw new DOMException('Cancelled','AbortError');
  if(ready===pending)currentWorker=active;
  let result;try{result=await abortable(active.recognize(blob),options.signal);}catch(error){if(ready===pending){ready=null;currentWorker=null;await active.terminate().catch(()=>{});}throw error;}
  if (options.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  const baseline=result.data.text;
  let timer;
  try{
    // A slow or failed optional retry must not discard the page's acquired draft.
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Row OCR retry timed out')),15000);});
    return await Promise.race([readSeparatedRows(active,blob,baseline,options.signal),timeout])??baseline;
  }catch(error){
    if(ready===pending){ready=null;currentWorker=null;await active.terminate().catch(()=>{});}
    if(options.signal?.aborted||error.name==='AbortError')throw new DOMException('Cancelled','AbortError');
    return baseline;
  }finally{clearTimeout(timer);}

}
export async function stopOCR() {
  const pending=ready,active=currentWorker;ready=null;currentWorker=null;
  if(active)await active.terminate();
  else if(pending)pending.then(worker=>worker.terminate()).catch(()=>{}); // No handle exists yet; release UI, terminate when creation finishes.
}

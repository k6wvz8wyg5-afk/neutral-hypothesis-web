import {parseNotation,normalizedSettings,ragaIdentityInfo,validateGeneratedProfile} from './music.js';

const uuid=()=>globalThis.crypto?.randomUUID?.()??`source-study-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const compact=text=>text.replace(/\s+/g,' ');
export function declaredStudyConventions(text){
 const aliases=new Map(),conflicts=[];
 for(const match of text.matchAll(/\b([RGMDN])\s*(?:=|means)\s*([RGMDN][123])\b/g)){
  const [,bare,explicit]=match;
  if(explicit[0]!==bare||(aliases.has(bare)&&aliases.get(bare)!==explicit))conflicts.push(bare);
  aliases.set(bare,explicit);
 }
 const words=compact(text);
 const paired=/\^\s*(?:and|\/)\s*_.{0,80}\b(?:mean|indicate|mark)\s+(?:the\s+)?upper\s+and\s+lower\s+octave/i.test(words);
 return {aliases,conflicts,upper:paired||/\^.{0,80}(?:upper|next)\s+octave/i.test(words),lower:paired||/(?:_\s*(?:the|indicates|marks)?\s*lower\s+octave|(?:trailing\s+)?underscore.{0,80}lower\s+octave)/i.test(words),dwell:/ellips(?:es|is).{0,120}unspecified.{0,80}(?:dwell|hold)/i.test(words),slash:/slash.{0,100}separates\s+phrases/i.test(words)};
}
function noteToken(token,context){
 const m=/^([SRGMPDN])([123]?)([\^_]?)$/.exec(token);
 if(!m)throw new Error('unsupported source token '+token);
 let name=m[1]+m[2];
 if(!m[2]&&!['S','P'].includes(m[1])){name=context.aliases.get(m[1]);if(!name)throw new Error('source variant not declared for '+m[1]);}
 if(m[3]==='^'&&!context.upper)throw new Error('upper-octave symbol was not declared in this document');
 if(m[3]==='_'&&!context.lower)throw new Error('lower-octave symbol was not declared in this document');
 return name+(m[3]==='^'?"'":m[3]==='_'?'.':'');
}
function inRange(events,settings){return !settings.range||events.filter(e=>e.kind==='pitch').every(e=>{const hz=settings.tonicHz*2**((e.cents+1200*e.octave)/1200);return hz>=settings.range[0]&&hz<=settings.range[1];});}
function sourceGroups(pages,studyContexts=[]){
 const groups=new Map(),contexts=new Map();
 const keyFor=(sourceName,sha256)=>JSON.stringify([sourceName,sha256??null]);
 for(const [pageIndex,page] of (pages??[]).entries()){
  if(page?.contextOnly||typeof page?.sourceName!=='string'||!page.sourceName||typeof page.text!=='string')continue;
  const hasExactFileIdentity=typeof page.sha256==='string'&&/^[a-f0-9]{64}$/.test(page.sha256);
  // Never combine unbound pages: duplicate filenames may represent different PDFs.
  const key=hasExactFileIdentity?keyFor(page.sourceName,page.sha256):JSON.stringify([page.sourceName,null,'page',pageIndex]);
  const list=groups.get(key)??[];list.push(page);groups.set(key,list);
 }
 for(const context of studyContexts??[]){
  if(context?.contextOnly!==true||context.pageNumber!==1||typeof context.sourceName!=='string'||!context.sourceName||typeof context.sha256!=='string'||!/^[a-f0-9]{64}$/.test(context.sha256)||typeof context.text!=='string')continue;
  const key=keyFor(context.sourceName,context.sha256),list=contexts.get(key)??[];list.push(context);contexts.set(key,list);
 }
 return [...groups].map(([key,sourcePages])=>{
  const ordered=[...sourcePages].sort((a,b)=>(a.page??a.pageNumber??0)-(b.page??b.pageNumber??0)),matchingContexts=contexts.get(key)??[],playableText=ordered.map(p=>p.text).join('\n'),contextText=matchingContexts.map(c=>c.text).join('\n');
  return {name:ordered[0].sourceName,pages:ordered,playableText,contextText,text:[contextText,playableText].filter(Boolean).join('\n'),contextConflicts:matchingContexts.flatMap(c=>c.declarationConflicts??[])};
 });
}
function mergeStudyConventions(own,inherited,contextConflicts=[]){
 const aliases=new Map(inherited.aliases),conflicts=new Set([...inherited.conflicts,...own.conflicts,...contextConflicts]);
 for(const [bare,variant] of own.aliases){
  if(aliases.has(bare)&&aliases.get(bare)!==variant)conflicts.add(bare);
  else aliases.set(bare,variant);
 }
 return {...own,aliases,conflicts:[...conflicts],upper:own.upper||inherited.upper,lower:own.lower||inherited.lower,dwell:own.dwell||inherited.dwell,slash:own.slash||inherited.slash,sketch:own.sketch||inherited.sketch};
}
function sketchPhrases(document,context,profile,settings,issues){
 if(!/\balapana\b/i.test(document.text)||!/\bunmetered\b/i.test(document.text)||!context.dwell||!context.slash)return [];
 const lines=(document.playableText??document.text).split(/\r\n?|\n|\u2028|\u2029/),phrases=[];
 let window='';
 for(let i=0;i<lines.length;i++){
  const line=lines[i].trim();if(/^\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2}$/.test(line))window=line;
  const match=/^Phrase sketch:\s*(.+)$/i.exec(line);if(!match)continue;
  try{
   const groups=match[1].split('/'),events=[],boundaries=[];
   for(let g=0;g<groups.length;g++){
    const tokens=groups[g].trim().split(/\s+/).filter(Boolean),converted=[],dwells=[];
    for(const token of tokens){if(token==='...'||token==='…'){if(!converted.length)throw new Error('unspecified dwell lacks a preceding pitch');dwells.push(converted.length-1);continue;}converted.push(noteToken(token,context));}
    if(!converted.length)throw new Error('empty source phrase');
    const parsed=parseNotation(converted.join(' '),profile,{sourceConvention:false,unknownTokenPlaceholder:false});if(!parsed.canPlay)throw new Error(parsed.issues.join(' '));
    for(const index of dwells)parsed.events[index].sourceDwellUnspecified=true;
    events.push(...parsed.events);if(g<groups.length-1){boundaries.push(events.length-1);events.push({id:uuid(),kind:'rest',beats:0.5});}
   }
   if(!inRange(events,settings))throw new Error('complete sketch is outside the selected range; no pitch was folded');
   phrases.push({id:uuid(),title:`Alapana source sketch${window?' · '+window:''} · timing draft`,activity:'alapana',events,bpm:60,freeTime:true,generated:false,boundaryIndices:boundaries,originalNotation:line,sourceWindow:window,source:`${document.name} · explicit editorial pitch sketch. Playback uses an app timing draft of one beat per pitch and half a beat between slash-separated phrases; unspecified dwells and allocation windows are not measured durations. Not a guru/master performance transcription.`});
  }catch(error){issues.push(`${document.name}, sketch line ${i+1}: ${error.message}. Original source remains retained.`);}
 }
 return phrases;
}
function countedPhrase(document,context,profile,settings,issues){
 const text=compact(document.text);
 if(!/swara\s+practice/i.test(text)||!/six\s+columns\s+are\s+pulses\s+1\s+through\s+6/i.test(text)||!/density\s+column\s+k/i.test(text))return [];
 if(!context.upper||!context.lower||!/(?:"-"|'-').{0,100}extends\s+the\s+preceding\s+sounded\s+swara/i.test(text)||!/(?:"0"|'0').{0,80}silence/i.test(text)){issues.push(`${document.name}: counted-grid symbol conventions are incomplete; no grid was inferred.`);return [];}
 try{
  const counts=[...text.matchAll(/(?:retain\s+(\d+)\s+complete\s+cycles|(\d+)-cycle\s+sequence)/gi)].map(m=>Number(m[1]??m[2]));
  const countSet=new Set(counts);if(countSet.size!==1)throw new Error('one complete cycle-count declaration is required');const expected=counts[0];if(!Number.isInteger(expected)||expected<1||expected>256)throw new Error('declared grid cycle count is outside supported bounds');
  const tempos=[...text.matchAll(/set\s+(\d+(?:\.\d+)?)\s+pulses\s*\/\s*minute/gi)].map(m=>Number(m[1]));if(new Set(tempos).size!==1||!tempos.length||tempos[0]<20||tempos[0]>400)throw new Error('one explicit fixed-tempo instruction is required');const bpm=tempos[0];
  const rows=[];
  for(const line of (document.playableText??document.text).split(/\r\n?|\n|\u2028|\u2029/)){
   const m=/^\s*(\d{1,4})\s+([124])\s+(.+?)\s*$/.exec(line);if(!m)continue;
   const tokens=m[3].split(/\s+/);if(tokens.length!==6*Number(m[2])||tokens.some(t=>!/^([SRGMPDN][123]?[\^_]?|0|-)$/.test(t)))throw new Error('malformed counted row '+m[1]);rows.push({cycle:Number(m[1]),density:Number(m[2]),tokens,original:line});
  }
  if(rows.length!==expected||rows.some((r,i)=>r.cycle!==i+1))throw new Error('counted rows have a gap, duplicate or incomplete coverage');
  const totalBeats=rows.length*6;const declaredPulses=[...text.matchAll(/there\s+are\s+(\d+)\s+pulses/gi)].map(m=>Number(m[1]));if(declaredPulses.length&&declaredPulses.some(n=>n!==totalBeats))throw new Error('declared pulse total differs from the grid');
  const converted=[],boundaries=[];let slots=0;
  for(const row of rows){for(const token of row.tokens)converted.push((token==='0'?'_':token==='-'?'-':noteToken(token,context))+':1/'+row.density);slots+=row.tokens.length;boundaries.push(slots-1);}
  if(converted.length>4096)throw new Error('counted grid exceeds the event limit');
  const parsed=parseNotation(converted.join(' '),profile,{sourceConvention:false,unknownTokenPlaceholder:false});if(!parsed.canPlay)throw new Error(parsed.issues.join(' '));
  if(!inRange(parsed.events,settings))throw new Error('complete counted grid is outside the selected range; no pitch was folded');
  return [{id:uuid(),title:`Counted editorial swara study · ${rows.length} cycles`,activity:'kalpanaSwara',events:parsed.events,bpm,count:6,generated:false,freeTime:false,boundaryIndices:boundaries,originalNotation:rows.map(r=>r.original).join('\n'),sourceCycleCount:rows.length,sourceBeatCount:totalBeats,sourceModelSeconds:totalBeats*60/bpm,source:`${document.name} · source-declared six-pulse grid and density. 0 is silence; - retains the preceding sounded pitch across pulse/cycle boundaries. Counted editorial practice, not an improvisation or guru transcription. Fixed-tempo duration is a mathematical model, not a performed-duration qualification.`}];
 }catch(error){issues.push(`${document.name}: ${error.message}. No partial counted grid was substituted; original source remains retained.`);return [];}
}
export function extractDeclaredStudies(pages,profile,inputSettings={},studyContexts=[]){
 const phrases=[],issues=[];if(!profile)return {phrases,issues:['Resolve the source raga before reading its declared study notation.']};
 const identity=ragaIdentityInfo(profile.name);
 if(identity.baseKey==='jaganmohini'){
  try{validateGeneratedProfile(profile);}catch(error){const detail=error?.message??'Profile validation failed.';const retention=/retained/i.test(detail)?'':' Original source remains retained.';return {phrases,issues:[`Jaganmohini profile validation failed; no source study was inferred. ${detail}${retention}`]};}
 }
 const settings=normalizedSettings(inputSettings);
 for(const document of sourceGroups(pages,studyContexts)){
  const context=mergeStudyConventions(declaredStudyConventions(document.playableText??document.text),declaredStudyConventions(document.contextText),document.contextConflicts);
  if(context.conflicts.length){issues.push(`${document.name}: conflicting local swara aliases; no source study was inferred.`);continue;}
  phrases.push(...sketchPhrases(document,context,profile,settings,issues),...countedPhrase(document,context,profile,settings,issues));
 }
 return {phrases,issues};
}

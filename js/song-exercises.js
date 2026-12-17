import { eventFrequency } from './audio.js';
import { normalizedSettings, validateGeneratedProfile, ragaIdentityInfo } from './music.js';
import { sourceTokens, foundationNoteLabel, FOUNDATION_FAMILIES } from './foundation-lessons.js';

export const SONG_EXERCISE_VERSION = 3;
const positions = 'srgmpdn';
const pos = n => n.cents + 1200 * n.octave;
const hash = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(b=>b.toString(16).padStart(2,'0')).join('');
const pitchShape=n=>({name:n.name,cents:n.cents,octave:n.octave});
const structuralProfile = profile => ({name:profile.name,ascending:profile.ascending.map(pitchShape),descending:profile.descending.map(pitchShape),swaras:profile.swaras.map(n=>({name:n.name,cents:n.cents})).sort((a,b)=>a.name.localeCompare(b.name)||a.cents-b.cents),minimumOctave:profile.minimumOctave??-1,maximumOctave:profile.maximumOctave??1});

function pathsFor(profile){
 if(!profile?.name||!Array.isArray(profile.ascending)||!Array.isArray(profile.descending)||!Array.isArray(profile.swaras)||!profile.swaras.length)throw new Error('Resolve this song’s ascending and descending raga paths first.');
 validateGeneratedProfile(profile);
 const up=profile.ascending.map(n=>({...n})),down=profile.descending.map(n=>({...n}));
 for(const path of [up,down])if(path.length<3||path.some(n=>typeof n.name!=='string'||!Number.isFinite(n.cents)||!Number.isInteger(n.octave)))throw new Error('The resolved song raga has incomplete pitch paths.');
 if(up.some((n,i)=>i&&pos(n)<=pos(up[i-1]))||down.some((n,i)=>i&&pos(n)>=pos(down[i-1])))throw new Error('These templates need monotonic raga paths. Vakra path adaptation needs teacher input; no path was reordered.');
 if(up[0].name!=='S'||pos(up[0])!==0||up.at(-1).name!=='S'||pos(up.at(-1))!==1200||down[0].name!=='S'||pos(down[0])!==1200||down.at(-1).name!=='S'||pos(down.at(-1))!==0)throw new Error('A complete middle-Sa to upper-Sa path and return are required.');
 return {up,down,downRanks:[...down].reverse()};
}
function sourceOrdinal(token){
 if(token===',')return null;
 const letter=token[0],rank=positions.indexOf(letter.toLowerCase());
 if(rank<0||(token.endsWith('.')&&letter===letter.toUpperCase()))throw new Error('Conflicting or unsupported template octave marks.');
 return rank+7*(token.endsWith('.')?-1:letter===letter.toUpperCase()?1:0);
}
function membership(note,path){
 return path.some(n=>n.name===note.name&&n.cents===note.cents&&Number.isInteger((pos(note)-pos(n))/1200));
}
export function validateSongExerciseMovements(events,profile){
 const {up,down}=pathsFor(profile);let previous=null;
 for(const event of events){
  if(event.kind==='hold'){if(!previous)throw new Error('A hold has no preceding pitch.');continue;}
  if(event.kind!=='pitch')throw new Error('Unsupported event in an adapted exercise.');
  if(!profile.swaras.some(n=>n.name===event.name&&n.cents===event.cents))throw new Error('A generated pitch is not declared by this song’s raga.');
  if(previous){const delta=pos(event)-pos(previous),path=delta>0?up:delta<0?down:null;if(path&&(!membership(previous,path)||!membership(event,path)))throw new Error(`The ${delta>0?'ascending':'descending'} move ${previous.name} → ${event.name} is outside this song’s declared path.`);}
  previous=event;
 }
 return true;
}
function anchoredRank(degree,path){
 const anchors=positions.split('').map((letter,d)=>({degree:d,rank:path.findIndex(n=>n.name[0].toLowerCase()===letter)})).filter(a=>a.rank>=0);
 anchors.push({degree:7,rank:path.length-1});
 if(anchors.some((a,i)=>i&&a.rank<=anchors[i-1].rank)||positions.slice(1).split('').some(letter=>path.filter(n=>n.name[0].toLowerCase()===letter).length>1))throw new Error('Ambiguous or reordered swara identities cannot be safely anchored.');
 const exact=anchors.find(a=>a.degree===degree);
 if(exact)return {rank:exact.rank,substituted:false};
 const left=anchors.filter(a=>a.degree<degree).at(-1),right=anchors.find(a=>a.degree>degree);
 if(!left||!right||right.rank<=left.rank)throw new Error('Missing-note substitution cannot preserve the declared swara anchors.');
 return {rank:Math.round(left.rank+(degree-left.degree)*(right.rank-left.rank)/(right.degree-left.degree)),substituted:true};
}
function project(record,paths,settings,profile){
 const count=record.pulsesPerCycle??8,rows=record.normalizedSlotRows;
 if(!Number.isInteger(count)||count<1||count>128||!Array.isArray(rows)||!rows.length)throw new Error('The source template has no complete counted rows.');
 const tokens=[];
 for(const row of rows){const list=sourceTokens(row);if(list.length!==count)throw new Error('The source template contains an incomplete tala cycle.');tokens.push(...list);}
 if(tokens.length>4096)throw new Error('The complete template exceeds the event limit.');
 // A repeated-pitch block includes its holds. Choose one projection for the whole
 // block, so duplicated swaras remain the same pitch and holds remain sustained.
 const blocks=[];
 for(const token of tokens){const ordinal=sourceOrdinal(token);if(ordinal===null){if(!blocks.length)throw new Error('Template starts with an unsupported hold.');blocks.at(-1).tokens.push(token);continue;}if(blocks.length&&blocks.at(-1).ordinal===ordinal)blocks.at(-1).tokens.push(token);else blocks.push({ordinal,tokens:[token]});}
 const events=[];let previousProjection=null;
 const actualPathWalk=record.family==='sarali'&&tokens.join('')==='srgmpdnSSndpmgrs';
 const actualDoublePathWalk=record.family==='janta'&&tokens.join('')==='ssrrggmmppddnnSS';
 const generatedPadding=[],substitutions=[],collapses=[];
 if(actualPathWalk||actualDoublePathWalk){
  for(const [rowIndex,path] of [paths.up,paths.down].entries()){
   if(!actualDoublePathWalk&&path.length>count)throw new Error('The actual raga path exceeds one tala cycle; no notes were truncated.');
   for(const note of path){
    if(note.octave<(profile.minimumOctave??-1)||note.octave>(profile.maximumOctave??1))throw new Error('The complete adapted template leaves the declared registers; no pitch was folded.');
    events.push({kind:'pitch',...pitchShape(note),beats:1});
    if(actualDoublePathWalk)events.push({kind:'pitch',...pitchShape(note),beats:1});
   }
   const length=path.length*(actualDoublePathWalk?2:1),holds=(count-length%count)%count;
   generatedPadding.push(actualDoublePathWalk?{pass:rowIndex+1,direction:rowIndex?'descending':'ascending',endingSaHoldSlots:holds}:{row:rowIndex+1,endingSaHoldSlots:holds});
   for(let j=0;j<holds;j++)events.push({kind:'hold',...pitchShape(path.at(-1)),beats:1});
  }
 }else for(let i=0;i<blocks.length;i++){
  const block=blocks[i],incoming=i?block.ordinal-blocks[i-1].ordinal:0,outgoing=i+1<blocks.length?blocks[i+1].ordinal-block.ordinal:0;
  const rising=incoming>0||outgoing>0,path=rising?paths.up:incoming<0||outgoing<0?paths.downRanks:paths.up;
  const octave=Math.floor(block.ordinal/7),degree=block.ordinal-octave*7,mapping=anchoredRank(degree,path),base=path[mapping.rank],note={name:base.name,cents:base.cents,octave:base.octave+octave};
  if(previousProjection&&(block.ordinal-previousProjection.ordinal)*(pos(note)-pos(previousProjection.note))<0)throw new Error('The template contour cannot be preserved by these directional paths.');
  if(mapping.substituted)substitutions.push({sourceSwara:positions[degree],sourceOctave:octave,targetSwara:note.name,targetOctave:note.octave,direction:rising?'ascending':'descending',eventStart:events.length,slots:block.tokens.length});
  if(previousProjection&&block.ordinal!==previousProjection.ordinal&&pos(note)===pos(previousProjection.note))collapses.push({eventStart:events.length,sourceFrom:previousProjection.ordinal,sourceTo:block.ordinal,targetSwara:note.name,targetOctave:note.octave});
  previousProjection={ordinal:block.ordinal,note};
  if(note.octave<(profile.minimumOctave??-1)||note.octave>(profile.maximumOctave??1))throw new Error('The complete adapted template leaves the declared registers; no pitch was folded.');
  for(const token of block.tokens)events.push(token===','?{kind:'hold',...note,beats:1}:{kind:'pitch',...note,beats:1});
 }
 validateSongExerciseMovements(events,profile);
 const pitches=events.filter(e=>e.kind==='pitch'),frequencies=pitches.map(e=>eventFrequency(e,settings.tonicHz));
 if(settings.range&&frequencies.some(hz=>hz<settings.range[0]||hz>settings.range[1]))throw new Error('The complete adapted exercise is outside the selected practice range; no pitches were folded or deleted.');
 const cycleCount=events.length/count;
 const boundaries=Array.from({length:cycleCount},(_,i)=>(i+1)*count-1);
 const generatedRows=boundaries.map((_,i)=>events.slice(i*count,(i+1)*count).map(foundationNoteLabel).join(' '));
 return {events,boundaries,generatedRows,count,actualPathWalk,actualDoublePathWalk,generatedPadding,substitutions,collapses};
}

export async function buildSongExercises(lesson,data){
 const phrases=[],unavailable=[],issues=[],seen=new Map();const records=data?.lessons;
 if(typeof lesson?.id!=='string'||!lesson.id||!Array.isArray(records))throw new Error('A saved song and the exercise template collection are required.');
 let paths,settings,signature;
 try{paths=pathsFor(lesson.profile);settings=normalizedSettings(lesson.settings);signature=await hash(JSON.stringify(structuralProfile(lesson.profile)));}
 catch(error){return {phrases,unavailable:records.map(r=>({family:r.family,number:r.number,version:r.version??null,title:r.title,reason:error.message})),issues:[error.message],profileSignature:null,generatorVersion:SONG_EXERCISE_VERSION};}
 const sourcePhraseIDs=(lesson.phrases??[]).filter(p=>p.activity==='song'&&!p.generated&&p.events?.some(e=>e.kind==='pitch')).map(p=>p.id);
 if(!sourcePhraseIDs.length)issues.push('No playable source song notation is recorded. These exercises use the resolved raga paths; they do not transcribe the song melody.');
 for(const record of records){
  const context={family:record.family,number:record.number,version:record.version??null,title:record.title};
  try{
   if(!FOUNDATION_FAMILIES[record.family])throw new Error('Unsupported exercise family.');
   const flaggedLiteral=(record.flags??[]).some(f=>/possible.*(?:typo|period)|possible upper|possible missing/i.test(typeof f==='string'?f:f.issue??''));
   const adapted=project(record,paths,settings,lesson.profile);
   const equivalentKey=JSON.stringify({family:record.family,count:adapted.count,groups:record.sourceBarGroups??record.rowGroups??null,events:adapted.events});
   if(seen.has(equivalentKey))throw new Error('This raga projection is identical to template '+seen.get(equivalentKey)+' in the same family; use that generated study.');
   seen.set(equivalentKey,`${record.number}${record.version?' version '+record.version:''}`);
   const digest=await hash(JSON.stringify({songID:lesson.id,profile:signature,generator:SONG_EXERCISE_VERSION,family:record.family,number:record.number,version:record.version??null,rows:record.normalizedSlotRows,count:adapted.count,events:adapted.events,groups:record.rowGroups??null,boundaries:adapted.boundaries}));
   const id=`song-ex-v${SONG_EXERCISE_VERSION}:${digest}`;
   const events=adapted.events.map((e,i)=>({...e,id:`${id}:e${i}`}));
   phrases.push({id,title:`${FOUNDATION_FAMILIES[record.family]} ${record.number}${record.version?' · version '+record.version:''} · ${lesson.profile.name} ${adapted.actualDoublePathWalk?'generated basic double-path study':'path study'}`, templateTitle:record.title,activity:'varisai',events,generated:true,songExercise:true,songLessonID:lesson.id,songSourcePhraseIDs:sourcePhraseIDs,generatorVersion:SONG_EXERCISE_VERSION,profileSignature:signature,foundationFamily:record.family,foundationExercise:record.number,foundationVersion:record.version??null,bpm:settings.bpm,count:adapted.count,talaLabel:record.tala??(['mandrasthayi','melsthayi'].includes(record.family)?'8-pulse register study':'Adi'),sourceGroups:record.rowGroups??null,sourceRows:adapted.generatedRows,sourceFlags:[],templateSourceRows:[...record.sourceNotationRows],templateSourceCredit:record.sourceCredit,templateSourceFlags:structuredClone(record.flags??[]),boundaryIndices:adapted.boundaries,generatedPadding:adapted.generatedPadding,substitutions:adapted.substitutions,collapses:adapted.collapses,adaptationMethod:adapted.actualDoublePathWalk?'Generated basic double-path study: each note in the actual ascending and descending paths is sounded exactly twice, with ending-Sa holds completing each pass’s tala cycles. The source template provides ascent only; the descent is generated.':adapted.actualPathWalk?'Actual ascending and descending raga paths, padded to complete tala cycles with explicitly marked ending-Sa holds.':'Instructional contours preserve every swara identity present in the selected directional path, including Sa and Pa. Missing swaras use monotonic rank interpolation between the surrounding present swara anchors; substitutions and collapsed movements are explicitly recorded. Every actual rise/fall is checked against nominal path membership.',source:`Generated ${FOUNDATION_FAMILIES[record.family]} practice for ${lesson.title} using its resolved ${lesson.profile.name} paths. This is a raga-path draft, not a transcription of the song or a guru performance. Template credit: ${record.sourceCredit}${flaggedLiteral?' The source template has unconfirmed printed notes. This draft reads them as printed before raga adaptation; compare the retained template with your teacher.':''}`});
  }catch(error){unavailable.push({...context,reason:error.message});}
 }
 return {phrases,unavailable,issues,profileSignature:signature,generatorVersion:SONG_EXERCISE_VERSION};
}

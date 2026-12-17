import {findProfile,parseNotation,DEFAULT_SETTINGS} from './music.js';
export const FOUNDATION_FAMILIES={sarali:'Sarali varisais',janta:'Janta varisais',dhatu:'Dhatu varisais',mandrasthayi:'Mandrasthayi · lower register',melsthayi:'Melsthayi · upper register',alankaram:'Alankarams'};
const aliases={s:'S',r:'R1',g:'G3',m:'M1',p:'P',d:'D1',n:'N3'};
export function foundationNoteLabel(event){
 if(event.kind==='hold')return ',';
 if(event.kind==='rest')return '—';
 const letter=event.name[0].toLowerCase();return event.octave>0?letter.toUpperCase():letter+(event.octave<0?'.'.repeat(-event.octave):'');
}
export function sourceTokens(row){
 const tokens=row.match(/[srgmpdnSRGMPDN]\.?|,/g)??[];
 if(tokens.join('')!==row.replace(/\s/g,''))throw new Error('Unsupported foundation source notation.');
 return tokens;
}
export function sourceRowNotation(row){
 return sourceTokens(row).map(c=>{if(c===',')return '-';const letter=c[0],name=aliases[letter.toLowerCase()];if(c.endsWith('.')&&letter===letter.toUpperCase())throw new Error('Conflicting upper and lower octave marks.');return name+(c.endsWith('.')?'.':letter===letter.toUpperCase()?"'":'');}).join(' ');
}
export function sourceFlagText(f){return typeof f==='string'?f:`${f.row?'Row '+f.row+(f.slot?', slot '+f.slot:'')+': ':''}${f.issue??'Check the original source notation.'}`;}
export function foundationPhrases(records,profile){
 return records.map(record=>{
  const count=record.pulsesPerCycle??8,events=[],boundaries=[];
  if(!Array.isArray(record.normalizedSlotRows)||!record.normalizedSlotRows.length)throw new Error('Missing source rows.');
  for(const row of record.normalizedSlotRows){
   if(sourceTokens(row).length!==count)throw new Error('Incomplete source cycle: '+record.title);
   const parsed=parseNotation(sourceRowNotation(row),profile,{sourceConvention:false});
   if(!parsed.canPlay)throw new Error('Unresolved foundation source: '+parsed.issues.join(' '));
   events.push(...parsed.events);boundaries.push(events.length-1);
  }
  return {id:crypto.randomUUID(),title:`${record.number}${record.version?' · version '+record.version:''}. ${record.title}`,activity:'varisai',events,generated:false,bpm:record.sourceBPM??60,count,foundationFamily:record.family,foundationExercise:record.number,foundationVersion:record.version??null,sourceGroups:record.rowGroups,talaLabel:record.tala??(['mandrasthayi','melsthayi'].includes(record.family)?'8-pulse practice':'Adi'),sourceRows:record.sourceNotationRows,sourceFlags:record.flags??[],boundaryIndices:boundaries,source:record.sourceCredit+' Original notation retained; playback is a pitch and timing reference. '+(record.flags??[]).map(sourceFlagText).join(' ')};
 });
}
export function buildFoundationLesson(family,catalog,data){
 const records=data.lessons.filter(r=>r.family===family);if(!records.length)throw new Error('This lesson source is not available yet.');
 const profile=findProfile('Mayamalavagowla',catalog);if(!profile)throw new Error('Mayamalavagowla profile missing.');
 const phrases=foundationPhrases(records,profile),originalText=records.map(r=>`${r.number}${r.version?' version '+r.version:''}. ${r.title}\n${r.sourceNotationRows.join('\n')}\n${r.sourceCredit}`).join('\n\n');
 const now=new Date().toISOString();return {id:crypto.randomUUID(),title:FOUNDATION_FAMILIES[family]+' · Mayamalavagowla',foundationFamily:family,profile,originalText,sourceText:originalText,phrases,settings:{...DEFAULT_SETTINGS,count:phrases[0].count,speed:1,gamakaMode:'plain'},issues:records.flatMap(r=>(r.flags??[]).map(f=>`${r.number}. ${sourceFlagText(f)}`)),selections:{},repeatCounts:{varisai:1},foundationDensity:1,practiceRendering:'swaras',currentActivity:'varisai',createdAt:now,updatedAt:now,extraction:{pages:[],files:[],issues:[]}};
}
export function foundationReference(phrase,density=1){
 if(![1,2,4,8].includes(density))throw new Error('Choose first, second, third or fourth speed.');
 if(!phrase.foundationFamily)return phrase;
 return {...phrase,events:phrase.events.map(e=>({...e,beats:e.beats/density}))};
}
export const FOUNDATION_GUIDE=[
 ['Before sequences','Listen to your shruti reference and locate Sa, Pa and upper Sa. Choose a tonic and comfortable range with your teacher. First listen, then reproduce the note and listen to your own output.'],
 ['Karvai','Practise steady sustained notes before the varisais, initially without tala. The supplied lesson sets a benchmark of at least 10–15 seconds, gradually increasing to a minute. Work within a comfortable sustain; do not force a duration or breath.'],
 ['Sruti awareness','Compare a note with Sa: higher or lower, then how far. Practise listening, judging, singing or playing, and listening to yourself separately before combining them. Deliberately begin above or below the reference and return to it.'],
 ['Small phrases','The supplied preparation examples include GM, GMP, DDP, PMG, MGR and GMGRS. Learn their pitch relationships before more elaborate sequences.'],
 ['Rendering','Practise with swara syllables, then A-kaaram; Ee-kaaram and U-kaaram are further options. The rendering choice is a prompt for your own singing. The clarinet guide remains the same pitch reference.'],
 ['Relative speed','Keep the tala pulse steady. First, second, third and fourth speeds use 1, 2, 4 and 8 note slots per pulse. A sustained slot also occupies its share of the pulse. The separate playback multiplier slows or accelerates the entire reference.'],
 ['Sarali','The source proceeds from ascent/descent through note-focused patterns, zigzags, sustained notes and introductory janta combinations. Source case and suspected octave inconsistencies are retained and flagged.'],
 ['Janta','Repeated notes are preparation for sphuritham. Learn the second-note emphasis and approach from the preceding pitch with your teacher; plain repeated clarinet notes do not establish authentic sphuritham.'],
 ['Dhatu and registers','Dhatu develops jumps and zigzags. Lower-register and upper-register exercises are separate families; retain their written octaves and adjust the chosen range without silently folding notes.'],
 ['Alankarams','Each exercise uses its own tala and anga grouping. The supplied collection includes Dhruva, Matya, Rupaka, Jhampa, Triputa, Ata, Eka and two Sankeerna Eka versions.'],
 ['Further practice','The supplied notes propose other vowels, gamakas, ragas, nadais and off-beat entries after the basics. These require the relevant raga paths, timing and teacher guidance; selecting a family does not automatically create those advanced interpretations.']
];

const LEGACY_RANGE_WARNINGS=[
 'Upper Pa (~1108.73Hz atCsharp4) exceeds preferred Gsharp5. No folding/deletion.',
 'Lower M1 (~185Hz atCsharp4) is below preferred Gsharp3–Gsharp5 range. No folding/deletion.'
];
export function repairFoundationRangeWarnings(lesson){
 if(!['mandrasthayi','melsthayi'].includes(lesson.foundationFamily))return {lesson,changed:false};
 const next=structuredClone(lesson);let changed=false;
 for(const phrase of next.phrases??[]){
  if(phrase.foundationExercise!==5||phrase.foundationFamily!==lesson.foundationFamily)continue;
  const flags=phrase.sourceFlags??[],kept=flags.filter(f=>!LEGACY_RANGE_WARNINGS.includes(typeof f==='string'?f:f.issue));
  if(kept.length!==flags.length){phrase.sourceFlags=kept;changed=true;}
  for(const warning of LEGACY_RANGE_WARNINGS)if(phrase.source?.includes(warning)){phrase.source=phrase.source.replace('Row 3, slot 7: '+warning,'').replace(warning,'').trim();changed=true;}
 }
 const issues=next.issues??[],kept=issues.filter(i=>!LEGACY_RANGE_WARNINGS.some(w=>i.includes(w)));if(kept.length!==issues.length){next.issues=kept;changed=true;}
 return {lesson:changed?next:lesson,changed};
}
export function foundationRange(phrase,settings){
 const hz=(phrase?.events??[]).filter(e=>e.kind==='pitch').map(e=>settings.tonicHz*2**((e.cents+1200*e.octave)/1200));
 if(!hz.length||hz.some(n=>!Number.isFinite(n)))return null;
 const low=Math.min(...hz),high=Math.max(...hz);return {low,high,outsidePreference:!!settings.range&&(low<settings.range[0]||high>settings.range[1]),outsideInstrument:low<100||high>1400};
}

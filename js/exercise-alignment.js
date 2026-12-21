import {buildSongExercises,SONG_EXERCISE_VERSION,validateSongExerciseMovements} from './song-exercises.js';
import {prepareLesson,findProfile,profileDeclarations,normalizedSettings,hasUnsupportedContextRules,ragaIdentityComparisonKey,JAGAN_QUALIFIER_ISSUE,explicitPathIdentityNotice,engineReadingFor} from './music.js';
import {eventFrequency} from './audio.js';
import {canonicalJSON} from './storage.js';
const oldChoices=new Set(['ascendingDescending','sarali','jantai','dhattu','alankara','upperRegister','lowerRegister']);
const digest=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJSON(JSON.parse(JSON.stringify(value))))))].map(x=>x.toString(16).padStart(2,'0')).join('');
const templateSelection=phrase=>phrase?.foundationFamily&&phrase.foundationExercise!=null?{family:phrase.foundationFamily,number:phrase.foundationExercise,version:phrase.foundationVersion??null}:null;
function safeCachedExercise(phrase,profile,settings){
 try{
  if(!phrase.events?.some(event=>event.kind==='pitch'))return false;
  validateSongExerciseMovements(phrase.events,profile);
  let previous=null;
  for(const event of phrase.events){
   if(!Number.isInteger(event.octave)||event.octave<(profile.minimumOctave??-1)||event.octave>(profile.maximumOctave??1)||!profile.swaras.some(note=>note.name===event.name&&note.cents===event.cents))return false;
   if(event.kind==='hold'&&(!previous||event.name!==previous.name||event.cents!==previous.cents||event.octave!==previous.octave))return false;
   const hz=eventFrequency(event,settings.tonicHz);
   if(!Number.isFinite(hz)||(settings.range&&(hz<settings.range[0]||hz>settings.range[1])))return false;
   if(event.kind==='pitch')previous=event;
  }
  return true;
 }catch{return false;}
}
function alignSelection(lesson,retained,generated){
 const oldSelection=(lesson.phrases??[]).find(p=>p.id===lesson.selections?.varisai),selections={...lesson.selections};
 const family=lesson.varisaiFamily??(oldSelection&&!oldSelection.generated?'source':({jantai:'janta',dhattu:'dhatu',alankara:'alankaram',lowerRegister:'mandrasthayi',upperRegister:'melsthayi'}[oldSelection?.varisaiChoice]??oldSelection?.foundationFamily??'sarali'));
 // Keep the requested template even when a range/raga change makes it unavailable.
 // Explicit family changes invalidate a tuple from the previous family.
 let desired=lesson.varisaiSelection?.family===family?{...lesson.varisaiSelection,version:lesson.varisaiSelection.version??null}:oldSelection?.foundationFamily===family?templateSelection(oldSelection):null;
 if(!desired&&family!=='source'&&lesson.selections?.varisai&&!oldSelection)desired={family,number:null,version:null,unresolvedID:lesson.selections.varisai};
 const match=p=>p.foundationFamily===family&&(!desired||(p.foundationExercise===desired.number&&(p.foundationVersion??null)===desired.version));
 const existing=[...retained,...generated].find(p=>p.id===selections.varisai);
 const preferred=family==='source'?(existing&&!existing.songExercise?existing:retained.find(p=>p.activity==='varisai')):generated.find(p=>p.id===selections.varisai&&match(p))??generated.find(match);
 if(preferred){selections.varisai=preferred.id;if(family!=='source')desired??=templateSelection(preferred);}else delete selections.varisai;
 return {selections,varisaiFamily:family,varisaiSelection:family==='source'?null:desired};
}
export async function alignImportedExercises(lesson,data,catalog=[]){
 if(lesson.foundationFamily)return {lesson,changed:false,legacyReference:true};
 const settings=normalizedSettings({...lesson.settings,...(Number.isFinite(lesson.settings?.speed)&&lesson.settings.speed>4?{speed:4}:{})});
 const resolutionDisclosure=profile=>{
  const basis=profile?.resolutionBasis;
  if(!basis||typeof basis.name!=='string'||!basis.name.trim())return null;
  const outline=basis.source==='current-reading'?'the raga outline resolved from the current reading':basis.source==='nominal-catalog'?`the nominal catalog outline for ${basis.name}`:null;
  return outline?`Saved raga paths were incomplete. These generated exercises use ${outline}. These draft paths do not establish complete raga grammar.`:null;
 };
 let profile=lesson.profile,resolutionNotice=resolutionDisclosure(lesson.profile);
 if((!profile?.ascending?.length||!profile?.descending?.length)&&!hasUnsupportedContextRules(profile)){
  const reading=lesson.sourceText!=null?engineReadingFor(lesson):(lesson.originalText??'');
  const prepared=prepareLesson({title:lesson.title,sourceText:reading,settings},catalog);
  const nominal=!profileDeclarations(reading).hasDeclarations?findProfile(profile?.name??lesson.ragaName,catalog):null;
  const resolved=prepared.profile??nominal;
  const identity=name=>ragaIdentityComparisonKey(name,catalog);
  const savedIdentity=identity(profile?.name??lesson.ragaName);
  const conflictingIdentity=resolved&&savedIdentity&&savedIdentity!==identity(resolved.name);
  const conflictingAnchors=resolved&&(profile?.swaras??[]).some(saved=>!resolved.swaras.some(note=>note.name===saved.name&&note.cents===saved.cents));
  const compatiblePrefix=(saved,path)=>saved==null||(Array.isArray(saved)&&saved.length<=path.length&&saved.every((note,index)=>note.name===path[index].name&&note.cents===path[index].cents&&note.octave===path[index].octave));
  const conflictingPaths=resolved&&['ascending','descending'].some(direction=>!compatiblePrefix(profile?.[direction],resolved[direction]));
  const minimum=profile?.minimumOctave??resolved?.minimumOctave??-1,maximum=profile?.maximumOctave??resolved?.maximumOctave??1;
  const conflictingRegisters=resolved&&(!Number.isInteger(minimum)||!Number.isInteger(maximum)||minimum < -8||maximum > 8||minimum > maximum||[...resolved.ascending,...resolved.descending].some(note=>note.octave < minimum||note.octave > maximum));
  if(conflictingAnchors)resolutionNotice='Saved pitch anchors conflict with the resolved raga outline. Check the saved raga paths or choose an explicit catalog override before generating exercises.';
  else if(conflictingIdentity)resolutionNotice='Saved raga identity conflicts with the resolved raga outline. Check the saved raga paths or choose an explicit catalog override before generating exercises.';
  else if(conflictingPaths)resolutionNotice='Saved raga path conflicts with the resolved raga outline. Check the saved paths or choose an explicit catalog override before generating exercises.';
  else if(conflictingRegisters)resolutionNotice='Saved raga octave limits conflict with the resolved raga outline. Check the saved registers or choose an explicit catalog override before generating exercises.';
  else if(!resolved&&prepared.issues.includes(JAGAN_QUALIFIER_ISSUE))resolutionNotice=JAGAN_QUALIFIER_ISSUE;
  profile=conflictingAnchors||conflictingIdentity||conflictingPaths||conflictingRegisters?null:resolved;
  if(profile){
   // Resolution supplies musical structure, not replacement ownership or
   // provenance for the user's saved profile metadata.
   const saved=lesson.profile??{};
   profile={...saved,...profile,...Object.fromEntries(['id','aliases','provenance'].filter(key=>Object.hasOwn(saved,key)).map(key=>[key,saved[key]])),minimumOctave:minimum,maximumOctave:maximum,resolutionBasis:{name:resolved.name,provenance:resolved.provenance??null,source:prepared.profile?'current-reading':'nominal-catalog'}};
  }
  if(profile)resolutionNotice=resolutionDisclosure(profile);
 }
 const sourceSongPhraseIDs=(lesson.phrases??[]).filter(p=>p.activity==='song'&&!p.generated&&p.events?.some(e=>e.kind==='pitch')).map(p=>p.id);
 const identityNoticeText=profile?.name?explicitPathIdentityNotice(profile.name):null;
 const identityNotice=identityNoticeText&&!findProfile(profile.name,catalog)&&!(Array.isArray(lesson.issues)&&lesson.issues.includes(identityNoticeText))?identityNoticeText:null;
 // A restored copy owns different generated identities. Source provenance and
 // the missing-song notice also depend on the current playable source phrases.
 const signature=await digest({songID:lesson.id,sourceSongPhraseIDs,version:SONG_EXERCISE_VERSION,profile:profile??null,title:lesson.title,settings:{tonicHz:settings.tonicHz,bpm:settings.bpm,count:settings.count,range:settings.range},templates:data.lessons.map(r=>({family:r.family,number:r.number,version:r.version,rows:r.normalizedSlotRows,count:r.pulsesPerCycle,groups:r.rowGroups,sourceBarGroups:r.sourceBarGroups,flags:r.flags,tala:r.tala,sourceNotationRows:r.sourceNotationRows,sourceCredit:r.sourceCredit,title:r.title}))});
 const owned=(lesson.phrases??[]).filter(p=>p.songExercise);
 const contentSignature=await digest(owned);
 const retained=(lesson.phrases??[]).filter(p=>!p.songExercise&&!(p.generated&&p.activity==='varisai'&&oldChoices.has(p.varisaiChoice)));
 if(lesson.songExerciseContentSignature===contentSignature&&lesson.songExerciseSignature===signature&&lesson.songExerciseVersion===SONG_EXERCISE_VERSION&&lesson.songExerciseCount===owned.length&&owned.every(p=>p.generatorVersion===SONG_EXERCISE_VERSION&&p.profileSignature===lesson.songExerciseProfileSignature&&p.songLessonID===lesson.id&&JSON.stringify(p.songSourcePhraseIDs)===JSON.stringify(sourceSongPhraseIDs)&&safeCachedExercise(p,profile,settings))){
  const selection=alignSelection(lesson,retained,owned),exerciseIssues=[...new Set([...(lesson.exerciseIssues??[]).filter(issue=>!issue.startsWith('Saved raga paths were incomplete.')&&issue!==identityNoticeText),...(resolutionNotice?[resolutionNotice]:[]),...(identityNotice?[identityNotice]:[])])],resolutionChanged=canonicalJSON(exerciseIssues)!==canonicalJSON(lesson.exerciseIssues??[])||(resolutionNotice&&canonicalJSON(lesson.profile??null)!==canonicalJSON(profile??lesson.profile??null));
  const changed=Boolean(resolutionChanged)||Object.keys(selection).some(key=>JSON.stringify(lesson[key])!==JSON.stringify(selection[key]));
  return {lesson:changed?{...lesson,...selection,profile:profile??lesson.profile??null,exerciseIssues,updatedAt:new Date().toISOString()}:lesson,changed};
 }
 const result=await buildSongExercises({...lesson,profile,settings},data),selection=alignSelection(lesson,retained,result.phrases);
 return {changed:true,lesson:{...lesson,profile:profile??lesson.profile??null,phrases:[...retained,...result.phrases],...selection,songExerciseCount:result.phrases.length,songExerciseVersion:SONG_EXERCISE_VERSION,songExerciseSignature:signature,songExerciseContentSignature:await digest(result.phrases),songExerciseProfileSignature:result.profileSignature??null,exerciseUnavailable:result.unavailable,exerciseIssues:[...result.issues,...(resolutionNotice?[resolutionNotice]:[]),...(identityNotice?[identityNotice]:[])],updatedAt:new Date().toISOString()}};
}

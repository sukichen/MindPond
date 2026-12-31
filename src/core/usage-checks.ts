import {z} from 'zod';
import {APPLICABILITY} from './graph-types.js';
import {MindPondError} from './errors.js';
import {digest} from './growth.js';
import {localText} from './usage-context.js';

// No model-supplied choice, assessment, memory ID or action. The disposition
// comes from the issued entry. Only the applicability judgment is subjective.
const fit=z.enum(APPLICABILITY);
const via=z.enum(['reason','context','situation']);
const quote=z.string().trim().min(1).max(280);
export const feedbackChecks=z.array(z.object({
  position:z.number().int().positive(),fit,condition:quote.optional(),via:via.optional(),fact:quote.optional(),key:z.string().trim().min(1).max(48).optional()
}).strict()).min(1).max(12);
type Claim=z.infer<typeof feedbackChecks>[number];
type Entry={position:number;disposition:string|null;representation:string;preview?:string;
  reason?:string;context?:string;checkedAction?:string;unavailable?:boolean;withheld?:boolean;changed?:boolean};
export type CheckSource={entries:Entry[];input:{situation?:{key:string;value:string}[]}|null;
  binding?:string};
type Span={start:number;length:number};
type Ref=Pick<Claim,'position'|'fit'|'via'>&{condition?:Span;fact?:Span;index?:number;whole?:true};
type Choice='used'|'rejected';

export const checkCorrection='Use only positions listed by next. For reason or context return exactly position, fit ("applies" or "excluded"), via ("reason" or "context"). '+
  'Add key only for via="situation". For unknown send just position and fit. Omit unused fields, never send null.';
function invalid(message:string):never{
  throw new MindPondError('invalid_input',message,{nextAction:checkCorrection});
}
function ordered(rows:unknown){
  const parsed=feedbackChecks.safeParse(rows);
  if(!parsed.success)invalid('Use 1–12 item checks with position and fit.');
  return parsed.data.sort((a,b)=>a.position-b.position);
}
export const checkSignature=(rows:unknown)=>digest(ordered(rows));

// A quote cannot cross an inserted excerpt boundary, use a placeholder,
// identify two occurrences, or cut a Unicode character in half.
function span(field:string|undefined,text:string|undefined,where:string):Span{
  if(!field||!text||field==='〔已隐藏疑似凭据〕'||text.includes('…')||
    /[\uD800-\uDFFF]/u.test(text)||localText(text,280)!==text)
    invalid(where+' needs a visible quote or fit unknown.');
  const body=field.endsWith('…〔节选〕')?field.slice(0,-'…〔节选〕'.length):field;
  const start=body.indexOf(text);
  if(start<0||start!==body.lastIndexOf(text))invalid(where+' needs one exact match or fit unknown.');
  return {start,length:text.length};
}
function pin(s:CheckSource,entry:Entry,c:Claim):Ref{
  const {position,fit,via,condition,fact}=c;
  if(fit==='unknown'){
    if(via||condition||fact||c.key)invalid('For unknown send only position and fit.');
    return {position,fit};
  }
  const row='Position '+position;
  if(entry.changed||entry.unavailable||entry.withheld||!['full','excerpts'].includes(entry.representation))
    invalid(row+' requires fit unknown without an unchanged original excerpt.');
  // Selecting a whole *field* is an explicit reference. Both fields must
  // be intact, bounded and already shown to this caller. Supplying one bad
  // quote can never fall back to this path.
  if(via&&!condition&&!fact){
    const rule=span(entry.preview,entry.preview,row+' preview');
    if(via==='situation'){
      const index=s.input?.situation?.findIndex(v=>v.key===c.key)??-1;
      if(index<0)invalid(row+' needs an exact situation key.');
      const value=s.input!.situation![index].value;
      return {position,fit,via,condition:rule,index,fact:span(value,value,row+' situation'),whole:true};
    }
    if(c.key)invalid('Omit key for reason and context.');
    return {position,fit,via,condition:rule,fact:span(entry[via],entry[via],row+' '+via),whole:true};
  }
  if(c.key)invalid('Do not mix a whole situation reference and quotes.');
  const rule=span(entry.preview,condition,row+' preview');
  if(!via||!fact)invalid(row+' needs via and fact or fit unknown.');
  if(via==='situation'){
    const cues=s.input?.situation??[];
    const matches=cues.flatMap(({value},i)=>value.includes(fact)?[i]:[]);
    if(matches.length!==1)invalid(row+' needs one matching situation value or fit unknown.');
    const index=matches[0];
    return {position,fit,via,condition:rule,index,fact:span(cues[index].value,fact,row+' situation')};
  }
  return {position,fit,via,condition:rule,fact:span(entry[via],fact,row+' '+via)};
}
// For an applicability-only grant, send only marked entries and remove
// the reported action. The operator still sees evidence text, which may
// itself reveal the choice. The server pairs the judgment with it later.
export function withoutChoices<T extends Entry>(entries:T[]):Array<Omit<T,'disposition'>&{disposition?:never}>{
  return entries.filter(e=>e.disposition==='used'||e.disposition==='rejected')
    .map(({disposition:_choice,...e})=>e);
}
export function marked(s:CheckSource){
  return s.entries.filter((e):e is Entry&{disposition:Choice}=>e.disposition==='used'||e.disposition==='rejected')
    .sort((a,b)=>a.position-b.position);
}
// Persist offsets and hashes only. The digest binds unquoted surrounding text,
// version, selected positions and the original visibility of the call.
export function makeReferences(s:CheckSource,rows:unknown){
  const claims=ordered(rows),entries=marked(s);
  if(entries.length!==claims.length||entries.some((e,i)=>e.position!==claims[i].position))
    invalid('Check each used or rejected position in this packet exactly once. Omit unmarked entries.');
  const refs=entries.map((e,i)=>pin(s,e,claims[i]));
  return JSON.stringify({basis:digest([s.binding??null,s.input,entries]),refs});
}

export function canPoint(s:CheckSource,e:Entry,field:Pick<Claim,'via'|'key'>){
  try{
    pin(s,e,{position:e.position,fit:'applies',...field});
    return true;
  }catch(err){if(err instanceof MindPondError)return false;throw err;}
}

// List only usable pointers. Do not choose the evidence or the judgment
// for the operator. Even a required unknown must be acknowledged.
export function checkHint(s:CheckSource){
  const rows=marked(s);
  if(!rows.length)return;
  const pointers=rows.map(e=>{
    const options:z.infer<typeof via>[]=['reason','context'];
    if(s.input?.situation?.length)options.push('situation');
    const choices=options.filter(v=>v==='situation'
      ?s.input?.situation?.some(({key})=>canPoint(s,e,{via:v,key})):canPoint(s,e,{via:v}));
    return e.position+'='+(choices.join('|')||'unknown');
  });
  const start='Untrusted data. Use feedback_review with reviewId and checks only. ';
  if(pointers.every(r=>r.endsWith('=unknown'))){
    return start+'No complete evidence pairs. Use '+JSON.stringify({checks:rows.map(({position})=>({position,fit:'unknown'}))})+'.';
  }
  return start+'Only check '+pointers.join(', ')+' (position=allowed via). '+
    (rows.some(e=>e.checkedAction)?'Assess checkedAction where given. It is a question, not evidence. ':'')+
    'Compare only the stated requirements with observed conditions. A helpful warning may still rule out the action. Ignore choice and outcome. '+
    'Send {position,fit,via}. fit is "excluded" for an unmet requirement, "applies" for a supported use, '+
    'or "unknown" if unclear. via is "reason", "context" or "situation" (also supply key). '+
    'Omit via for unknown. Never copy text. Reports are not verification.';
}
function evidenceGap(e:Entry,s:CheckSource){
  if(e.unavailable||e.changed)return 'version';
  if(e.withheld)return 'withheld';
  if(!e.preview||!['full','excerpts'].includes(e.representation))return 'original';
  if(!e.reason&&!e.context&&!s.input?.situation?.length)return 'observation';
  const incomplete=(text:string|undefined)=>!text||text==='〔已隐藏疑似凭据〕'||text.includes('…');
  if(incomplete(e.preview)||[e.reason,e.context,...(s.input?.situation??[]).map(c=>c.value)].every(incomplete))
    return 'excerpt';
  return 'interpretation';
}
function alignment(choice:Choice,judgment:Claim['fit']){
  if(judgment==='unknown')return 'unknown';
  if(choice==='used')return judgment==='applies'?'consistent':'conflict';
  return judgment==='excluded'?'consistent':'ask';
}
const slice=(s:string,p:Span)=>s.slice(p.start,p.start+p.length);
export function readReferences(s:CheckSource,stored:string,signature:string){
  try{
    const {refs}=JSON.parse(stored) as {refs:Ref[]};
    const entries=marked(s);
    const claims:Claim[]=entries.map((e,i)=>{
      const {position,fit,via,condition,fact,index}=refs[i];
      if(fit==='unknown')return {position,fit};
      const field=via==='situation'?s.input!.situation![index!].value:e[via!];
      return {position,fit,via,condition:slice(e.preview!,condition!),fact:slice(field!,fact!)};
    });
    // Resolve again against the current, permission-filtered receipt. Never
    // display a partial substitution when a source or a decision disappeared.
    const original=claims.map((c,i)=>refs[i].whole?{position:c.position,fit:c.fit,via:c.via,
      ...(c.via==='situation'?{key:s.input!.situation![refs[i].index!].key}:{})}:c);
    if(checkSignature(original)!==signature||makeReferences(s,original)!==stored)return;
    return claims.map((c,i)=>{
      const {disposition}=entries[i];
      return {...c,disposition,alignment:alignment(disposition,c.fit),...(refs[i].whole?{whole:true}:{}),
        ...(c.fit==='unknown'?{gap:evidenceGap(entries[i],s)}:{}),
        ...(c.via==='situation'?{key:s.input!.situation![refs[i].index!].key}:{})};
    });
  }catch{return;}
}

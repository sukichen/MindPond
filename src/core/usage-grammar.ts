import {z} from 'zod';
import {situationSchema} from './episodes/model.js';
import {MindPondError} from './errors.js';
import {canPoint} from './usage-checks.js';

// Host-side only. Include no query, task, memory text, role, receipt or
// acceptance record in a grammar. A situation key is an already-issued
// field name. Serialize it once as JSON data, then again as a GBNF literal.
// localText may add an excerpt suffix *after* the bounded text.
// A clipped field cannot be cited whole, but other entries remain usable.
const displayed=(size:number)=>z.string().max(size+'…〔节选〕'.length).optional();
const entry=z.object({
  position:z.number().int().positive(),representation:z.string().max(40),disposition:z.never().optional(),
  changed:z.boolean().optional(),unavailable:z.boolean().optional(),withheld:z.boolean().optional(),
  preview:displayed(280),reason:displayed(240),context:displayed(240)
});
const conditions=z.object({
  conditionsOnly:z.literal(true),entries:z.array(entry).min(1).max(12),
  input:z.object({situation:situationSchema.optional()}).nullish()
});
const literal=(text:string)=>JSON.stringify(text).replaceAll('\u2028','\\u2028').replaceAll('\u2029','\\u2029');

/**
 * Compile a llama.cpp GBNF for one already approved conditions-only packet.
 * The result constrains only the generated {"checks": ...} object. The host
 * attaches reviewId and action, and the service still authenticates, checks
 * the original evidence and validates the submission. No model is started.
 */
export function feedbackReviewGrammar(packet:unknown):string{
  const parsed=conditions.safeParse(packet);
  if(!parsed.success||new Set(parsed.data.entries.map(e=>e.position)).size!==parsed.data.entries.length)
    throw new MindPondError('invalid_input','Supply a conditions-only feedback packet with distinct positions.');
  const entries=parsed.data.entries.map(e=>({...e,disposition:null}));
  const source={entries,input:parsed.data.input??null};
  const names=entries.map((_,i)=>'row'+i);
  const parts=['root ::= '+literal('{"checks":[')+' '+names.join(' '+literal(',')+' ')+' '+literal(']}')];
  for(const [i,e] of entries.entries()){
    const options=[{via:'reason' as const},{via:'context' as const},
      ...(source.input?.situation??[]).map(({key})=>({via:'situation' as const,key}))];
    const pointers=options.filter(p=>canPoint(source,e,p));
    const fixed=literal('{"position":'+e.position+',"fit":');
    let choice=literal('"unknown"}');
    if(pointers.length){
      const fields=pointers.map(p=>literal(','+JSON.stringify(p).slice(1)));
      choice+=' | ( '+literal('"applies"')+' | '+literal('"excluded"')+' ) ( '+fields.join(' | ')+' )';
    }
    parts.push(names[i]+' ::= '+fixed+' ( '+choice+' )');
  }
  return parts.join('\n')+'\n';
}

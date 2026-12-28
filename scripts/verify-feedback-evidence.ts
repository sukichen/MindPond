import assert from 'node:assert/strict';
import {feedbackReviewGrammar} from '../src/core/usage-grammar.js';
import {checkHint,checkSignature,withoutChoices,makeReferences,readReferences,type CheckSource} from '../src/core/usage-checks.js';

// Same field value in different tasks, opposite actions and non-consecutive
// positions. Neither rank, retrieval order nor a word in the query decides fit.
const used={position:19,representation:'full',disposition:'used',preview:'Inspect air flow before making a change.',reason:'Confirm cooling first',context:'Fan under load'};
const declined={position:2,representation:'excerpts',disposition:'rejected',preview:'仅当设备停机时打开盖板 … 记录结果',reason:'设备正在工作',context:'运行中'};
const unknown={position:3,representation:'full',disposition:null,preview:'Unrelated'};
const source:CheckSource={entries:[used,unknown,declined],input:{situation:[{key:'state',value:'运转中'},{key:'level',value:'32%'}]}};
const a={position:19,fit:'applies',condition:'Inspect air flow',via:'context',fact:'Fan under load'} as const;
const b={position:2,fit:'excluded',condition:'设备停机',via:'reason',fact:'正在工作'} as const;
const blank={position:19,fit:'unknown'} as const;
const checks=[a,b],sig=checkSignature(checks);
const build=(rows:unknown=checks,s=source)=>makeReferences(s,rows);
const read=(s:CheckSource,refs:string,rows:unknown=checks)=>readReferences(s,refs,checkSignature(rows));
const refs=build(),resolved=read(source,refs);
assert(!refs.includes('设备')&&!refs.includes('air')&&!refs.includes('load'));
assert.equal(sig,checkSignature([b,a]));
assert.equal(refs,build([b,a]));
assert.deepEqual(resolved,[{...b,disposition:'rejected',alignment:'consistent'},{...a,disposition:'used',alignment:'consistent'}]);
const inverted=[{...used,disposition:'rejected'},unknown,{...declined,disposition:'used'}];
assert.deepEqual(withoutChoices(source.entries),withoutChoices(inverted));
assert.equal(checkHint(source),checkHint({...source,entries:inverted}));
assert(!JSON.stringify(withoutChoices(source.entries)).includes('Unrelated'));
const backwards={...source,entries:[declined,unknown,used]};
assert.deepEqual(read(backwards,build([b,a],backwards)),resolved);
const conflict=[{...a,fit:'excluded'},{...b,fit:'applies'}];
assert.deepEqual(read(source,build(conflict),conflict)?.map(c=>c.alignment),['ask','conflict']);
const withCue=[{...b,via:'situation',fact:'运转中'},blank];
assert.deepEqual(read(source,build(withCue),withCue),[{...withCue[0],key:'state',disposition:'rejected',alignment:'consistent'},
  {...blank,disposition:'used',alignment:'unknown',gap:'interpretation'}]);
console.log('PASS checked feedback keeps marked positions, distinct evidence channels, contrary choices and explicit uncertainty independent of ordering');
const invalid=(rows:unknown,s=source)=>assert.throws(()=>build(rows,s),{code:'invalid_input'});
for(const rows of [null,[],[a],[a,a],[a,b,a],[b,a,{...blank,position:3}],[a,b,{...blank,position:18}],
  [{...a,fit:'used'},b],[{...a,disposition:'used'},b],[{...blank,fact:'invented'},b],[a,{...b,via:'context'}],
  [{...a,condition:b.condition},b],[a,{...b,fact:'Confirm cooling first'}],[a,{...b,condition:'打开盖板 … 记录'}],
  [a,{...b,via:'query'}],[a,{...b,fact:' ' }],[a,{...b,fact:undefined}],[a,{...b,condition:undefined}],[a,{...b,condition:'a'.repeat(281)}],
  [a,{...b,fact:'正在工作。'}],[{...a,via:'situation',fact:'运转中'}, {...b,via:'reason',fact:'运转中'}]])invalid(rows);
for(const diff of [{representation:'summary'},{representation:'unknown'},{changed:true},{unavailable:true},{withheld:true},
  {preview:undefined},{context:'〔已隐藏疑似凭据〕'},{preview:used.preview+' '+used.preview}]){
  const s={...source,entries:[declined,{...used,...diff}]};
  invalid(checks,s);
  assert.equal(read(s,refs),undefined);
  assert.equal(read(s,build([blank,b],s),[blank,b])?.length,2);
}
for(const text of ['〔已隐藏疑似凭据〕','…〔节选〕','\udc00']){
  invalid([{...a,fact:text},b],{...source,entries:[declined,{...used,context:text}]});
}
invalid(withCue,{...source,input:{situation:[{key:'state',value:'运转中'},{key:'motor',value:'运转中'}]}});
assert.equal(read({...source,input:null},refs),undefined);
assert.equal(read({...source,entries:[used,{...declined,disposition:'used'}]},refs),undefined);
for(const corrupt of ['{','{}','null',refs+'x',refs.replace('19','2')])assert.equal(read(source,corrupt),undefined);
assert.equal(readReferences(source,refs,checkSignature([b,blank])),undefined);
const whole={position:19,fit:'applies',via:'context'};
const cue={position:2,fit:'excluded',via:'situation',key:'state'};
const natural={...source,entries:[used,unknown,{...declined,preview:'仅当设备停机时打开盖板'}]};
const refs2=build([whole,cue],natural);
assert(!refs2.includes('state')&&!refs2.includes('设备')&&!refs2.includes('load'));
const full=read(natural,refs2,[cue,whole])!;
assert.equal(full[0].fact,'运转中');
assert.equal(full[0].condition,'仅当设备停机时打开盖板');
assert.equal(full[1].fact,used.context);
assert(full.every(c=>c.whole&&c.alignment==='consistent'));
for(const wrong of [[whole,{...cue,key:'absent'}],[{...whole,key:'state'},cue],[whole,{...cue,key:undefined}],
  [whole,{...cue,fact:'运转中'}],[whole,{...cue,via:'context'}]])invalid(wrong,natural);
invalid([whole,cue]); // cannot point at a stitched preview in whole-field mode
assert.equal(read(source,refs2,[cue,whole]),undefined);
assert.equal(checkHint({input:null,entries:[unknown]}),undefined);
assert.match(checkHint(natural)!,/2=reason[|]context[|]situation, 19=reason/);
assert(!checkHint(natural)!.includes('Fan under load'));
assert.match(checkHint({entries:[{...used,reason:undefined,context:undefined}],input:null})!,/"position":19,"fit":"unknown"/);
console.log('PASS server-selected spans, explicit whole-field references and scoped unknown hints contain no copied evidence');
console.log('PASS cross-position, missing, stale, redacted, stitched, ambiguous, invented and malformed feedback evidence fails closed');

const independent={conditionsOnly:true,entries:withoutChoices(natural.entries),input:natural.input};
const format=feedbackReviewGrammar(independent);
assert(format.includes('row0')&&format.includes('row1')&&!format.includes('row2'));
assert(!format.includes('Fan under load')&&!format.includes('设备停机')&&!format.includes('运转中'));
assert(format.includes('state')&&format.includes('unknown')&&format.includes('excluded')&&format.includes('applies'));
assert.equal(format,feedbackReviewGrammar({...independent,entries:independent.entries.map(e=>({...e,preview:'Other text'}))}));
assert(!feedbackReviewGrammar({...independent,input:null,entries:independent.entries.map(e=>({...e,changed:true}))}).includes('applies'));
for(const bad of [source,{...source,conditionsOnly:true},{...independent,entries:[]},
  {...independent,entries:[independent.entries[0],independent.entries[0]]},
  {...independent,input:{situation:[{key:'api_key=not-real',value:'hidden'}]}}])
  assert.throws(()=>feedbackReviewGrammar(bad),{code:'invalid_input'});
const clipped={...used,preview:'P'.repeat(280)+'…〔节选〕',reason:'R'.repeat(240)+'…〔节选〕'};
const clippedSource={input:null,entries:[clipped,natural.entries[2]]};
const batch=feedbackReviewGrammar({conditionsOnly:true,entries:withoutChoices(clippedSource.entries)});
assert(!batch.split('\n')[1].includes('applies')&&batch.split('\n')[2].includes('applies'));
const unknowns=[blank,{position:2,fit:'unknown'}];
assert.equal(read(clippedSource,build(unknowns,clippedSource),unknowns)?.[1].gap,'excerpt');
const escaped=feedbackReviewGrammar({...independent,input:{situation:[{key:'a"\nb\\c\u2028d',value:'value'}]}});
assert.equal(escaped.trim().split('\n').length,3);
assert(!escaped.includes('\u2028')&&!escaped.includes('value'));
console.log('PASS opt-in GBNF constrains current field references, allows either judgment or uncertainty and isolates untrusted key syntax');

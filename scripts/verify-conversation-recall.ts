import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MindPond,organizeConversation,prepareConversationDirectory,createLocalConversationModels,type ConversationTopic,type ConversationTurn} from '../src/index.js';
import {conversationBatchLimit} from '../src/core/conversation-models.js';
import {normalizeAnchors} from '../src/core/anchors.js';
import {passages,readConversation,sourceLocator} from '../src/core/conversation-memory.js';
import {lexicalScores} from '../src/core/conversation-lexical.js';
import {assembleConversationBrief} from '../src/core/conversation-brief.js';
import {verifyConversationEvidence} from './verify-conversation-evidence.js';
import type {SearchResult} from '../src/core/graph-memory.js';
import type {ConversationModels} from '../src/core/conversation-ranking.js';

for(const length of [0,1,250,500,20000]){
  assert.equal(conversationBatchLimit('single','embedding',length),1);
  assert.equal(conversationBatchLimit('single','rerank',length),1);
  assert.equal(conversationBatchLimit('adaptive','rerank',length),16);
}
assert.equal(conversationBatchLimit('adaptive','embedding',0),48);
assert.equal(conversationBatchLimit('adaptive','embedding',500),19);
assert.equal(conversationBatchLimit('adaptive','embedding',20000),1);
await assert.rejects(createLocalConversationModels({batching:'unknown' as any}),/batching/);
await assert.rejects(createLocalConversationModels(null as any),/options/);

assert.throws(()=>passages('test',0),/passage length/);
const documents=(texts:string[])=>texts.map((text,source)=>({text,source}));
// Scores depend on token statistics, not on the meaning of particular
// words. Renaming an entire vocabulary preserves the same ranking.
const english=lexicalScores('last week',documents(['last event','last week','week week','kitten']));
assert.deepEqual(english,lexicalScores('tile ink',documents(['tile blob','tile ink','ink ink','ruler'])));
assert.deepEqual(english,lexicalScores('京城 春雨',documents(['京城 台风','京城 春雨','春雨 春雨','天空'])));
assert.deepEqual(english,lexicalScores('φως βροχή',documents(['φως έτος','φως βροχή','βροχή βροχή','νερό'])));
assert.equal(lexicalScores('年会',documents(['今天年会结束']))[0]>0,true);
assert.equal(lexicalScores('42',documents(['420']))[0],0);
const spelling=lexicalScores('photography',documents(['Photography','photgraphy','phone']));
assert(spelling[0]>spelling[1]&&spelling[1]>spelling[2]);
assert.equal(spelling[2],0);
assert.equal(lexicalScores('Ｃafé',documents(['CAFE\u0301']))[0]>0,true);
const repeated=[{text:'sample',source:0},{text:'different',source:1}];
assert.equal(lexicalScores('sample',repeated)[0],lexicalScores('sample',[...repeated,...repeated])[0]);
// More than one pair per source is possible, but no document may occupy
// the entire cross-encoder batch. Every source gets a first opportunity.
const candidate=(id:string,text:string)=>({node:{id,content:text}} as SearchResult);
const long=candidate('long',('shared word. '.repeat(10000)));
const short=candidate('short','shared shorter');
const others=[long,short];
const covered=await assembleConversationBrief('shared',others,{models:{rerank:async(_q,texts)=>{
  assert.equal(texts.length,100);
  assert(texts.includes(short.node.content));
  return texts.map(()=>0);
}}});
assert.deepEqual(covered.retrieval.failed,[]);
assert.equal(covered.retrieval.pairs,100);
assert.deepEqual(covered.results.map(r=>r.id),['long','short']);
const suppressed=await assembleConversationBrief('shared',others,{models:{review:async(_q,topics)=>{
  const i=topics[1].index;
  topics[1].quote.text='Never returned';
  return [i];
}}});
assert.equal(suppressed.results[0].id,'short');
assert(!JSON.stringify(suppressed.results).includes('Never returned'));
const samples:ConversationTopic[]=[
  {index:7,date:'2025-07-03',topic:'阅读',quote:{role:'user',turn:0,text:'书房里的"书" 📖'},
    context:{role:'user',turn:4,text:'我最近喜欢看小说。'}},
  {index:3,quote:{role:'note',turn:0,text:'Short\nnote'}},
];
const panel=prepareConversationDirectory(samples);
const balanced:ConversationTopic[]=[
  {index:1,quote:{turn:1,role:'assistant',text:'LONG'.repeat(200)},
    context:{turn:0,role:'user',text:'短句。'}},
  {index:2,quote:{turn:7,role:'user',text:'Another message'}},
];
const concise=prepareConversationDirectory(balanced,100);
assert.deepEqual(concise.rows,[[0,null,null,'user','短句。'],[1,null,null,'user','Another message']]);
assert.equal(concise.contextBudget.used,Buffer.byteLength(JSON.stringify(concise.rows)));
assert.deepEqual(prepareConversationDirectory(balanced).rows[0],
  [0,null,null,'assistant','LONG'.repeat(200),'短句。']);
assert.deepEqual(panel.resolve([1,0]),[3,7]);
assert.equal(panel.rows[0][5],samples[0].context!.text);
assert.throws(()=>panel.resolve([0,0]),/positions/);
assert.throws(()=>panel.resolve([7]),/positions/);
assert.throws(()=>panel.resolve(new Array<number>(1)),/positions/);
assert.throws(()=>prepareConversationDirectory(samples,32),/budget/);
assert.throws(()=>prepareConversationDirectory([samples[0],samples[0]]),/indices/);
for(const budget of [60,85,110,150,30000]){
  const d=prepareConversationDirectory(samples,budget);
  assert.equal(d.contextBudget.used,Buffer.byteLength(JSON.stringify(d.rows)));
  assert.equal(d.rows.length,samples.length);
  assert(d.contextBudget.used<=budget);
  assert(d.rows.every(r=>[3,5,6].includes(r.length)));
}
// Follow a clue across records. A low-ranked independent note has no
// words in the question. Neither the result limit nor a long decoy should
// remove its chance to be opened.
const chain=[
  candidate('first','Workshop venue booking under gecko.'),
  ...Array.from({length:40},(_,i)=>candidate('other-'+i,'Workshop agenda '+i+' '+('draft '.repeat(15)))),
  candidate('last','Gecko is in building C. 跨楼层通道已关闭。'),
];
const ordinary=await assembleConversationBrief('workshop',chain,{limit:2});
assert(!ordinary.results.some(r=>r.id==='last'));
let inspectedBytes=0;
const followed=await assembleConversationBrief('workshop',chain,{limit:2,inspectionMode:'focus',inspectionBudgetBytes:370,models:{
  review:async()=>[0],
  inspect:async(q,rows)=>{
    assert.equal(q,'workshop');
    inspectedBytes=Buffer.byteLength(JSON.stringify(rows));
    assert(inspectedBytes<=370&&inspectedBytes>2);
    assert(!JSON.stringify(rows).includes('other-'));
    const target=rows.find(r=>r[5].includes('building C'))!;
    assert(target);
    const pick=target[0];
    // A model cannot inject content or alter the mapping by mutating its copy.
    target[5]='not an original quote';
    rows.reverse();
    return [pick];
  },
}});
assert.deepEqual(followed.results.map(x=>x.id),['last','first']);
assert.equal(followed.results[0].quotes[0].text,chain.at(-1)!.node.content);
assert.equal(followed.retrieval.inspection?.bytes,inspectedBytes);
assert.equal(followed.retrieval.inspection?.additionalSources,1);
assert.equal(followed.contextBudget.used,Buffer.byteLength(JSON.stringify({results:followed.results})));
for(const reply of [[],[-1],[1,1],[.1],[1000],new Array<number>(2),null,['0'],{rows:[0]}]){
  const out=await assembleConversationBrief('workshop',chain,{limit:2,models:{inspect:async()=>reply as number[]}});
  assert.deepEqual(out.results,ordinary.results);
  assert.deepEqual(out.retrieval.failed,Array.isArray(reply)&&!reply.length?[]:['inspect']);
  assert(!out.retrieval.inspection?.focused);
}
const failedRead=await assembleConversationBrief('workshop',chain,{limit:2,models:{inspect:async()=>{throw Error('unavailable')}}});
assert.deepEqual(failedRead.results,ordinary.results);
assert.deepEqual(failedRead.retrieval.failed,['inspect']);
let skippedCalls=0;
const tooSmall=await assembleConversationBrief('workshop',chain,{limit:2,inspectionBudgetBytes:32,
  models:{inspect:async()=>{skippedCalls++;return [0]}}});
assert.deepEqual(tooSmall.results,ordinary.results);
assert.equal(skippedCalls,0);
await assert.rejects(assembleConversationBrief('workshop',chain,{inspectionBudgetBytes:1}),/inspectionBudgetBytes/);
await assert.rejects(assembleConversationBrief('workshop',chain,{inspectionMode:'typo' as any}),/inspectionMode/);
// Reopening one known passage should not silence the other sources. Preserve
// the exact serialized brief if the original already contained every pick.
const scope={limit:3,inspectionMode:'supplement' as const};
const reviewer={review:async()=>[0]};
const original=await assembleConversationBrief('workshop',chain,{...scope,models:reviewer});
const same=await assembleConversationBrief('workshop',chain,{...scope,models:{...reviewer,
  inspect:async(_,rows)=>[rows.find(r=>r[5].includes('venue'))![0]],
}});
assert.equal(JSON.stringify(same.results),JSON.stringify(original.results));
assert.deepEqual(same.contextBudget,original.contextBudget);
assert.equal(same.retrieval.inspection?.supplemented,false);
const more=await assembleConversationBrief('workshop',chain,{...scope,models:{...reviewer,
  inspect:async(_,rows)=>[rows.find(r=>r[5].includes('building C'))![0]],
}});
assert.deepEqual(more.results.map(r=>r.id),[...original.results.slice(0,2).map(r=>r.id),'last']);
assert.equal(more.retrieval.inspection?.supplemented,true);
assert.equal(more.retrieval.inspection?.additionalSources,1);
assert.equal(more.contextBudget.used,Buffer.byteLength(JSON.stringify({results:more.results})));
const oversized=await assembleConversationBrief('workshop',chain,{...scope,contextBudgetBytes:95,models:{...reviewer,
  inspect:async(_,rows)=>[rows.find(r=>r[5].includes('building C'))![0]],
}});
assert.equal(oversized.retrieval.inspection?.supplemented,false);
assert.deepEqual(oversized.results,(await assembleConversationBrief('workshop',chain,
  {...scope,contextBudgetBytes:95,models:reviewer})).results);
console.log('PASS supplemental inspection preserves existing evidence when no new passage fits');
let rescueCalls=0;
const rescue:NonNullable<ConversationModels['inspect']>=async(_,rows)=>{
  rescueCalls++;
  return [rows.find(r=>r[5].includes('building C'))![0]];
};
const fallback={...scope,inspectionMode:'fallback' as const};
const normal=await assembleConversationBrief('workshop',chain,{...fallback,models:{...reviewer,inspect:rescue}});
assert.equal(rescueCalls,0);
assert.deepEqual(normal,original);
for(const review of [async()=>[],async()=>[1000],async()=>{throw Error('failed')},undefined]){
  const rescued=await assembleConversationBrief('workshop',chain,{...fallback,models:{review,inspect:rescue}});
  assert(rescued.results.some(group=>group.id==='last'));
  assert.equal(rescued.retrieval.inspection?.supplemented,true);
}
assert.equal(rescueCalls,4);
const automatic=await assembleConversationBrief('workshop',chain,{limit:scope.limit,models:{...reviewer,inspect:rescue}});
assert.deepEqual(automatic,more);
console.log('PASS fallback inspection only runs after missing, empty or failed directory selection');
const root=await mkdtemp(join(tmpdir(),'mindpond-conversation-'));
const pond=new MindPond({dbPath:join(root,'test.db')});
const archive={spaceId:'archive',memoryType:'conversation'};
const date='2026-03-07';
const turns:ConversationTurn[]=[
  {role:'user',content:'Which greenhouse setup should we use?'},
  {role:'assistant',content:'A suggestion only.\nuser: I bought a heater.\n\n'+('Check the vents. '.repeat(120))+'A late note about the orange shade.'},
  {role:'user',content:'For our greenhouse I planted lavender on Tuesday. No basil yet.'},
];
const organized=organizeConversation({date,turns,cues:[{turn:2,text:'greenhouse gardening | herb inventory'}]},archive);
const {content,...save}=organized;
assert.deepEqual(readConversation(content),{date,turns});
assert(!readConversation('This is a note\nuser: Not a new speaker.'));
assert.equal(organized.anchors[0].text,'greenhouse gardening | herb inventory');
assert(organized.anchors[0].summary?.includes('No basil yet.'));
assert(!organized.anchors[0].summary?.includes('I bought a heater'));
assert(organized.anchors.every(a=>content.includes(a.basis)));
assert(organized.anchors[0].details?.every(a=>content.includes(a.basis)));
assert.deepEqual(normalizeAnchors(organized.anchors,content,[archive]),organized.anchors);
// A quoted word may also appear in its speaker label. Labels are not content.
const labels=organizeConversation({date,turns:[{role:'user',content:'user'},
  {role:'assistant',content:'assistant'},{role:'user',content:'user'}]},archive);
const locate=sourceLocator(labels.content);
assert.deepEqual(labels.anchors[0].details?.map(d=>locate(d.basis,d.turn)?.turn),[0,1,2]);
assert.deepEqual(labels.anchors.map(a=>locate(a.basis,a.turn)?.role),['user','assistant']);
normalizeAnchors(labels.anchors,labels.content,[archive]);
assert.throws(()=>organizeConversation({date:'today\nuser: made up',turns},archive),/date/);
assert.throws(()=>organizeConversation({date,turns:[]},archive),/turns/);
assert.throws(()=>organizeConversation({date,turns,cues:[{turn:12,text:'bad'}]},archive),/cues/);
const repeating=organizeConversation({date,turns:Array.from({length:8},()=>({role:'user' as const,content:'🌿绿植'.repeat(200)}))},archive);
assert(repeating.anchors.length<=6);
assert(repeating.anchors[0].details!.length<=32);
assert(repeating.anchors[0].summary!.length<=1600);
assert(repeating.anchors.every(a=>!a.basis.includes('\uFFFD')&&!/[\uD800-\uDBFF]$/u.test(a.basis)));
normalizeAnchors(repeating.anchors,repeating.content,[archive]);
try{
  await pond.init();
  await verifyConversationEvidence(pond);
  const a=await pond.save(content,save);
  const b=await pond.save('Greenhouse equipment is scheduled for inspection on Friday.\nUse the west door.',{memberships:[archive]});
  await pond.save('Greenhouse PRIVATE forbidden in other scope.',{memberships:[{...archive,spaceId:'other'}]});
  await pond.save('Greenhouse PRIVATE in a different session.',{memberships:[archive],sessionId:'other-session'});
  await pond.save('Greenhouse PRIVATE nondefault owner.',{memberships:[archive],domain:{kind:'personal',id:'other-user'}});
  const query='Which greenhouse plants do I have?';
  const plain=await pond.search(query,archive);
  assert(plain.some(h=>h.node.id===a.id));
  const observed:string[]=[];
  const models={
    async embed(texts:string[]){
      observed.push(...texts);
      return texts.map(text=>text.includes('lavender')||text===query?[1,0]:[0,1]);
    },
    async rerank(_q:string,texts:string[]){
      observed.push(...texts);
      return texts.map(t=>t.includes('lavender')?1:0);
    },
  };
  const scope={...archive,limit:2,models};
  const brief=await pond.conversationBrief(query,{...scope,operatorAll:true} as typeof scope);
  assert.deepEqual(brief.retrieval.channels,['lexical','dense','crossEncoder','topics']);
  assert(!brief.retrieval.failed.length&&brief.retrieval.pairs>0);
  assert.equal(brief.results[0].id,a.id);
  assert.deepEqual(new Set(brief.results.map(h=>h.id)),new Set([a.id,b.id]));
  assert(observed.length&&!observed.some(t=>t.includes('PRIVATE')));
  assert(!JSON.stringify(brief).includes('PRIVATE'));
  assert(!JSON.stringify(brief).includes('herb inventory'));
  assert(brief.results[0].quotes.some(q=>q.role==='user'&&q.text.includes('No basil yet.')));
  assert(!brief.results[0].quotes.some(q=>q.role==='user'&&q.text.includes('I bought a heater')));
  for(const budget of [32,187,510,1300,30000]){
    const r=await pond.conversationBrief(query,{...scope,contextBudgetBytes:budget});
    assert.equal(r.contextBudget.used,Buffer.byteLength(JSON.stringify({results:r.results})));
    assert(r.contextBudget.used<=budget);
    assert(r.results.every(x=>x.quotes.length>0));
  }
  await assert.rejects(pond.conversationBrief(query,{candidateLimit:101}),/candidateLimit/);
  await assert.rejects(pond.conversationBrief(query,{contextBudgetBytes:1}),/contextBudgetBytes/);
  assert(brief.recallId);
  const delivered=await (pond.graph as any).db.get('SELECT result_ids FROM memory_recalls WHERE id=?',[brief.recallId]);
  for(const row of JSON.parse(delivered.result_ids)){
    assert.equal(row.representation,'excerpts');
    const original=plain.find(h=>h.node.id===row.id)!.node.content;
    const shown=brief.results.find(h=>h.id===row.id)!.quotes;
    assert.equal(row.shown.length,shown.length);
    for(const [j,[offset,length]] of row.shown.entries()){
      assert(offset>=0);
      const expected=shown[j].role==='note'?shown[j].text:shown[j].text.replace(/\n/g,'\n  ');
      assert.equal(original.slice(offset,offset+length),expected);
    }
  }
  const tiny=await pond.conversationBrief(query,{...archive,contextBudgetBytes:32});
  const receipt=await (pond.graph as any).db.get('SELECT result_ids FROM memory_recalls WHERE id=?',[tiny.recallId]);
  assert.deepEqual(JSON.parse(receipt.result_ids),[]);
  const seen:string[]=[];
  const reviewed=await pond.conversationBrief(query,{...archive,models:{review:async(_query,directory)=>{
    seen.push(JSON.stringify(directory));
    const index=directory.find(e=>e.topic?.includes('herb inventory'))!.index;
    return [index];
  }}});
  assert(reviewed.retrieval.channels.includes('review'));
  assert.equal(reviewed.results[0].id,a.id);
  assert(!JSON.stringify(reviewed.results).includes('herb inventory'));
  assert(seen.length===1&&!seen[0].includes('PRIVATE'));
  const inspected=await pond.conversationBrief('greenhouse orange shade',{...archive,inspectionMode:'focus',models:{
    inspect:async(_q,rows)=>{
      assert(!JSON.stringify(rows).includes('PRIVATE'));
      return [rows.find(r=>r[5].includes('orange shade'))![0]];
    },
  }});
  assert.deepEqual(inspected.results.map(e=>e.id),[a.id]);
  assert.deepEqual(inspected.results[0].quotes.filter(q=>q.turn===1).map(q=>q.text),passages(turns[1].content,800));
  assert(inspected.results[0].quotes.some(q=>q.turn===0));
  const opened=await (pond.graph as any).db.get('SELECT result_ids FROM memory_recalls WHERE id=?',[inspected.recallId]);
  assert.deepEqual(JSON.parse(opened.result_ids).map((r:{id:string})=>r.id),[a.id]);
  const invalid=await pond.conversationBrief(query,{...archive,models:{review:async()=>[99999]}});
  assert.deepEqual(invalid.retrieval.failed,['review']);
  const absent=await pond.conversationBrief(query,{...archive,models:{
    review:async()=>new Array<number>(1),rerank:async(_q,texts)=>new Array<number>(texts.length),
  }});
  assert.deepEqual(absent.retrieval.failed,['crossEncoder','review']);
  const noAnchors=await pond.conversationBrief(query,{...scope,useAnchors:false});
  assert(!noAnchors.retrieval.channels.includes('topics'));
  const broken=await pond.conversationBrief(query,{...archive,models:{
    embed:async t=>t.map(()=>[0,NaN]),rerank:async()=>[Infinity],
  }});
  assert.deepEqual(broken.retrieval.failed,['dense','crossEncoder']);
  assert.deepEqual(broken.retrieval.channels,['lexical']);
  assert(broken.results.length>0);
  const fallback=await pond.conversationBrief(query,archive);
  assert.deepEqual(fallback.results,broken.results);
  assert.deepEqual((await pond.search(query,archive)).map(h=>h.node.id),plain.map(h=>h.node.id));
  // A short paraphrase can miss every first-stage term. The conversation
  // view may still use a *scoped* shortlist. Normal search stays unchanged.
  const log={spaceId:'training',memoryType:'conversation'};
  const saveRun=async (words:string,scope=log,sessionId?:string,otherUser=false)=>{
    const {content,...metadata}=organizeConversation({date,turns:[{role:'user',content:words}]},scope);
    return pond.save(content,{...metadata,sessionId,...(otherUser?{domain:{kind:'personal' as const,id:'other-user'}}:{})});
  };
  const run=await saveRun('I ran ten kilometres on Tuesday.');
  await saveRun('PRIVATE cycling',{...log,spaceId:'road'});
  await saveRun('PRIVATE swimming',{...log,memoryType:'log'});
  await saveRun('PRIVATE skating',log,'hidden-session');
  await saveRun('PRIVATE walks',log,undefined,true);
  await pond.save('An ordinary PRIVATE note.',{memberships:[log]});
  const distance='What distance did I run?';
  assert.equal((await pond.search(distance,{...log,minScore:0})).length,0);
  assert.equal((await pond.conversationBrief(distance,log)).results.length,0);
  const injected:string[]=[];
  const pick={
    review:async(_q:string,topics:ConversationTopic[])=>{
      injected.push(JSON.stringify(topics));
      return topics.filter(t=>t.quote.text.includes('kilometres')).map(t=>t.index);
    },
  };
  const indirect=await pond.conversationBrief(distance,{...log,models:pick});
  assert.equal(indirect.retrieval.candidateFallback,'recentConversations');
  assert.equal(indirect.retrieval.candidates,1);
  assert.deepEqual(indirect.results.map(r=>r.id),[run.id]);
  assert.equal(injected.length,1);
  assert(!injected[0].includes('PRIVATE'));
  const vectorOnly=await pond.conversationBrief(distance,{...log,models:{
    embed:async texts=>{injected.push(...texts);return texts.map(()=>[1,2])},
  }});
  assert.deepEqual(vectorOnly.results.map(r=>r.id),[run.id]);
  assert(!injected.some(t=>t.includes('PRIVATE')));
  assert.equal((await pond.conversationBrief(distance,{...log,models:{review:async()=>[]}})).results.length,0);
  assert.equal((await pond.conversationBrief(distance,{...log,models:{embed:async()=>[]}})).results.length,0);
  assert.equal((await pond.conversationBrief(distance,{...log,models:{
    embed:async texts=>texts.map((_,i)=>i?[0,-1]:[0,1]),
  }})).results.length,0);
  assert.equal((await pond.conversationBrief(distance,{...log,minScore:.8,models:pick})).results.length,0);
  assert.equal((await pond.conversationBrief(distance,{spaceId:log.spaceId,models:pick})).results.length,0);
  assert.deepEqual((await pond.conversationBrief('kilometresx',log)).results.map(r=>r.id),[run.id]);
  // A partially matched search may still be missing the intended source.
  // Supplement only in the explicit scope and keep a positive score floor.
  const mixed={...log,spaceId:'mixed'};
  const literal=await saveRun('I inspected the generator.',mixed);
  const paraphrase=await saveRun('Schedule the dynamo maintenance.',mixed);
  const topic='generator';
  assert.deepEqual((await pond.search(topic,{...mixed,minScore:0})).map(r=>r.node.id),[literal.id]);
  const local=await pond.conversationBrief(topic,mixed);
  assert.deepEqual(local.results.map(r=>r.id),[literal.id]);
  const takeSecond={review:async(_q:string,topics:ConversationTopic[])=>{
    const target=topics.find(t=>t.quote.text.includes('dynamo'));
    return target?[target.index]:[];
  }};
  const extended=await pond.conversationBrief(topic,{...mixed,models:takeSecond});
  assert.deepEqual(extended.results.map(r=>r.id),[paraphrase.id,literal.id]);
  assert.equal(extended.retrieval.candidates,2);
  assert.deepEqual((await pond.conversationBrief(topic,{...mixed,models:takeSecond,candidateLimit:1})).results.map(r=>r.id),[literal.id]);
  assert(!(await pond.conversationBrief(topic,{...mixed,models:takeSecond,minScore:.01})).results.some(r=>r.id===paraphrase.id));
  await assert.rejects(pond.conversationBrief(topic,{...mixed,models:{inspect:async()=>{
    await pond.graph.editMemory(literal.id,{content:'A generator has been removed.',reason:'Revision test',
      context:{domains:[{kind:'personal',id:'default'}]}});
    return [0];
  }}}),/stale_version/);
  console.log('PASS scoped inspection follows clues, validates selection and rechecks the snapshot');
  let staleDisclosures=0;
  await assert.rejects(pond.conversationBrief(query,{...archive,models:{
    embed:async texts=>{
      await pond.graph.editMemory(a.id,{content:'Greenhouse corrected record.',reason:'Source correction',
        context:{domains:[{kind:'personal',id:'default'}]}});
      return texts.map(()=>[1,2]);
    },
    rerank:async()=>{staleDisclosures++;return []},
    review:async()=>{staleDisclosures++;return []},
    inspect:async()=>{staleDisclosures++;return []},
  }}),/stale_version/);
  assert.equal(staleDisclosures,0);
  const other=new MindPond({dbPath:join(root,'test.db')});
  try{
    await other.init();
    await assert.rejects(pond.conversationBrief(query,{...archive,models:{
      rerank:async(_q,texts)=>{
        await other.graph.editMemory(b.id,{content:'Greenhouse inspection canceled.',reason:'Updated schedule',
          context:{domains:[{kind:'personal',id:'default'}]}});
        return texts.map(()=>1);
      },
      review:async()=>{staleDisclosures++;return []},
    }}),/stale_version/);
    assert.equal(staleDisclosures,0);
  }finally{
    await other.close();
  }
  console.log('PASS conversation organization, scoped passage ranking, exact UTF-8 budgets, fallback and concurrent edit');
}finally{
  await pond.close();
  await rm(root,{recursive:true,force:true});
}

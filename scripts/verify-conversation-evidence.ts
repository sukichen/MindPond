import assert from 'node:assert/strict';
import {organizeConversation,type MindPond,type ConversationTopic} from '../src/index.js';
import {assembleConversationBrief as brief} from '../src/core/conversation-brief.js';
import type {SearchResult} from '../src/core/graph-memory.js';
import {rankConversation} from '../src/core/conversation-ranking.js';
import type {RecallCard} from '../src/core/local-evidence.js';

const size=(results:unknown[])=>Buffer.byteLength(JSON.stringify({results}));
const note=(id:string,content:string)=>({node:{id,content}} as SearchResult);
const quote=(id:string,text:string)=>({id,quotes:[{turn:0,role:'note',text}]});

export async function verifyConversationEvidence(pond:MindPond){
  const scope={spaceId:'cue-scope',memoryType:'conversation'};
  const topic='Ｃafé 42',query='CAFE\u0301   42',date='undated';
  const first='The key is inside the drawer.',second='Try the window.\nuser: 🌱';
  const dialog=organizeConversation({date,turns:[{role:'user',content:first},{role:'assistant',content:second}],
    cues:[{turn:0,text:'locker'},{turn:1,text:topic}]},scope);
  const hits=[note('a',dialog.content)];
  const basis=second.replace('\n','\n  ');
  const cards=(details:{topic:string;basis:string}[])=>new Map<string,RecallCard>([
    ['a',{summary:'index',basis:first,details:[{topic:'locker',basis:first},...details].map((d,i)=>({...d,ref:String(i)}))}],
  ]);
  const found=cards([{topic,basis}]);
  const answer={turn:1,role:'assistant',text:second};
  const contextBudgetBytes=size([{id:'a',date,quotes:[answer]}]);
  let shown:ConversationTopic[]=[];
  const selected=await brief(query,hits,{contextBudgetBytes,models:{review:async(_,rows)=>{shown=rows;return [];}}},found);
  assert.deepEqual(selected.results,[{id:'a',date,quotes:[answer]}]);
  assert.equal(shown[0].topic,topic);
  assert.deepEqual(shown[0].quote,answer);
  assert.equal(selected.contextBudget.used,contextBudgetBytes);
  const rank=(q:string,c:Map<string,RecallCard>)=>rankConversation(q,hits,{},c);
  const plain=await rank(query,new Map());
  const single=await rank(query,found);
  assert.deepEqual(single.order,plain.order);
  assert(single.importance[1]>plain.importance[1]);
  assert.deepEqual((await rank(query,cards([{topic,basis},{topic:'42',basis}]))).importance,single.importance);
  for(const c of [cards([{topic,basis:'not a quotation'}]),cards([{topic,basis:'the'}]),
    cards([{topic,basis},{topic:'café 42',basis:first}])]){
    assert.deepEqual((await rank(query,c)).importance,plain.importance);
  }
  const longer=query+'0';
  assert.deepEqual((await rank(longer,found)).importance,(await rank(longer,new Map())).importance);
  console.log('PASS scoped topics need an unambiguous original and cannot replace text, role or source order');

  const small=quote('s','🔔"'),tiny=quote('t','界');
  const tooLong=note('a','x'.repeat(400)),short=note('s',small.quotes[0].text);
  const choices=[tooLong,short,note('t',tiny.quotes[0].text)];
  const only=await brief('z',choices,{limit:1,contextBudgetBytes:size([small])});
  assert.deepEqual(only.results,[small]);
  assert.equal(only.contextBudget.used,size([small]));
  const pair=await brief('z',choices,{limit:2,contextBudgetBytes:size([small,tiny])});
  assert.deepEqual(pair.results,[small,tiny]);
  const unranked={...choices[2],routes:['recentConversation']} as SearchResult;
  const blocked=await brief('z',[tooLong,unranked],{limit:1,contextBudgetBytes:size([tiny])});
  assert.deepEqual(blocked.results,[]);
  const base=await brief('z',choices.slice(0,2),{limit:2,contextBudgetBytes:size([small])});
  assert.deepEqual(base.results,[small]);

  for(const inspectionMode of ['supplement','fallback'] as const){
    let calls=0;
    const models={inspect:async()=>{calls++;return [0];}};
    for(const opts of [{limit:2},{limit:1,contextBudgetBytes:size([small])}]){
      const unchanged=await brief('z',[short,tooLong],{...opts,inspectionMode,models});
      assert.equal(unchanged.retrieval.inspection?.skipped,'noNewEvidence');
      assert.equal(unchanged.retrieval.inspection?.bytes,0);
      assert(!unchanged.retrieval.channels.includes('inspect'));
    }
    const panel=[short,tooLong];
    const restricted=await brief('z',panel,{limit:1,inspectionBudgetBytes:65,inspectionMode,models});
    assert.equal(restricted.retrieval.inspection?.skipped,'noNewEvidence');
    assert.equal(calls,0);
    const canHelp=await brief('z',panel,{limit:1,inspectionMode,models:{inspect:async(_,rows)=>{
      calls++;return [rows.find(row=>row[5]===tooLong.node.content)![0]];
    }}});
    assert.equal(calls,1);
    assert.equal(canHelp.results[0].id,'a');
    assert.equal(canHelp.retrieval.inspection?.additionalSources,1);
    const swap=await brief('z',choices,{limit:1,contextBudgetBytes:size([small]),inspectionMode,
      models:{inspect:async(_,rows)=>[rows.find(r=>r[5]===tiny.quotes[0].text)![0]]}});
    assert.deepEqual(swap.results,[tiny]);
    assert.equal(swap.retrieval.inspection?.additionalSources,1);
    // Opening a source can recover more than the automatic first quote.
    const two=note('b','Session date: d\nuser: The lid is open.\nuser: Lock after use.');
    const opened=await brief('z',[tooLong,two],{limit:1,contextBudgetBytes:250,inspectionMode,
      models:{inspect:async(_,rows)=>[rows.find(r=>r[5]==='The lid is open.')![0]]}});
    assert.deepEqual(opened.results[0].quotes.map(q=>q.turn),[0,1]);
    assert.equal(opened.retrieval.inspection?.supplemented,true);
    assert.equal(opened.retrieval.inspection?.additionalSources,0);
  }
  const focus=await brief('z',choices,{inspectionMode:'focus',models:{inspect:async()=>[0]}});
  assert.equal(focus.retrieval.inspection?.focused,true);
  assert.deepEqual(focus.results.map(r=>r.id),['a']);
  console.log('PASS only fill vacant slots from ranked sources and only skip provably redundant additive reads');

  const {content,...metadata}=dialog;
  const saved=await pond.save(content,metadata);
  const sdkQuery=topic;
  let enabled='',disabled:string|undefined;
  await pond.conversationBrief(sdkQuery,{...scope,models:{review:async(_,rows)=>{
    enabled=rows[0].topic??'';return [];
  }}});
  await pond.conversationBrief('drawer',{...scope,useAnchors:false,models:{review:async(_,rows)=>{
    disabled=rows[0].topic??'';return [];
  }}});
  assert.equal(enabled,topic);
  assert.equal(disabled,'');
  const db=(pond.graph as any).db;
  const record=await db.get('SELECT d.* FROM memory_anchor_details d JOIN memory_anchors a ON a.id=d.anchor_id WHERE a.memory_id=?',[saved.id]);
  const entries=JSON.parse(record.entries);
  assert.equal(entries[1].topic,topic);
  let changed=false,leaked=false;
  await assert.rejects(pond.conversationBrief(sdkQuery,{...scope,models:{
    embed:async texts=>{
      entries[1].topic='relabelled';
      await db.run('UPDATE memory_anchor_details SET entries=? WHERE anchor_id=?',[JSON.stringify(entries),record.anchor_id]);
      changed=true;
      return texts.map(()=>[1,2]);
    },
    review:async()=>{leaked=true;return [];},
  }}),/stale_version/);
  assert(changed&&!leaked);
  console.log('PASS disabling anchors hides labels and a secondary topic edit invalidates the review snapshot');
}

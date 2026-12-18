/** Offline retrieval ablation. No answer model, network download or live database. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';

const {values}=parseArgs({options:{input:{type:'string'},bytes:{type:'string',default:'30000'},help:{type:'boolean'}}});
if(values.help||!values.input){
  console.log('Usage: node scripts/eval-semantic-recall.mjs --input longmemeval_subset.json [--bytes 30000]');
  process.exit(values.help?0:1);
}
const contextBudgetBytes=Number(values.bytes);
assert(Number.isSafeInteger(contextBudgetBytes)&&contextBudgetBytes>=32&&contextBudgetBytes<=2000000);
process.env.MINDPOND_SEMANTIC_BUILD='off';
process.env.MINDPOND_LOG_STDERR='1';
process.env.EMBEDDING_ZH_ENABLED='false';
delete process.env.MINDPOND_EMBEDDING_CONFIG;
delete process.env.MINDPOND_FACTOR_PROJECTION;
const {GraphMemory}=await import('../dist/core/graph-memory.js');
const samples=JSON.parse(await fs.readFile(values.input,'utf8'));
assert(Array.isArray(samples)&&samples.length>0);
for(const sample of samples){
  const gold=sample.answer_session_ids;
  if(!gold?.length||gold.some(id=>!sample.haystack_session_ids.includes(id))){
    console.log(JSON.stringify({question:sample.question_id,skipped:'no labelled evidence in haystack'}));
    continue;
  }
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-recall-'));
  const graph=new GraphMemory('.',{dbPath:path.join(dir,'fixture.db')});
  try{
    await graph.init();
    assert(graph.semanticIndex.enabled,'Local inference runtime required');
    const ids=new Map(),bodies=new Map();
    for(const [i,messages] of sample.haystack_sessions.entries()){
      const text=('Session date: '+sample.haystack_dates[i]+'\n'+messages.map(m=>m.role+': '+m.content).join('\n')).trim();
      const memory=await graph.saveMemory(text,{tags:['longmemeval']});
      ids.set(memory.id,sample.haystack_session_ids[i]);
      bodies.set(memory.id,text);
    }
    async function evaluate(){
      const get=(bytes,cursor)=>graph.taskBrief(sample.question,{limit:10,contextBudgetBytes:bytes,cursor});
      const started=performance.now();
      let page=await get(contextBudgetBytes);
      const ms=Math.round(performance.now()-started);
      assert.equal(page.retrieval.profile.selected,'legacy');
      assert(page.retrieval.channels.some(c=>c.channel==='body-vector'&&c.status==='available'));
      assert(!page.retrieval.channels.some(c=>c.status==='failed'));
      const ranked=await get(2000000);
      assert.equal(ranked.contextBudget.omitted.length,0);
      const top=ranked.results.map(hit=>ids.get(hit.id));
      const ranks=gold.map(id=>top.indexOf(id)+1);
      const seen=new Set();
      let pages=0,oversized=0,firstPage;
      for(;;){
        pages++;
        assert(pages<=40,'cursor did not advance');
        for(const hit of page.results){
          assert.equal(hit.content,bodies.get(hit.id));
          assert(!seen.has(hit.id),'memory repeated on continuation');
          seen.add(hit.id);
        }
        oversized+=page.contextBudget.omitted.length;
        const delivered=gold.every(id=>[...seen].some(key=>ids.get(key)===id));
        if(pages===1)firstPage=delivered;
        if(delivered||!page.nextCursor)return {ranks,all10:ranks.every(Boolean),firstPage,delivered,pages,oversized,ms};
        page=await get(contextBudgetBytes,page.nextCursor);
      }
    }
    const baseline=await evaluate();
    const start=performance.now();
    const built=await graph.semanticIndex.build(ids.size);
    assert.equal(built.failed,0);
    assert.equal(built.completed,ids.size);
    const indexMs=Math.round(performance.now()-start);
    const indexed=await evaluate();
    process.env.MINDPOND_FACTOR_PROJECTION='1';
    const projection=await evaluate();
    delete process.env.MINDPOND_FACTOR_PROJECTION;
    console.log(JSON.stringify({question:sample.question_id,type:sample.question_type,sessions:ids.size,contextBudgetBytes,indexMs,baseline,indexed,projection}));
  }finally{
    await graph.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
}

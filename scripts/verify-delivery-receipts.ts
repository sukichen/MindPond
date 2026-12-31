/** Native MCP reads on the same role. Each receipt identifies one delivery,
 * never an endorsement. A second call with a different label is not a new job. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
const query='Warehouse inspection';
const content=query+'. Check the current manifest before choosing a rack.';
async function run(mode:'basic'|'deep',context=true){
  if(context)delete process.env.MINDPOND_USAGE_CONTEXT;
  else process.env.MINDPOND_USAGE_CONTEXT='off';
  await using f=await testRole();
  const {graph,db,roleId,admin,host}=f;
  const officeId='lab',space='role:'+roleId;
  await graph.roles.configureOffice({id:officeId,title:'Lab',state:'active',expectedRevision:0,
    seats:[{id:'qa',label:'QA',role:'member',roleId}]},admin);
  if(mode==='deep')await graph.taskRecording.configure({mode,expectedRevision:0},admin);
  if(mode==='deep'&&context){
    // Model a pre-expansion database. SQLite keeps old trigger bodies on
    // CREATE IF NOT EXISTS. Verify upgrades, then exercise actual receipts.
    const rules=()=>db.all(`SELECT name,sql FROM sqlite_master WHERE type='trigger'
      AND tbl_name='memory_recall_feedback' AND name LIKE 'knowledge_%' ORDER BY name`);
    const fresh=await rules();
    await db.exec(`DROP TRIGGER IF EXISTS knowledge_recall_experience;
      DROP TRIGGER IF EXISTS knowledge_expansion_experience;
      DROP TRIGGER IF EXISTS knowledge_experience;
      CREATE TRIGGER knowledge_experience AFTER INSERT ON memory_recall_feedback
      WHEN NEW.disposition IN ('used','rejected','unassessed') BEGIN
        INSERT OR IGNORE INTO knowledge_events
          SELECT e.run_id,e.space,e.kind,e.asset,e.revision,e.fingerprint,NEW.disposition,'role_report',e.receipt,NULL,NEW.created_at
          FROM knowledge_events e JOIN task_runs t ON t.id=e.run_id JOIN task_recording_policy p ON p.revision=t.policy_revision
          WHERE e.stage='recalled' AND e.asset=NEW.memory_id AND e.receipt=NEW.recall_id
            AND NEW.host_id='agent:'||t.role_id AND p.mode='deep';
      END;`);
    await graph.knowledge.init();
    await graph.knowledge.init();
    assert.deepEqual(await rules(),fresh,'upgrades retain the same receipt guards as fresh databases');
  }
  const service=createOwnerMemoryServer(graph,{trusted:host});
  const client=new Client({name:'receipt-evidence',version:'1'});
  await using _cleanup={async [Symbol.asyncDispose](){await client.close();await service.close();}};
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(a),client.connect(b)]);
  const call=async(name:string,args:Record<string,unknown>={})=>toolJson(await client.callTool({
    name,arguments:args,_meta:{'ai.opencode/sessionID':'demo'}}),'ok');
  const {id}=await call('memory_save',{content,idempotencyKey:'procedure'});
  const sources=async():Promise<any>=>graph.knowledgeReview.manage({action:'sources',space},admin);
  const effects=async():Promise<any[]>=>mode==='deep'?(await graph.knowledge.run({action:'effects',space,id},admin)).records:[];
  const create=async()=>(await graph.guidedTasks.run({action:'create',officeId,ownerId:roleId,title:query,
    goal:'Identify current rack.',acceptance:'Verify against manifest.',memoryQuery:query,
    instruction:'Check the actual manifest.',key:'create'},admin)).task;
  type Job=Awaited<ReturnType<typeof create>>;
  const act=async(t:Job,action:string,extra:object={})=>(await graph.guidedTasks.run({
    action,taskId:t.id,officeId,key:action,expectedRevision:t.revision,...extra},action==='review'?admin:host)).task;
  const job=await create();
  await call('memory_resume');
  assert.equal((await effects()).length,0,'an offer has no current execution');
  const working=await act(job,'claim');
  const active=await db.get("SELECT id FROM task_runs WHERE uid=? AND state='active'",[job.uid]);
  const reads=[
    ['get',()=>call('memory_get',{nodeId:id})],
    ['expand',()=>call('memory_expand',{nodeId:id})],
    ['batch',()=>call('memory_expand',{items:[{id,mode:'full'}]})],
    ['resume',async()=>(await call('memory_resume')).taskEvidence],
    ['brief',()=>call('memory_brief',{task:query,view:'full'})],
    ['search',()=>call('memory_search',{query,view:'full'})],
  ] as const;
  let n=0;
  for(const [path,read] of reads){
    if(!context&&(path==='brief'||path==='search'))continue;
    const page=await read(),item=page.results?.find((r:any)=>r.id===id)??page;
    const {recallId}=page;
    assert(item.id===id&&item.content===content,path);
    if(!context&&path!=='resume'){
      assert(!recallId,'explicit expansion tracking remains disabled');
      continue;
    }
    assert(recallId,path);
    const linked=async()=>(await effects()).filter(e=>e.recallId===recallId);
    const expected=mode==='deep'&&context;
    const exposures=await linked();
    assert.equal(exposures.length,Number(expected),path);
    if(expected){
      assert.equal(exposures[0].version,item.updatedAt);
      assert.equal(exposures[0].runId,active.id);
      assert.equal(exposures[0].uid,job.uid);
      assert.equal(exposures[0].stage,['brief','search','resume'].includes(path)?'recalled':'expanded');
    }
    const report={recallId,reportId:path,task:'Task label '+path,outcome:'completed',
      observations:[{memoryId:id,disposition:'used',reason:'Checked the manifest.'}]};
    const saved=await call('memory_use_report',report);
    assert.deepEqual(await call('memory_use_report',report),saved);
    assert.equal(saved.feedback.recorded,1);
    assert.equal((await linked()).filter(e=>e.stage==='used').length,Number(expected));
    n++;
  }
  if(mode==='deep'&&context)assert.equal((await effects()).length,2*n);
  if(!context){
    const old=await effects();
    assert.equal(old.filter(e=>e.recallId).length,0);
    assert.deepEqual(old.map(e=>e.stage),['expanded'],'preserve only the unlinked get event');
  }
  const submitted=await act(working,'submit',{note:'Checked against current list.'});
  const source='memory:'+id;
  const before=await sources();
  if(mode==='deep'&&context)assert.equal(before.sources.find((s:any)=>s.id===source).signal.positive,0);
  await act(submitted,'review',{verdict:'accept',note:'Checked independently.'});
  const after=await sources();
  const attribution=after.positiveBasis[source];
  assert.deepEqual(attribution,{delivered:Number(mode==='deep'&&context),
    reported:Number(mode==='basic'&&context),labels:context?0:n});
  if(mode==='deep'&&context){
    const events=(await effects()).filter(e=>e.stage==='used');
    assert.equal(events.length,n);
    assert(events.every(e=>e.deliveryVerdict==='accept'&&e.runId===active.id));
    assert.equal(new Set(events.map(e=>e.recallId)).size,n);
  }
}
const original=process.env.MINDPOND_USAGE_CONTEXT;
try{
  await run('deep',false);
  await run('basic');
  await run('deep');
  console.log('PASS receipts — six paths, offered work, replays, one acceptance and unlinked self-reports');
}finally{
  if(original===undefined)delete process.env.MINDPOND_USAGE_CONTEXT;
  else process.env.MINDPOND_USAGE_CONTEXT=original;
}

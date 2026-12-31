import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

{
  await using fixture=await testRole();
  const {graph,admin,roleId,db}=fixture;
  const service=createOwnerMemoryServer(graph),client=new Client({name:'review-focus',version:'1'});
  const [serverSide,clientSide]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(serverSide),client.connect(clientSide)]);
  await using _cleanup={async [Symbol.asyncDispose](){await client.close();await service.server.close();}};
  const call=async(name:string,args:Record<string,unknown>,expect:'ok'|'error'='ok')=>
    toolJson(await client.callTool({name,arguments:args,_meta:{'ai.opencode/sessionID':'demo'}}),expect);
  const book=(args:Record<string,unknown>)=>call('memory_action',{tool:'memory_knowledge',arguments:args});
  const review=(action:string,args:object={}):Promise<any>=>graph.knowledgeReview.manage({action,...args},admin);
  const usage=(action:string,args:object={}):Promise<any>=>graph.manageUsage({action,...args},admin);
  const list=(filter='focus',args:object={})=>usage('list',{filter,limit:50,...args});
  const cue='火车站换乘手册';
  const memory=await call('memory_save',{content:cue+'仅在主通道开放时允许从北侧换乘。',idempotencyKey:'rule-of-thumb'});
  const originalStamp=(await db.get('SELECT updated_at FROM nodes WHERE id=?',[memory.id])).updated_at;
  const read=()=>call('memory_search',{query:cue,view:'full',situation:[{key:'constraint',value:'北侧通道检修'}]});
  const issue=(item:string,reportId:string,recallId:string,extra:object={})=>({
    reportId,recallId,task:'核对换乘路径 '+item,outcome:'completed',
    observations:[{memoryId:memory.id,reason:'本次不从北侧通行',context:'北侧通道检修',disposition:'rejected',...extra}]});
  let seq=0;
  const send=async(extra:object={},label='现场')=>{
    const {recallId}=await read();
    const data=issue(label,'check-'+(++seq),recallId,extra);
    const saved=await call('memory_use_report',data);
    assert.deepEqual(await call('memory_use_report',data),saved);
    return {recallId,saved};
  };
  const action=(prerequisites:string)=>({action:'从北侧通行',prerequisites});
  const original=await send({actionCheck:action('unmet')});
  assert.equal(original.saved.signals.length,0);
  const skipped=await send({actionCheck:action('unknown'),disposition:'unassessed'});
  const applied=await send({actionCheck:action('met'),disposition:'used',reason:'按手册核对开放状态'});
  for(const [r,fit] of [[original,'excluded'],[skipped,'unknown'],[applied,'applies']] as const){
    const entry=(await usage('detail',{itemId:r.recallId})).entries.find((n:any)=>n.id===memory.id);
    assert.equal(entry.fit,fit);
    assert.equal(entry.checkedAction,'从北侧通行');
  }
  const bad=issue('校验','bad-fit',skipped.recallId,{actionCheck:action('bad')});
  const invalid=await client.callTool({name:'memory_use_report',arguments:bad,_meta:{'ai.opencode/sessionID':'demo'}});
  assert(invalid.isError&&JSON.stringify(invalid.content).includes('actionCheck'));
  assert(!await db.get("SELECT 1 FROM memory_use_reports WHERE id='bad-fit'"));
  for(const name of ['','a'.repeat(97),'两行\n操作','token=demonstration']){
    const invalid=await client.callTool({name:'memory_use_report',arguments:issue('边界','bad-action',skipped.recallId,
      {actionCheck:{action:name,prerequisites:'met'}}),_meta:{'ai.opencode/sessionID':'demo'}});
    assert(invalid.isError);
    assert(!await db.get("SELECT 1 FROM memory_use_reports WHERE recall_id=? AND payload LIKE '%demonstration%'",[skipped.recallId]));
  }
  await send({issue:'incomplete'});
  await send({issue:'missing_anchor'});
  assert.equal((await list()).rows.length,0,'ordinary rejection, use, doubt and other cues do not escalate');
  const older=await send({issue:'outdated'},'先前记录');
  await send({issue:'outdated'});
  const latest=await send({issue:'outdated'},'本次定位');
  const different=await send({issue:'incorrect'});
  const focused=await list();
  assert.deepEqual(focused.rows.map((r:any)=>[r.recallId,r.focusReasons]),[
    [different.recallId,[{position:1,issue:'incorrect',receipts:1}]],
    [latest.recallId,[{position:1,issue:'outdated',receipts:3}]]
  ]);
  assert.equal((await list('suggested')).rows.length,6);
  assert.equal((await list('declined')).rows.length,7);
  assert.equal((await list('focus',{search:'本次定位'})).rows[0].recallId,latest.recallId);
  const page=await list('focus',{limit:1});
  assert(page.before);
  assert.equal((await list('focus',{before:page.before})).rows[0].recallId,latest.recallId);
  assert.equal((await list('recent')).rows.length,seq);
  assert.equal((await review('count')).count,0);
  await usage('resolve',{recallId:latest.recallId,signalId:latest.saved.signals[0].id,status:'reviewed',reason:'按现行手册核对'});
  assert.equal((await list()).rows.length,1);
  assert.equal((await list('suggested')).rows.length,5);
  assert.equal((await usage('detail',{itemId:older.recallId})).signals[0].status,'pending');
  const stored=(await read()).results.find((r:any)=>r.id===memory.id);
  assert.equal(stored.updatedAt,originalStamp);
  await call('memory_update',{nodeId:memory.id,expectedUpdatedAt:stored.updatedAt,reason:'修订说明',content:cue+'新手册指定东侧天桥。'});
  assert.equal((await list()).rows.length,0);
  const after=await send({issue:'incorrect'});
  assert.deepEqual((await list()).rows[0].focusReasons,[{position:1,issue:'incorrect',receipts:1}]);
  const current=await db.get('SELECT content FROM nodes WHERE id=?',[memory.id]);
  await db.run('UPDATE nodes SET content=? WHERE id=?',['其他来源沿用旧时间戳',memory.id]);
  assert.equal((await list()).rows.length,0,'a matching timestamp is not proof of the same revision');
  await db.run('UPDATE nodes SET content=? WHERE id=?',[current.content,memory.id]);
  assert.equal((await list()).rows.length,1);
  const detail=await usage('detail',{itemId:after.recallId});
  assert.equal(detail.events.length,0);
  await db.run('DELETE FROM memory_usage_context WHERE seq=?',[detail.receipt.seq]);
  assert.equal((await list()).rows.length,0);
  console.log('PASS advisory scope: explicit revisions, distinct issues, same-version grouping, pagination, current visibility and no automatic rating or edit');

  await graph.offices.configureProject({id:'rail',title:'换乘地图',members:['host'],enabled:true,expectedRevision:0},admin);
  await graph.roles.configureOffice({id:'routes',title:'线路组',projectId:'rail',state:'active',
    seats:[{roleId,id:'writer',label:'编辑',role:'member'}],expectedRevision:0},admin);
  await graph.knowledge.run({action:'grant',space:'project:rail',roleId,level:'maintain',expectedRevision:0},admin);
  const empty={action:'list',space:'office:routes'};
  assert.match((await book(empty)).coverage,/No published items of any kind/);
  for(const filter of [{afterId:'end'},{kind:'rule'},{query:'absent'},{general:true}])
    assert.equal((await book({...empty,...filter})).coverage,undefined);
  for(let n=0;n<24;n++){
    const space=['office:routes','project:rail','role:'+roleId][n%3];
    const observation={topic:['convention','module','constraint'][n%3],title:'换乘观察 '+n,detail:'晚高峰临时分流。',condition:'实地核查人流后'};
    const row=await book({action:'observe',key:'fact-'+n,space,observation});
    assert(row.recorded&&!row.published&&!row.pendingReview);
  }
  assert.equal((await review('count')).count,0);
  const submitted=await book({action:'propose_profile',base:(await book({action:'profile'})).base,profile:{
    identity:'线路信息编辑',duties:'核对换乘路径，撰写改版建议',boundary:'不批准发布',basis:'编辑工作安排'}});
  for(const space of ['office:routes','project:rail']){
    for(const kind of ['rule','skill','knowledge']){
      const args={action:'save',space,expectedRevision:0,kind,title:kind+' · 站内指引',body:'换乘前核对通道是否开放。',key:space+'-'+kind};
      const first=await book(args);
      assert(first.pendingReview);
      assert.deepEqual(await book(args),first);
      assert.deepEqual(await book({...args,key:args.key+'-another-chat-retry'}),first);
    }
  }
  for(let n=0;n<22;n++)assert((await book({action:'save',space:'project:rail',kind:'case',expectedRevision:0,
    title:'实地记录 '+n,body:'前往换乘点 '+n})).pendingReview);
  const all=await review('list'),priority=await review('list',{priority:true});
  assert.equal((await review('count')).count,29);
  assert.equal(all.reviews.length,20);
  assert.equal(all.nextOffset,20);
  assert.equal(priority.reviews.length,7);
  assert.equal(priority.nextOffset,null);
  assert(priority.reviews.some((r:any)=>r.id===submitted.reviewId));
  assert.deepEqual(all.reviews.slice(0,7),priority.reviews);
  assert.equal((await review('list',{priority:true,space:'project:rail'})).reviews.length,3);
  assert.equal((await review('list',{offset:all.nextOffset})).reviews.length,9);
  assert.equal((await book({action:'list',space:'project:rail'})).assets.length,0);
  console.log('PASS 24 observations add no approval items. 7 important changes precede 22 other pending publications, all 29 withheld');

  const sample={action:'save',space:'project:rail',kind:'skill',expectedRevision:0,title:'延误通知',body:'仅在站内通知。'};
  const a={...sample,key:'dispatch-a'},b={...sample,key:'dispatch-b'};
  const draft=await book(a);
  assert.deepEqual(await book(b),draft);
  assert.deepEqual(await book(sample),draft);
  const other=await book({...sample,body:sample.body+'到站后执行。',key:'dispatch-c'});
  assert.notEqual(other.reviewId,draft.reviewId,'conditions must not be merged');
  const conflict=await call('memory_action',{tool:'memory_knowledge',arguments:{...b,body:'Another action.'}},'error');
  assert.equal(conflict.error.code,'idempotency_conflict');
  const decide=async(id:string,decision:string)=>review('decide',{id,decision,note:'处理意见',
    signature:(await review('detail',{id})).signature});
  await decide(draft.reviewId,'approve');
  assert.equal((await book(a)).state,'approved');
  assert.deepEqual(await book(b),await book(a));
  const change={...sample,id:(await book(a)).id,body:'站内通知并附车次。',expectedRevision:1};
  const [x,y]=await Promise.all(['edit-a','edit-b'].map(key=>book({...change,key})));
  assert.deepEqual(x,y);
  await decide(x.reviewId,'approve');
  assert.equal((await book({...change,key:'edit-b'})).version,2);
  assert(!('reviewedAt' in await book({action:'get',id:change.id,space:sample.space,version:1})));
  assert((await book({action:'get',id:change.id,space:sample.space,version:2})).reviewedAt>0);
  const retry=await book({...sample,key:'dispatch-d'});
  assert.notEqual(retry.reviewId,draft.reviewId);
  assert.deepEqual(await book({...sample,key:'dispatch-e'}),retry);
  await decide(retry.reviewId,'reject');
  assert.equal((await book({...sample,key:'dispatch-e'})).state,'rejected');
  assert.equal((await book(a)).state,'approved');
  const live=await book({action:'list',space:'project:rail'});
  assert.equal(live.assets.length,1);
  assert.equal(live.coverage,undefined);
  assert.equal((await book({action:'list',space:'project:rail',kind:'rule'})).coverage,undefined);
  assert.equal(await db.get('pragma foreign_key_check'),undefined);
  console.log('PASS identical pending publications share one decision. Each retry key remains bound across edits, approvals and rejections');
}

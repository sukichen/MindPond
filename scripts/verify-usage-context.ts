/** Disposable session namespaces, scope, redaction, historical and deletion checks. */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {offerReview} from '../src/core/usage-review.js';
import {GraphMemory} from '../src/core/graph-memory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {toolJson} from './helpers/tool-json.js';
import type {Database} from 'sqlite';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
const dir=await mkdtemp(join(tmpdir(),'mindpond-context-'));
const graph=new GraphMemory('.',{dbPath:join(dir,'fixture.db')});
const service=createOwnerMemoryServer(graph);
const client=new Client({name:'receipt-context',version:'1'});
const manager={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const manage=(input:unknown):Promise<any>=>graph.manageUsage(input,manager);
const detail=(itemId:string)=>manage({action:'detail',itemId});
const session=(recallId:string)=>manage({action:'session',recallId});
const search=(search:string)=>manage({action:'list',search});
const sessionId='chat.same-42';
const configured=process.env.MINDPOND_USAGE_CONTEXT;
try{
  delete process.env.MINDPOND_USAGE_CONTEXT;
  await graph.init();
  const db=(graph as any).db as Database;
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([service.server.connect(a),client.connect(b)]);
  const call=async(query:string,meta:Record<string,string>)=>toolJson(await client.callTool({
    name:'memory_search',arguments:{query},_meta:meta}),'ok');
  const codex={threadId:sessionId},native={'ai.opencode/sessionID':sessionId};
  await graph.saveMessage(sessionId,'Before deployment, check the signed release.','user','msg-old');
  await graph.saveMessage('chat.unrelated','Other private conversation.','user','other');
  const [first,second,third]=await Promise.all([
    call('Codex routing evidence',codex),call('OpenCode routing evidence',native),
    call('An unrelated thread',{threadId:'other'})]);
  const empty=await call('Codex second question',codex);
  assert.equal(empty.results.length,0);
  assert.equal((await detail(first.recallId)).context.sessionSource,'codex');
  assert.equal((await detail(second.recallId)).context.sessionSource,'opencode');
  assert.equal((await detail(third.recallId)).context.sessionId,'other');
  const history=await session(empty.recallId);
  assert.deepEqual(history.timeline.map((x:any)=>x.recallId),[first.recallId]);
  assert.deepEqual(history.scenes,[],'a native chat never opens a same-named logical session');
  // A common title and a common chat must never override recorded identity.
  const setFocus=(r:any,uid?:string,runId?:string)=>db.run(`UPDATE memory_usage_context SET focus=?
    WHERE seq=(SELECT seq FROM memory_usage_items WHERE recall_id=?)`,
    [uid?JSON.stringify({uid,runId,title:'Repeated title'}):null,r.recallId]);
  await setFocus(empty,'task-a','run-a');
  for(const [uid,run,relation] of [['task-a','run-a','same_run'],['task-a','run-b','other_run'],
    ['task-b','run-a','other_task'],['task-a',undefined,'unknown'],[undefined,undefined,'unknown']]){
    await setFocus(first,uid,run);
    assert.equal((await session(empty.recallId)).timeline[0].relation,relation);
  }
  await setFocus(first,'task-a');await setFocus(empty,'task-a');
  assert.equal((await session(empty.recallId)).timeline[0].relation,'same_task');
  await setFocus(first);await setFocus(empty);
  assert.equal((await session(second.recallId)).timeline.length,0);
  assert.equal((await search('routing evidence')).rows.length,2);
  assert.equal((await search('query')).rows.length,0,'field names do not match input searches');
  assert.equal((await search('%')).rows.length,0);
  await assert.rejects(graph.manageUsage({action:'session',recallId:first.recallId},{...manager,operator:false}),{code:'scope_denied'});
  await assert.rejects(graph.manageUsage({action:'session',recallId:first.recallId},{...manager,expiresAt:0}),{code:'scope_denied'});
  await assert.rejects(manage({action:'session',recallId:first.recallId,sessionId:'other'}),{code:'invalid_input'});
  const goal='Audit the signed deployment',query='supported release marker';
  const placement={spaceId:'memory',memoryType:'fact'};
  const summary='This procedure covers version 3.';
  const body='Only version 3 has a supported release marker. '+('Detailed evidence. '.repeat(90));
  const m=await graph.saveMemory(body,{dimensions:['fact'],memberships:[placement],
    anchors:[{...placement,text:query,basis:'Only version 3',summary}]});
  const situation=[{key:'constraint',value:'preserve rollback archive'}];
  const brief=await graph.taskBrief(goal,{query,situation,queries:['alternate-context-term'],sessionId,runId:'local-run-72',hostId:'host-a',...placement});
  assert.equal(brief.results[0].representation,'summary');
  await graph.saveMessage(sessionId,'Later information unavailable when searching.','assistant','msg-after');
  const earlier=await session(brief.recallId);
  assert.equal(earlier.scenes.length,1);assert.match(earlier.scenes[0].text,/Before deployment/);
  assert.equal(earlier.timeline.length,0);
  const denied=await graph.taskBrief(goal,{query,sessionId,domains:[{kind:'personal',id:'default'}]});
  await assert.rejects(session(denied.recallId),{code:'not_found'});
  const d=await detail(brief.recallId);
  assert.equal(d.context.hostId,'host-a');assert.equal(d.context.runId,'local-run-72');
  assert.equal(d.context.input.task,goal);assert.equal(d.context.input.query,query);
  assert.equal(d.context.sessionSource,'session');
  assert.deepEqual(d.context.input.situation,situation);
  const episode=()=>graph.manageEpisodes({action:'receipt',recallId:brief.recallId},manager);
  assert.deepEqual((await episode()).situation,situation);
  const scene=(await search('rollback archive')).rows;
  assert.equal(scene.length,1);assert.equal(scene[0].recallId,brief.recallId);
  assert.deepEqual(scene[0].situation,situation);
  assert.equal(d.entries[0].preview,summary);
  const mark={action:'impact',recallId:brief.recallId,memoryId:m.id,version:d.entries[0].version,
    purpose:'knowledge',value:'helped',expected:0};
  const noted=()=>manage({action:'list',filter:'annotated'});
  assert.deepEqual(d.impacts[0].marks,{});
  assert.equal(Object.keys(d.impactOptions).length,6);
  await assert.rejects(graph.manageUsage(mark,{...manager,operator:false}),{code:'scope_denied'});
  await assert.rejects(manage({...mark,taskId:'made-up'}),{code:'invalid_input'});
  await assert.rejects(manage({...mark,purpose:'work'}),{code:'invalid_input'});
  await assert.rejects(manage({...mark,memoryId:'not-delivered'}),{code:'stale_version'});
  await assert.rejects(manage({...mark,version:mark.version+1}),{code:'stale_version'});
  const saved=await manage(mark);
  assert.deepEqual(await manage(mark),saved);
  assert.deepEqual(saved.marks,{knowledge:'helped'});
  await assert.rejects(manage({...mark,purpose:'history'}),{code:'stale_version'});
  const secondMark={...mark,expected:1,purpose:'environment',value:'problem'};
  const mixed=await manage(secondMark);
  assert.deepEqual(mixed.marks,{knowledge:'helped',environment:'problem'});
  assert.deepEqual((await noted()).rows[0].impact,{helped:['知识复用'],problem:['适应环境']});
  assert.equal((await detail(brief.recallId)).state,'new','a label must not consume a future comparison');
  assert.equal((await detail(brief.recallId)).receipt.used,0);
  const clear={...secondMark,value:'clear',expected:2};
  assert.deepEqual((await manage(clear)).marks,{knowledge:'helped'});
  assert.equal((await manage(clear)).revision,3);
  await assert.rejects(manage(secondMark),{code:'stale_version'});
  assert(!JSON.stringify(d).includes('Detailed evidence.'));
  assert.equal((await search('alternate-context-term')).rows[0].recallId,brief.recallId);
  assert.equal((await search('audit the signed')).rows[0].taskTitle,goal);
  assert.equal((await search('local-run-72')).rows[0].taskId,null);
  const withReport=await graph.taskBrief(goal,{query});
  const feedback={reportId:'receipt-context',task:'A reported release check',outcome:'partial' as const,
    recallId:withReport.recallId,observations:[{memoryId:m.id,disposition:'rejected' as const,
      reason:'Applies to another version',issue:'outdated' as const,context:'Version 4 was deployed.'}]};
  await graph.reportMemoryUse(feedback);
  const declined=await manage({action:'list',filter:'declined'});
  assert.equal(declined.rows.length,1);
  assert.equal(declined.rows[0].example.disposition,'rejected');
  assert.equal(declined.rows[0].example.reason,feedback.observations[0].reason);
  assert.equal((await search('another VERSION')).rows[0].recallId,withReport.recallId);
  await db.run('DELETE FROM memory_usage_context WHERE seq=(SELECT seq FROM memory_usage_items WHERE id=?)',[withReport.recallId]);
  await db.run(`UPDATE memory_recalls SET result_ids=json_remove(result_ids,
    '$[0].representation','$[0].summaryHash','$[0].shown') WHERE id=?`,[withReport.recallId]);
  const old=await detail(withReport.recallId);
  assert.equal(old.entries[0].representation,'unknown');
  assert.equal(old.entries[0].preview,undefined,'a historical summary cannot be replaced by an original');
  assert.equal((await search('another VERSION')).rows.length,0);
  await assert.rejects(manage({...mark,recallId:withReport.recallId}),{code:'stale_version'});
  assert.equal((await manage({action:'list',filter:'declined'})).rows[0].example,undefined);
  assert.equal(old.context.input,null);assert.equal(old.context.tasks[0].task,feedback.task);
  assert.equal(old.entries[0].reason,feedback.observations[0].reason);
  assert.equal(old.entries[0].context,feedback.observations[0].context);
  assert.equal(old.signals[0].context,feedback.observations[0].context);
  assert.equal((await search('reported release')).rows[0].reportedTask,feedback.task);
  const bare=await graph.taskBrief(goal,{query});
  await db.run('UPDATE memory_recalls SET result_ids=json_array(?) WHERE id=?',[m.id,bare.recallId]);
  const original=(await detail(bare.recallId)).entries[0];
  assert.equal(original.id,m.id);
  assert.equal(original.representation,'unknown');assert.equal(original.preview,undefined);
  assert.equal(original.depth,null);assert.equal(original.changed,null);
  await assert.rejects(manage({...mark,recallId:bare.recallId}),{code:'stale_version'});
  const good=await graph.taskBrief(goal,{query,view:'full'});
  await graph.reportMemoryUse({...feedback,reportId:'receipt-good',recallId:good.recallId,
    observations:[{memoryId:m.id,disposition:'used',reason:'Verified',context:'Matched the installed release.'}]});
  const used=await detail(good.recallId);
  assert.equal(used.entries[0].representation,'full');
  assert.match(used.entries[0].preview,/Detailed evidence/);
  assert.equal(used.entries[0].context,'Matched the installed release.');
  assert.equal(used.signals.length,0);
  const token=['very','private','value','991'].join('_');const secret=await graph.taskBrief('authorization: Bearer '+token);
  assert(!JSON.stringify(await detail(secret.recallId)).includes(token));
  assert.equal((await search(token)).rows.length,0);
  const badLabel=await call('A request with an invalid session label',{threadId:['sk',token].join('-')});
  assert.equal((await detail(badLabel.recallId)).context.sessionId,null);
  assert.equal((await search(token)).rows.length,0);
  const sensitive=['sk',token].join('-');
  const edge=await graph.taskBrief('Review task labels',{query,runId:sensitive});
  await graph.reportMemoryUse({...feedback,reportId:'receipt-edge',recallId:edge.recallId,runId:sensitive,
    task:'x'.repeat(141)+' '+sensitive,observations:[{memoryId:m.id,disposition:'used',reason:'Checked the release'}]});
  const edgeRow=(await search('review task labels')).rows[0];
  assert.equal(edgeRow.reportedTask,'〔已隐藏疑似凭据〕','mask the entire report before shortening its label');
  assert.equal((await search(token)).rows.length,0,'hidden task and execution identifiers must not be searchable');
  const otherReport={...feedback,recallId:edge.recallId,runId:sensitive,
    observations:[{memoryId:m.id,disposition:'used' as const,reason:'Checked the release'}]};
  await graph.reportMemoryUse({...otherReport,reportId:'receipt-other',task:'Visible secondary report'});
  await graph.reportMemoryUse({...otherReport,reportId:'receipt-latest',task:'Latest report'});
  const byEarlierTask=(await search('secondary report')).rows;
  assert.equal(byEarlierTask.length,1);
  assert.equal(byEarlierTask[0].reportedTask,'Latest report');
  assert(!JSON.stringify(byEarlierTask).includes(token));
  const maskedHost='password=hidden routing evidence';
  const redact=await graph.taskBrief('Check suppressed reasons',{query,view:'full'});
  await graph.reportMemoryUse({...feedback,reportId:'receipt-redact',recallId:redact.recallId,
    observations:[{memoryId:m.id,disposition:'rejected',reason:maskedHost}]});
  assert(!JSON.stringify(await detail(redact.recallId)).includes(maskedHost));
  await graph.taskBrief('Check host label',{query,hostId:maskedHost});
  await graph.taskBrief('Check run label',{query,runId:maskedHost});
  const paged={action:'list',search:'routing evidence',limit:1};
  const pageOne=await manage(paged);
  assert(pageOne.before);
  const pageTwo=await manage({...paged,before:pageOne.before});
  assert.deepEqual([pageOne.rows[0].recallId,pageTwo.rows[0].recallId].sort(),[first.recallId,second.recallId].sort());
  assert.equal(pageTwo.before,undefined,'masked matches do not affect pagination');
  assert(!JSON.stringify([pageOne,pageTwo]).includes(maskedHost));
  // More than a scan batch of hidden matches must not affect the visible
  // page or its cursor, even when results arrive from different columns.
  const recent=await call('routing evidence across many pages',codex);
  await db.exec(`CREATE TEMP TABLE hidden_labels AS WITH RECURSIVE numbers(i) AS (
      VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<264)
    SELECT printf('00000000-0000-4000-8000-%012d',i) id FROM numbers;`);
  await db.run(`INSERT INTO memory_recalls(id,query_hash,result_ids,host_id,created_at)
    SELECT id,'masked','[]',?,? FROM hidden_labels`,[maskedHost,Date.now()]);
  await db.run(`INSERT INTO memory_usage_items(id,recall_id,scope_hash,channel,continuation,build_id)
    SELECT id,id,'masked','brief',0,'fixture' FROM hidden_labels`);
  const checked=await manage({...paged,limit:2});
  assert.deepEqual(checked.rows.map((row:any)=>row.recallId),[recent.recallId,pageOne.rows[0].recallId]);
  assert.equal(checked.before,pageOne.before);
  assert.equal((await manage({...paged,before:checked.before})).before,undefined);
  assert.equal((await search('password=hidden')).rows.length,0);
  await db.exec('DELETE FROM memory_recalls WHERE id IN (SELECT id FROM hidden_labels); DROP TABLE hidden_labels;');
  process.env.MINDPOND_USAGE_CONTEXT='off';
  const hidden=await call('Entry not recorded',codex);
  assert.equal((await detail(hidden.recallId)).context.input,null);
  await assert.rejects(session(hidden.recallId),{code:'not_found'});
  delete process.env.MINDPOND_USAGE_CONTEXT;
  await graph.setSessionState(sessionId,'closed');
  await assert.rejects(session(brief.recallId),{code:'not_found'});
  assert.equal((await detail(brief.recallId)).context.input,null);
  assert.equal((await noted()).rows.length,0);
  assert.equal((await detail(brief.recallId)).impacts,undefined);
  await assert.rejects(manage({...mark,expected:3,value:'clear'}),{code:'stale_version'});
  assert.equal((await search('rollback archive')).rows.length,0,'closed situations cannot match even by exact value');
  // The separate episode panel must enforce the same visibility as the
  // primary context. A temporary close must not destroy the receipt.
  assert.deepEqual(await episode(),{points:[],paths:[]},'closed session context must stay hidden in episode evidence');
  await graph.setSessionState(sessionId,'active');
  assert.equal((await noted()).rows.length,1);
  assert.deepEqual((await episode()).situation,situation);
  // Simulate a legacy repair that removes a summary without bumping the
  // original version. Do not grant new annotations on an unseen excerpt.
  await db.run('UPDATE memory_anchor_summaries SET summary=? WHERE summary=?',['Unrelated replacement',summary]);
  const obsolete=await detail(brief.recallId);
  assert.equal(obsolete.entries[0].preview,undefined);
  assert.equal(obsolete.impacts[0].withdrawOnly,true);
  await assert.rejects(manage({...secondMark,expected:3}),{code:'stale_version'});
  const revoke={...mark,expected:3,value:'clear'};
  const revoked=await manage(revoke);
  assert.deepEqual(revoked.marks,{});
  assert.deepEqual(await manage(revoke),revoked);
  assert.equal((await noted()).rows.length,0);
  assert.equal((await detail(brief.recallId)).impacts,undefined);
  await db.run('UPDATE memory_anchor_summaries SET summary=? WHERE summary=?',[summary,'Unrelated replacement']);
  await manage({...mark,expected:4});
  await graph.setSessionState(sessionId,'closed');
  await graph.purgeClosedSession(sessionId);
  assert.equal((await db.get('SELECT COUNT(*) n FROM memory_usage_impacts')).n,0);
  assert.deepEqual(await episode(),{points:[],paths:[]});
  assert.equal((await db.get('SELECT COUNT(*) n FROM memory_usage_context WHERE session_domain=?',[sessionId])).n,0);
  assert.equal((await session(first.recallId)).timeline[0].recallId,empty.recallId);
  const overview=JSON.stringify((await manage({action:'overview'})).report);
  for(const word of [goal,query,sessionId,token,feedback.task,'routing evidence','local-run-72','rollback archive','Version 4 was deployed'])assert(!overview.includes(word));
  // A useful exception may occur well after the first page of a compact
  // human review packet. Preserve both decisions and their exact positions.
  for(let n=0;n<17;n++)await graph.saveMemory('migration checklist step '+n+' audit data '+(n*17+1));
  const set=await graph.recall({query:'migration checklist',limit:16,view:'full',situation});
  assert.equal(set.results.length,16);
  const recallId=set.recallId,last=set.results.length;
  await graph.reportMemoryUse({recallId,reportId:'late decisions',task:'Verify migration',outcome:'partial',
    observations:[{memoryId:set.results[last-2].node.id,disposition:'used',reason:'Checked final report'},
      {memoryId:set.results[last-1].node.id,disposition:'rejected',reason:'Target is offline'}]});
  const preview=await offerReview(db,{revision:1,expires:Date.now()+1000,
    selected:{name:'Reviewer',roleId:'fixture',host:'test',chat:'isolated'}},{recallId,includeScenes:false});
  assert('packet' in preview&&preview.packet);
  assert.equal(preview.packet.entries.length,12);
  assert.equal(preview.packet.returned,last);
  assert.deepEqual(preview.packet.entries.slice(-2).map(e=>[e.position,e.disposition]),[[last-1,'used'],[last,'rejected']]);
  assert.deepEqual(preview.packet.input.situation,situation);
  assert(!JSON.stringify(preview.packet).includes(set.results[last-1].node.id));
  assert(!JSON.stringify(preview.packet).includes('reviewSpace'));
  const manual={...mark,recallId:good.recallId};
  await manage(manual);
  const rated=await manage({action:'rate',rootId:good.recallId,value:'helpful'});
  await manage({action:'forget',rootId:good.recallId,expected:rated.eventId,confirmed:true});
  assert.equal((await noted()).rows.length,0);
  await assert.rejects(manage(manual),{code:'stale_version'});
  await manage({...manual,expected:2});
  assert.equal((await noted()).rows.length,1);
  const node=await graph.getNodeById(m.id,{trackAccess:false});
  await graph.editMemory(m.id,{expectedUpdatedAt:node!.updatedAt,anchors:[],content:'A changed release note.',reason:'Version changed.'});
  const changed=(await detail(withReport.recallId)).entries[0];
  assert(changed.changed);assert.equal(changed.preview,undefined);
  assert.equal((await noted()).rows.length,0);
  await assert.rejects(manage({...manual,expected:3}),{code:'stale_version'});
  console.log('PASS operator-only multi-purpose observations, redacted reason search, retries, conflict, forget, visibility, version and session erasure');
  assert.equal((await db.get('PRAGMA quick_check')).quick_check,'ok');
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  console.log('PASS usage context: concurrent native chats, scoped pre-call scenes, old reports, edits, close/purge, redaction and aggregate privacy');
}finally{
  if(configured===undefined)delete process.env.MINDPOND_USAGE_CONTEXT;else process.env.MINDPOND_USAGE_CONTEXT=configured;
  await client.close();await service.close();await graph.close();await rm(dir,{recursive:true,force:true});
}

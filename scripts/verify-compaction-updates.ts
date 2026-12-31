/** Test the native Memory MCP → Office MCP lookup path, including stale cursors.
 * Only synthetic roles, an empty temporary database and linked local transports. */
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {roleRuntimeId} from '../src/core/roles.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {createMemoryMcpServer} from '../src/mcp-service.js';
import {approveRole,testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

process.env.MINDPOND_SEMANTIC_BUILD='off';
await using fixture=await testRole();
const {graph,db,roleId,admin,host}=fixture;
const chat=(id:string)=>({...host,nativeChatId:id,runtimeId:roleRuntimeId(host.principal,host.agentId,'opencode',id)});
const peer=chat('peer'),fresh=chat('new');
const application=await graph.roles.application({action:'submit',name:'Reporter',introduction:'QA',reason:'Trial',key:'report'},peer);
const other=(await approveRole(graph,application,admin)).roleId;
const officeId='project',elsewhere='unrelated',third=chat('outsider');
const outside=(await approveRole(graph,await graph.roles.application({action:'submit',name:'Outside',
  introduction:'Outside',reason:'Trial',key:'third'},third),admin)).roleId;
await graph.roles.configureOffice({id:officeId,title:'Project',state:'active',expectedRevision:0,
  seats:[{id:'a-project',roleId,label:'QA',role:'member'},{id:'b-project',roleId:other,label:'Reporter',role:'member'}]},admin);
await graph.roles.configureOffice({id:elsewhere,title:'Other',state:'active',expectedRevision:0,
  seats:[{id:'a-unrelated',roleId:outside,label:'Outside',role:'member'}]},admin);
await graph.roleContinuity.updateTask({roleId},{officeId,reason:'Review',key:'verify',
  task:{id:'release',status:'doing',title:'Check artifacts',progress:'Checked artifact. '.repeat(44),expectedRevision:0}});
const material=(key:string,scope=officeId,extra='')=>graph.building.material({action:'publish',officeId:scope,title:'Private title '+key,
  version:key,content:'Private content '+key+extra,key},scope===officeId?peer:third);
const mail=(key:string)=>graph.building.message({action:'send',recipient:roleId,officeId,body:'Private content '+key,key},peer);
const progress=(key:string,scope=officeId)=>graph.officeCollaboration.publish({officeId:scope,kind:'progress',title:'Progress',
  summary:'Private content '+key,key},scope===officeId?peer:third);
type NativeActor=Omit<typeof host,'runtimeMode'>&{runtimeMode:'opencode_metadata'|'codex_metadata'};
const sourceOf=(actor:NativeActor)=>actor.runtimeMode==='codex_metadata'?'codex':'opencode';
const begin=async(actor:NativeActor=host)=>{
  const start=await graph.roleContinuity.hostCompaction(actor,{phase:'begin',source:sourceOf(actor)});
  assert('ticket' in start&&start.ticket);
  return start.ticket;
};
async function compact(ticket:string,text:string,actor:NativeActor=host){
  const end=await graph.roleContinuity.hostCompaction(actor,{phase:'complete',source:sourceOf(actor),ticket,text});
  assert.equal(end.status,'saved');
}
async function activate(actor:NativeActor){
  await graph.roles.observeChat(actor);
  const request=await graph.roles.connectionRequest(actor);
  const role=(await graph.roles.registry(admin)).roles.find(r=>r.id===roleId);
  assert(request?.id&&role);
  await graph.roles.activate({requestId:request.id,roleId,expectedRevision:role.revision},admin);
}
const old=await material('old');
await mail('old-message');
await progress('old-progress');
const ticket=await begin();
const sent=await mail('new-message');
await graph.building.message({action:'take',messageId:sent.messageId,key:'take'},host);
await graph.building.message({action:'finish',messageId:sent.messageId,result:'checked',key:'finish'},host);
const materials=[(await material('during')).materialId];
const post=await progress('during-progress');
await compact(ticket,'Use the old version');
const handoff=await graph.officeCollaboration.publish({officeId,kind:'handoff',title:'A new handoff',
  summary:'Private content change of plan',checks:['checked'],unresolved:[],nextSteps:['Check scope'],key:'handoff'},peer);
const outsideFile=await material('other-room',elsewhere);
await graph.building.message({action:'send',recipient:other,officeId,body:'Private content outbound',key:'outbound'},host);
await progress('other-progress',elsewhere);
for(let i=0;i<22;i++)materials.push((await material('new-'+i)).materialId);
const large=await material('long',officeId,'中文 \\ " content '.repeat(1500));
materials.push(large.materialId);
async function open(office:boolean,actor:NativeActor=fresh){
  const svc=office?createMemoryMcpServer(graph,{trusted:actor,toolProfile:'office',enableTasks:false}):createOwnerMemoryServer(graph,{trusted:actor});
  const client=new Client({name:'local-test',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([svc.server.connect(a),client.connect(b)]);
  return {
    async read(tool:string,args:Record<string,unknown>={}){
      const key=sourceOf(actor)==='codex'?'threadId':'ai.opencode/sessionID';
      const result=toolJson(await client.callTool({name:tool,arguments:args,_meta:{[key]:actor.nativeChatId}}),'ok');
      if(tool==='memory_resume'){
        assert.equal(result.contextBudget.used,Buffer.byteLength(JSON.stringify(result)));
        assert(result.contextBudget.used<=result.contextBudget.limit);
        assert(!JSON.stringify(result).includes('Private '));
      }
      return result;
    },
    async [Symbol.asyncDispose](){await client.close();await svc.close();}
  };
}
// The host still has its summary. An earlier correction and later changes
// may not be in that context, even if the old chat already archived a message.
{
  await using original=await open(false,host);
  const same=await original.read('memory_resume');
  assert(same.hostSummary.sameChat&&!('text' in same.hostSummary));
  assert(!JSON.stringify(same).includes('Use the old version'));
  const delta=same.hostSummary.updates;
  assert.equal(delta?.check.length,3);
  assert.deepEqual(delta.check.map((ref:any)=>ref.arguments.messageId??ref.arguments.id),
    [sent.messageId,large.materialId,handoff.id]);
  const continued=await original.read(delta.more.tool,delta.more.arguments);
  assert(continued.hostSummary.updates.check.length&&!('text' in continued.hostSummary));
  const replay=await original.read('memory_resume',{includeCompact:true});
  assert.equal(replay.hostSummary.text,'Use the old version');
  assert.deepEqual(replay.hostSummary.updates,delta);
  const base=await original.read('memory_resume',{includeCompact:false});
  assert(!base.hostSummary);
  const small=await original.read('memory_resume',{contextBudgetBytes:Math.max(2048,base.contextBudget.used+200)});
  assert.deepEqual(small.tasks,base.tasks);
  assert(small.hostSummary.sameChat&&small.hostSummary.updatesAvailable&&!small.hostSummary.text);
  assert(!small.hostSummary.more.includes('includeCompact'));
  await activate(fresh);
  await assert.rejects(graph.roleContinuity.resumeUpdates({roleId},delta.more.arguments),
    (e:any)=>e.code==='stale_version');
}
console.log('PASS same chat sees only change pointers, explicit reread and tight budget preserve work');
await using memory=await open(false);
await using office=await open(true);
const response=await memory.read('memory_resume');
const readCount=async()=>(await db.get("SELECT COUNT(*) n FROM office_events WHERE kind='material_read'")).n;
const beforeRead=await readCount();
const prepare=await office.read('office_context',{action:'prepare',officeId});
assert.equal(prepare.materials.length,20);
assert.equal(prepare.materialsNext.tool,'office_context');
const list=await office.read(prepare.materialsNext.tool,prepare.materialsNext.arguments);
assert(!list.materialsNext);
assert.deepEqual([...prepare.materials,...list.materials].map(m=>m.id),[old.materialId,...materials].sort());
const single=await office.read('office_context',{action:'materials',officeId,limit:1});
assert.equal(single.materials.length,1);
assert.equal(single.materialsNext.arguments.limit,1);
await assert.rejects(graph.officeCollaboration.materials({officeId:elsewhere,id:outsideFile.materialId},fresh),
  (e:any)=>['scope_denied','not_found'].includes(e.code));
await assert.rejects(graph.officeCollaboration.materials({officeId,id:outsideFile.materialId},fresh),
  (e:any)=>e.code==='not_found');
await assert.rejects(graph.officeCollaboration.materials({officeId,id:old.materialId,afterId:old.materialId},fresh),
  (e:any)=>e.code==='invalid_input');
assert.equal(await readCount(),beforeRead);
console.log('PASS full material list after the first 20, exact scope and no implicit reads');
const base=await memory.read('memory_resume',{includeCompact:false});
assert(!base.hostSummary);
assert(response.contextBudget.used-base.contextBudget.used<=4096);
assert.equal(response.hostSummary.text,'Use the old version');
assert.equal(response.hostSummary.updates.check.length,3);
const before=await db.get('SELECT * FROM role_message_states WHERE message_id=?',[sent.messageId]);
const cursor=response.hostSummary.updates.more.arguments.cursor;
const readPage=(value:string)=>memory.read('memory_resume',{cursor:value,contextBudgetBytes:2048});
const found:string[]=[];
let changes=response.hostSummary.updates,pages=0,emails=0,records=0;
while(changes){
  assert(++pages<8);
  for(const ref of changes.check){
    const original=await office.read(ref.tool,ref.arguments);
    if(ref.arguments.action==='materials'){
      assert.equal(ref.tool,'office_context');
      assert.equal(original.manifest.id,ref.arguments.id);
      assert(!original.chunk);
      assert(!JSON.stringify(original).includes('Private content '));
      assert.equal(await readCount(),beforeRead+found.length);
      const call=original.readIfNeeded;
      assert.equal(call.tool,'office_material');
      const full=await office.read(call.tool,call.arguments);
      assert.equal(full.manifest.id,original.manifest.id);
      assert(full.chunk.content.startsWith('Private content '));
      if(original.manifest.id===large.materialId){
        assert(full.nextPage&&full.chunk.number===0);
        assert(Buffer.byteLength(full.chunk.content)>15990);
      }
      found.push(original.manifest.id);
    }else if(ref.tool==='office_message'){
      assert.equal(original.message.id,sent.messageId);
      emails++;
    }else{
      assert.equal(ref.tool,'office_context');
      assert.equal(original.records.length,1);
      assert.equal(original.records[0].id,records?post.id:handoff.id);
      records++;
    }
  }
  if(!changes.more)break;
  assert.equal(changes.more.tool,'memory_resume');
  const page=await readPage(changes.more.arguments.cursor);
  assert(!page.hostSummary.text);
  changes=page.hostSummary.updates;
}
assert.equal(emails,1);assert.equal(records,2);
assert.deepEqual(found,materials.reverse());
assert.deepEqual(before,await db.get('SELECT * FROM role_message_states WHERE message_id=?',[sent.messageId]));
console.log('PASS archived correction, long original after manifest, all 24 material updates paged, no copied bodies or implicit acknowledgements');

const access={roleId,authority:{assignmentIds:['a-unrelated']}};
const rejected=(e:unknown)=>['scope_denied','stale_version'].includes((e as {code:string}).code);
await assert.rejects(graph.roleContinuity.resumeUpdates(access,{cursor}),rejected);
await assert.rejects(graph.roleContinuity.resumeUpdates({roleId},{cursor,includeCompact:false}),rejected);
await assert.rejects(graph.roleContinuity.resumeUpdates({roleId,human:true},{cursor}),rejected);
await assert.rejects(graph.roleContinuity.resumeUpdates({roleId},{cursor:cursor+'x'}),rejected);
const request=await graph.officeCollaboration.requestControl({roleId,action:'pause',reason:'Review',key:'pause'},admin);
await assert.rejects(graph.roleContinuity.resumeUpdates({roleId},{cursor}),rejected);
assert(!(await memory.read('memory_resume')).hostSummary);
await graph.officeCollaboration.host({action:'ack',requestId:request.id,outcome:'acknowledged',evidence:'test receipt'},fresh);
await compact(await begin(fresh),'Updated',fresh);
const quiet=await memory.read('memory_resume');
assert(quiet.hostSummary.sameChat&&!quiet.hostSummary.text&&!quiet.hostSummary.updates);
const noUpdates=await memory.read('memory_resume',{includeCompact:true});
assert(!noUpdates.hostSummary.updates);
await assert.rejects(graph.roleContinuity.resumeUpdates({roleId},{cursor}),rejected);
assert.equal((await db.get('SELECT COUNT(*) n FROM nodes')).n,0);
console.log('PASS least privilege, tampered cursor, pause and newer summary invalidate previous update pages');

// An upgrade can happen after a host issued its ticket but before completion.
// Without a known position no event, however recent, can be called a change.
const legacy=await begin(fresh);
await db.run("UPDATE role_compaction SET fence=json_extract(fence,'$.guard') WHERE role_id=?",[roleId]);
await mail('during-old-ticket');
await compact(legacy,'Legacy summary',fresh);
const oldSummary=await memory.read('memory_resume',{includeCompact:true});
assert.equal(oldSummary.hostSummary.text,'Legacy summary');
assert(!oldSummary.hostSummary.updates);
await compact(await begin(fresh),'Current summary',fresh);
await mail('after-upgrade');
await mail('after-upgrade2');
const current=await memory.read('memory_resume',{includeCompact:true});
const continuation=current.hostSummary.updates.more.arguments.cursor;
await activate(chat('another'));
await assert.rejects(graph.roleContinuity.resumeUpdates({roleId},{cursor:continuation}),rejected);
console.log('PASS legacy ticket without event positions, old chat cursor rejected on rebind');

// Linked originals can change without any new messages. Return only the
// mismatched IDs for the visible page, never the text or a replacement version.
await using last=await open(false,chat('another'));
const domain=await graph.memoryOwners.domain({kind:'agent',id:roleId});
const create=(content:string)=>graph.createNode({domain,dimension:'fact',content,
  embedding:[1,...Array(383).fill(0)]});
const stable=await create('Private stable evidence'),loose=await create('Private undated evidence');
const revised=[await create('Private A'),await create('Private B')];
const pin=(n:{id:string;updatedAt:number})=>({kind:'memory',id:n.id,revision:n.updatedAt});
for(const [i,n] of revised.entries()){
  const task={id:'check'+i,status:'todo',title:'Verify',progress:'Completed stage. '.repeat(100),expectedRevision:0,
    sources:[pin(n),pin(stable),{kind:'memory',id:loose.id},pin(n)]};
  await graph.roleContinuity.updateTask({roleId},{officeId,reason:'References',key:task.id,task});
}
const unchanged=await last.read('memory_resume');
assert(!unchanged.changedMemorySources);
for(const [i,n] of revised.entries())await graph.updateNodeContent(n.id,'Private revision '+i);
await graph.updateNodeContent(loose.id,'Private new undated evidence');
const whole=await last.read('memory_resume');
assert.deepEqual([...whole.changedMemorySources].sort(),revised.map(n=>n.id).sort());
assert.deepEqual(whole.tasks,unchanged.tasks);
// The optional binding receipt may give up its space to evidence alerts.
// Exercise both budgets, including the pre-receipt task-only limit.
const swap=await last.read('memory_resume',{contextBudgetBytes:unchanged.contextBudget.used+8});
assert(unchanged.identity&&!swap.identity);
assert.deepEqual(swap.changedMemorySources,whole.changedMemorySources);
assert.deepEqual(swap.tasks,unchanged.tasks);
const {identity:badge,pondId:instance,...taskPage}=unchanged;
const tight=await last.read('memory_resume',{contextBudgetBytes:Buffer.byteLength(JSON.stringify(taskPage))+8});
assert(!tight.changedMemorySources&&!tight.identity&&!tight.nextCursor);
assert.deepEqual(tight.tasks,unchanged.tasks);
let after:string|undefined;
const seen=new Set<string>();
do{
  const page=await last.read('memory_resume',{cursor:after,contextBudgetBytes:3650});
  const expected=page.tasks.filter((t:any)=>t.id.startsWith('check')).map((t:any)=>t.sources[0].id);
  assert.deepEqual(page.changedMemorySources??[],expected);
  assert(expected.length<=1);
  for(const id of expected)seen.add(id);
  after=page.nextCursor;
}while(after);
assert.equal(seen.size,2);
// Native chat IDs need only be unique within a host. Follow the same role
// there and back with identical labels and a decision in the middle of a
// summary longer than a normal task page.
{
  const original=chat('another');
  const alternate:NativeActor={...original,agentId:'second',runtimeMode:'codex_metadata',
    runtimeId:roleRuntimeId(host.principal,'second','codex',original.nativeChatId)};
  await graph.offices.configureAgent({id:'second',principal:host.principal,name:'Second',host:'codex',
    state:'active',expectedRevision:0},admin);
  const padding='已核对材料。😀'.repeat(425);
  for(const [from,to] of [[original,alternate],[alternate,original]] as const){
    const source=sourceOf(from),text=padding+'Wait for audit. '+source+padding;
    const start=await begin(from);
    const correction=await mail('correction-'+source);
    await compact(start,text,from);
    await using origin=await open(false,from);
    const continued=await origin.read('memory_resume');
    assert(continued.hostSummary.sameChat&&!continued.hostSummary.text&&!continued.hostSummary.crossHost);
    await activate(to);
    await using target=await open(false,to);
    const restored=await target.read('memory_resume');
    const handoff=restored.hostSummary;
    assert(handoff.crossHost&&handoff.unverified&&!handoff.sameChat&&!handoff.more);
    assert.equal(handoff.source,source);
    assert.equal(handoff.text,text);
    assert.equal(handoff.updates.check[0].arguments.messageId,correction.messageId);
    assert.deepEqual(restored.changedMemorySources,whole.changedMemorySources);
    assert.deepEqual(restored.tasks.map((t:any)=>t.uid),whole.tasks.map((t:any)=>t.uid));
    assert.equal(restored.recordedCheckpoints,0);
    assert(restored.contextBudget.used>16384&&restored.contextBudget.limit<=65536);
    const skipped=await target.read('memory_resume',{includeCompact:false});
    assert(!skipped.hostSummary);
    assert.equal(skipped.contextBudget.limit,16384);
    const limited=await target.read('memory_resume',{contextBudgetBytes:16384});
    assert.equal(limited.contextBudget.limit,16384);
    assert.deepEqual(limited.changedMemorySources,whole.changedMemorySources);
    assert(limited.hostSummary.crossHost&&limited.hostSummary.more&&!limited.hostSummary.text.includes('Wait for audit.'));
    assert(!limited.hostSummary.text.includes('\ufffd'));
    const packed=await target.read('memory_resume',{contextBudgetBytes:skipped.contextBudget.used});
    assert(packed.hostSummary.crossHost&&packed.hostSummary.updatesAvailable&&packed.hostSummary.more);
    assert.deepEqual(packed.tasks,skipped.tasks);
    assert.deepEqual(packed.changedMemorySources,whole.changedMemorySources);
    assert(!packed.hostSummary.text);
    const first=await target.read('memory_resume',{contextBudgetBytes:3650});
    assert(first.nextCursor&&!first.hostSummary);
    const final=await target.read('memory_resume',{cursor:first.nextCursor});
    assert(!final.nextCursor&&final.hostSummary.crossHost);
    assert.equal(final.hostSummary.text,text);
    assert.deepEqual([...first.tasks,...final.tasks],restored.tasks);
    const complete=await target.read('memory_resume',{includeCompact:true,contextBudgetBytes:65536});
    assert.equal(complete.hostSummary.text,text);
  }
}
console.log('PASS OpenCode ↔ Codex with identical chat IDs, full handoff, correction, source versions and explicit limits');
const paused=await graph.officeCollaboration.requestControl({roleId,action:'pause',reason:'Review',key:'late-pause'},admin);
const held=await last.read('memory_resume');
assert(held.attention.controlRequests.length&&!held.changedMemorySources&&!held.hostSummary);
await graph.officeCollaboration.host({action:'ack',requestId:paused.id,outcome:'acknowledged',evidence:'test'},chat('another'));
await graph.roles.configureOffice({id:officeId,title:'Project',state:'active',expectedRevision:1,
  seats:[{id:'b-project',roleId:other,label:'Reporter',role:'member'}]},admin);
const revoked=await last.read('memory_resume');
assert(!revoked.changedMemorySources&&!revoked.tasks.length&&!revoked.hostSummary);
assert(revised.every(n=>!JSON.stringify(revoked).includes(n.id)));
console.log('PASS versioned source hints only for authorized visible records, no lookahead, body, stop or revocation leak');

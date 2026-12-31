import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {renderOpenCodeSessionPlugin} from '../src/integrations/host-correlation.js';
import {officeConnection} from '../src/integrations/office-connection.js';
import {createOpenCodeMemoryPlugin} from '../src/integrations/opencode-plugin.js';
import {compactMemoryTurn} from '../src/integrations/opencode-context.js';
import {ROLE_MEMORY_INSTRUCTIONS} from '../src/core/role-memory-instructions.js';
import {reminderHooks} from '../src/integrations/opencode-reminders.js';

const body='仅限 X 站点。Do not skip steps 1–3. "Read-only" 🙂\n'.repeat(30);
const original={id:'north',updatedAt:981,content:body,unknowns:['Verify schedule'],freshness:'needs_review'};
const short={id:'short',updatedAt:834,content:'Quick note.'};
const first={recallId:'r1',results:[original,short],nextCursor:'p2',expansionHint:'Read sources.'};
const later={recallId:'r2',results:[{...original,check:'Check direction'},short]};
const opened={...original,recallId:'r3',sourceRefs:[{uri:'file:///tmp/synthetic'}]};
// OpenCode 1.19 attaches diff statistics even to an ordinary user turn.
const user={info:{role:'user',id:'u1',sessionID:'s',summary:{diffs:[]}},parts:[{type:'text',text:'What steps apply?'}]};
const agent=(...parts:any[])=>({info:{role:'assistant',sessionID:'s'},parts});
const tool=(name:string,data:unknown,input:object={})=>({type:'tool',tool:name,
  state:{status:'completed',input,output:JSON.stringify(data)}});
const brief=tool('memory_brief',first,{task:'station'});
const search=tool('memory_search',later,{query:'steps'});
const get=tool('memory_get',opened,{nodeId:original.id});
const out=(part:any)=>JSON.parse(part.state.output);
const unchanged=(messages:any[],prefixes?:string[])=>{
  const before=structuredClone(messages);
  compactMemoryTurn(messages,prefixes);
  assert.deepEqual(messages,before);
};
const dir=await mkdtemp(join(tmpdir(),'mp-test-context-'));
try{
  const host={directory:dir,client:{session:{messages:async()=>{throw Error('unexpected history read');}},app:{log:async()=>{}}}};
  const native=await createOpenCodeMemoryPlugin(host,{dbPath:join(dir,'unused.db')});
  const disabled=await createOpenCodeMemoryPlugin(host,{dbPath:join(dir,'unused.db'),compactContext:false});
  const path=join(dir,'plugin.mjs');
  await writeFile(path,renderOpenCodeSessionPlugin({prefixes:['mp_','other_']}));
  const standalone=await (await import(pathToFileURL(path).href)).default({});
  const options={host:'opencode',id:'example',url:'https://fixture.example/mcp',contextPlugin:true};
  const shared=officeConnection(options);
  assert.deepEqual(shared.config,officeConnection({...options,contextPlugin:false}).config);
  assert(!shared.files&&shared.contextPlugin);
  assert(!/fetch\(|Authorization|\.env|fixture\.example/.test(shared.contextPlugin.source));
  const optional=join(dir,'optional.mjs');
  await writeFile(optional,shared.contextPlugin.source);
  const local=await (await import(pathToFileURL(optional).href)).default();
  assert.deepEqual(Object.keys(local),['experimental.chat.messages.transform']);
  assert.throws(()=>officeConnection({...options,identityMode:'native'}));
  assert.throws(()=>officeConnection({...options,host:'codex'}));
  for(const [hooks,prefix] of [[native,''],[standalone,'mp_'],[local,'mindpond_memory_example_']] as const){
    const parts=[brief,search,get].map(part=>({...part,tool:prefix+part.tool}));
    // Office and Memory can use different connection names. A barrier
    // outside the configured projection prefixes must still split the turn.
    for(const barrier of ['mindpond_office_role_sync','office_custom_role_application',
      'other_memory_action','office_demo_office_guided_task','memory_resume','memory_task_claim']){
      const mixed={messages:[user,agent(parts[0],tool(barrier,{})),agent(parts[2])]};
      const prior=structuredClone(mixed);
      await hooks['experimental.chat.messages.transform']({},mixed);
      assert.deepEqual(mixed,prior,barrier);
    }
    const stored=[user,agent(parts[0]),agent(parts[1],parts[2])];
    const before=structuredClone(stored),output={messages:stored.slice()};
    const reference=output.messages;
    await hooks['experimental.chat.messages.transform']({},output);
    assert.deepEqual(stored,before,'persisted messages are unchanged');
    assert.equal(output.messages,reference);
    const [a,b,c]=reference.slice(1).flatMap(m=>m.parts).map(out);
    assert.deepEqual(c,opened,'retain the full original');
    for(const [result,initial] of [[a,first],[b,later]]){
      const [record,note]=result.results;
      assert.deepEqual(note,short);
      assert.deepEqual(record.contentRef,{tool:prefix+'memory_get',recallId:c.recallId});
      assert.equal(record.content,undefined);
      const {contentRef,...meta}=record;
      assert.deepEqual({...result,results:[{...meta,content:c.content},note]},initial,
        'only identical content may be replaced, all metadata and warnings survive');
    }
    assert(JSON.stringify(output).length<JSON.stringify({messages:stored}).length);
    const once=structuredClone(output);
    await hooks['experimental.chat.messages.transform']({},output);
    assert.deepEqual(output,once);
  }
  const bundle={system:[ROLE_MEMORY_INSTRUCTIONS]};
  await native['experimental.chat.system.transform']({},bundle);
  await native['experimental.chat.system.transform']({},bundle);
  assert.equal(bundle.system.length,2);
  assert(bundle.system[1].includes('contentRef')&&bundle.system[1].includes('memory_action'));
  const stored=[user,agent(brief),agent(get)],output={messages:stored.slice()};
  await disabled['experimental.chat.messages.transform']({},output);
  assert.deepEqual(output.messages,stored);
  await native.dispose();await disabled.dispose();
  console.log('PASS native, per-chat and optional shared OpenCode hooks, identical complete bodies and immutable history');
}finally{await rm(dir,{recursive:true,force:true});}

for(const change of [{content:body.trim()},{id:'another'},{updatedAt:982},{representation:'summary'},
  {representation:'excerpts'},{contentTruncated:true},{truncated:true},{error:{code:'scope_denied'}},{isError:true}]){
  unchanged([user,agent(brief),agent(tool('memory_get',{...opened,...change},get.state.input))]);
}
for(const change of [{status:'error'},{time:{compacted:1}},{metadata:{truncated:true}},{input:{nodeId:'wrong'}},
  {output:'truncated'},{output:JSON.stringify(opened).slice(0,-1)}]){
  unchanged([user,agent(brief),agent({...get,state:{...get.state,...change}})]);
}
for(const input of [{view:'full'},{diagnostics:true}])unchanged([user,agent(tool('memory_search',later,input)),agent(get)]);
unchanged([user,agent(brief),user,agent(get)]);
unchanged([user,agent(brief),agent(tool('memory_identity',{})),agent(get)]);
unchanged([user,agent(search),agent(brief)]);
unchanged([user,agent(brief),agent(tool('another_memory_brief',first,{task:'new task'})),agent(get)]);
for(const prefix of ['','mp_']){
  const scoped=(part:any)=>agent({...part,tool:prefix+part.tool});
  for(const barrier of ['memory_identity','memory_role_action','role_sync','role_application']){
    for(const change of [{metadata:{truncated:true}},{status:'error'}]){
      const part=tool(barrier,{});
      unchanged([user,scoped(brief),scoped({...part,state:{...part.state,...change}}),scoped(get)],[prefix]);
    }
  }
  for(const op of ['memory_identity','memory_role_action','unknown']){
    const wrapper=tool('memory_action',{},{tool:op,arguments:{}});
    unchanged([user,scoped(brief),scoped(wrapper),scoped(get)],[prefix]);
    unchanged([user,scoped(brief),scoped({...wrapper,ignored:true}),scoped(get)],[prefix]);
  }
}
const nextUser={...user,info:{...user.info,id:'u2'}};
const metadata=(receipt:string)=>tool('memory_get',{id:original.id,updatedAt:original.updatedAt,
  contentRef:{tool:receipt==='r1'?'memory_brief':'memory_search',recallId:receipt}},
  {nodeId:original.id,reuseRecallId:receipt});
const reuse:any[]=[user,agent(brief),agent(search),agent(metadata('r2'))];
compactMemoryTurn(reuse);
assert.equal(out(reuse[1].parts[0]).results[0].contentRef.recallId,'r2');
assert.deepEqual(out(reuse[2].parts[0]),later);
assert.deepEqual(reuse[3],agent(metadata('r2')));
unchanged([user,agent(brief),agent(search),agent(metadata('r1'))]);
unchanged([user,agent(brief),agent(search),nextUser,agent(metadata('r1'))]);
const wrapped=tool('memory_action',out(metadata('r1')),{tool:'memory_get',arguments:metadata('r1').state.input});
unchanged([user,agent(brief),agent(search),nextUser,agent(wrapped)]);
console.log('PASS explicit reuse keeps its original visible during replay, with no reference chains');
const replay:any[]=[user,agent(brief),agent(search),nextUser,agent(get)];
compactMemoryTurn(replay);
assert.equal(out(replay[1].parts[0]).results[0].contentRef.recallId,'r2');
assert.deepEqual(out(replay[2].parts[0]),later);
assert.deepEqual(out(replay[4].parts[0]),opened);
unchanged([user,...replay.slice(1,3),agent(get)]); // no chains on host retries
unchanged([agent(brief),agent(search),nextUser,agent(get)]); // partial history
unchanged([{...user,parts:[{type:'compaction'}]},agent(brief),agent(get)]);
unchanged([user,agent(brief),agent({type:'compaction'}),agent(get)]);
unchanged([user,agent(brief),agent({...get,ignored:true})]);
unchanged([user,agent(brief),{...agent(get),info:{sessionID:'x',role:'assistant'}}]);
unchanged([user,agent(brief),{...agent(get),info:{sessionID:'s',role:'assistant',summary:true}}]);
unchanged([user,agent({...brief,tool:'a_memory_brief'}),agent({...get,tool:'b_memory_get'})],['a_','b_']);
unchanged([agent(brief),agent(get)]);
console.log('PASS session and tool boundaries, explicit detail, truncation, errors, summaries, changed versions and whitespace');

// A source ID appearing as a substring of a different original does not
// establish that the user actually received the referenced original.
const hints=reminderHooks(async()=>({enabled:true,stamp:'v',hints:[{id:'h',memoryId:'north',updatedAt:981,hint:'Review the local calendar.'}],bytes:1024}));
await hints['chat.message']({sessionID:'s'},{message:user.info});
await hints['experimental.chat.messages.transform']({},{messages:[user]});
const after=async(data:unknown,name='memory_get')=>{
  const copy={messages:[user,agent(tool(name,data,{nodeId:'north'}))]};
  await hints['experimental.chat.messages.transform']({},copy);
  return copy.messages[0].parts.length;
};
assert.equal(await after({id:'west',updatedAt:981,content:'north'}),2);
assert.equal(await after({id:'north',updatedAt:981,nested:{content:'not an original'}}),2);
assert.equal(await after({id:'north',updatedAt:981,content:body,representation:'summary'}),2);
assert.equal(await after({...opened,updatedAt:980}),2);
assert.equal(await after({...opened,updatedAt:undefined}),2);
assert.equal(await after(opened,'unrelated_memory_get'),2);
assert.equal(await after(opened),1);
console.log('PASS reminder suppression requires the requested evidence, not an incidental ID in other text');

// Exact repeated role reads may be displayed once across intact turns.
// Every replacement must point directly to a visible original in this chat.
{
  const badge={chat:{source:'opencode',id:'s'},bindingId:'active',bindingEpoch:2,roleId:'one'};
  const role={id:'one',name:'Staff',state:'active'};
  const id={...badge,mode:'role',protocol:'mindpond.chat-identity.v1'};
  const snapshots:Record<string,any>={
    role_sync:{pondId:'A',state:'active',identity:badge,controlRequests:[],waitRecovery:[],
      guidance:{guidanceRevision:'rev',roleGuidance:'Always verify versions.'},
      discussions:{active:null,activeUnavailable:false,invitations:[],departures:{total:0}}},
    memory_identity:{pondId:'A',owner:{kind:'agent',id:'one'},role,identity:{...id,protocol:'mindpond.layered-memory.v2'},
      offices:[],delegation:{readOthers:false},notice:'Check grants.'},
    memory_resume:{pondId:'A',protocol:'mindpond.role-continuity.v1',identity:id,role,observedAt:10,
      tasks:[{id:'t',revision:1,progress:'First trial'}],checkpoints:[],attention:{controlRequests:[]}},
  };
  const read=(name:string,callID:string,patch:object={},prefix='mp_')=>({
    ...tool(prefix+name,{...snapshots[name],...patch}),callID,sessionID:'s'
  });
  for(const name of Object.keys(snapshots)){
    const middle=read(name,'middle');
    const first=read(name,'first');
    const final=read(name,'final',name==='memory_resume'?{observedAt:25}:{});
    const stored=[user,agent(first),user,agent(middle),user,agent(final)];
    const copy=structuredClone(stored),shown=stored.slice();
    compactMemoryTurn(shown,['mp_']);
    assert.deepEqual(stored,copy);
    for(const p of [1,3]){
      const short=out(shown[p].parts[0]);
      assert.deepEqual(short.sameResultAs,{tool:'mp_'+name,callID:'final'});
      assert.equal(short.observedAt,snapshots[name].observedAt);
    }
    assert.equal(shown[5],stored[5]);
    unchanged(shown,['mp_']);
    const pair=(other:any)=>[user,agent(first),user,agent(other)];
    unchanged([user,agent(first,final)],['mp_']);
    unchanged(pair(first),['mp_']);
    unchanged(pair(read(name,'other',{},'other_')),['mp_','other_']);
    unchanged(pair(read(name,'other',{pondId:'B'})),['mp_']);
    for(const patch of [{bindingEpoch:3},{bindingId:'new'},{roleId:'two'},{chat:{source:'codex',id:'s'}}]){
      unchanged(pair(read(name,'other',{identity:{...snapshots[name].identity,...patch}})),['mp_']);
    }
    for(const part of [tool('other_memory_action',{}),tool('office_receive',{}, {action:'take'}),
      tool('mp_memory_brief',{pendingControl:{action:'pause'}}),
      tool('unknown',{}),{type:'compaction'},{type:'text',ignored:true}]){
      unchanged([user,agent(first),agent(part),user,agent(final)],['mp_']);
    }
    for(const extra of [{metadata:{truncated:true}},{status:'error'},{time:{compacted:1}},
        {input:{includeCompact:true}},{input:{diagnosticId:'probe'}},{output:'not a snapshot'}]){
      unchanged(pair({...final,state:{...final.state,...extra}}),['mp_']);
    }
    for(const patch of [{paged:true},{truncated:true},{pendingControl:{action:'pause'}},{feedbackReview:'Review now'},{fieldAssignment:'Read packet'},
      ...(name==='role_sync'?[{controlRequests:['stop']},{waitRecovery:[{}]},{discussions:{active:true}},
        {guidance:{guidanceRevision:'rev',guidanceNextCall:{}}},{processingHasMore:true}]:
        name==='memory_resume'?[{identity:undefined},{nextCursor:'more'},{hostSummary:{}},{taskEvidence:{}},
          {attention:{controlRequests:[{action:'pause'}]}},{changedMemorySources:['t']}]:[{owner:{kind:'user'}}])]){
      unchanged([user,agent(read(name,'one',patch)),user,agent(read(name,'two',patch))],['mp_']);
    }
  }
  const identity={...badge,roleId:'r'.repeat(36),bindingId:'b'.repeat(36),name:'Test',profileRevision:2,primaryAssignmentId:null};
  const {chat,...subset}=identity;
  const note={mindpondIdentity:subset,profileChanged:true,notice:'See identity above.'};
  const sync=(key:string,extra:object=note,patch:object={})=>{
    const part=read('role_sync',key,{identity,...patch});
    part.state.output+='\n\n'+JSON.stringify(extra);
    return part;
  };
  for(const profileChanged of [true,false]){
    const first=sync('a',{...note,profileChanged});
    const last=sync('b',{...note,profileChanged:!profileChanged,notice:'A separate observation.'});
    unchanged([user,agent(first)],['mp_']);
    unchanged([user,agent(first,last)],['mp_']);
    const input=[user,agent(first),user,agent(last)];
    const original=structuredClone(input),rendered=input.slice();
    compactMemoryTurn(rendered,['mp_']);
    const output=(rendered[1].parts[0]as any).state.output;
    const [core,second]=output.split('\n\n').map((row:string)=>JSON.parse(row));
    const {mindpondIdentityKeys,...rest}=second;
    assert.deepEqual(core.sameResultAs,{tool:'mp_role_sync',callID:last.callID});
    assert.deepEqual(core.identity,identity);
    assert.deepEqual({...rest,mindpondIdentity:Object.fromEntries(mindpondIdentityKeys.map((k:string)=>[k,core.identity[k]]))},
      {...note,profileChanged});
    assert(output.length<(original[1].parts[0]as any).state.output.length);
    assert.deepEqual(input,original);
    assert.equal(rendered[3],input[3]);
    unchanged(rendered,['mp_']);
  }
  for(const patch of [{name:'Different'},{profileRevision:3},{primaryAssignmentId:'other'},
      {extra:true},{bindingEpoch:1},{roleId:'different'}]){
    unchanged([user,agent(sync('x',{...note,mindpondIdentity:{...subset,...patch}})),user,agent(sync('y'))],['mp_']);
  }
  unchanged([user,agent(sync('x',{...note,pendingControl:{action:'pause'}})),user,agent(sync('y'))],['mp_']);
  for(const patch of [{paged:true},{controlRequests:['stop']},{waitRecovery:[{}]},
    {identity:{...identity,chat:{source:'opencode',id:'other'}}}]){
    unchanged([user,agent(sync('x',note,patch)),user,agent(sync('y'))],['mp_']);
  }
  console.log('PASS older identical snapshots retain local identity keys, exact repeated role reads, controls, handoffs and no reference chains');
}

// Reconstruct without a lookup. Preserve scope, provenance, bodies, states,
// timestamp differences, unknown keys, cursor scope and the MCP badge verbatim.
{
  const a={id:'a',messageId:'a',seq:1,messageSeq:1,sender:'sender',senderName:'North',recipient:'me',recipientName:'User',
    state:'processing',officeId:null,kind:'inform',replyTo:null,takenAt:120,body:'Review this.',result:null,metadata:{}};
  const b={...a,id:'b',messageId:'b',seq:2,messageSeq:2,sender:'other',state:'archived',takenAt:234,replyTo:'a',
    body:'核实🙂',result:'done',artifactIds:['art'],metadata:{future:true}};
  const base={identity:{roleId:'me'},cursorScope:'page',nextPage:{state:'all',afterSeq:2},
    messages:[a,b],hasMore:true};
  const suffix='\n\n'+JSON.stringify({mindpondIdentity:{roleId:'me'},profileChanged:false});
  const page=tool('o_office_receive',base,{action:'list',state:'all'});
  page.state.output+=suffix;
  const original=[user,agent(page)],copy=structuredClone(original),host=original.slice();
  compactMemoryTurn(host,['o_']);
  assert.deepEqual(original,copy);
  const short=host[1].parts[0].state.output;
  assert(short.length<page.state.output.length&&short.endsWith(suffix));
  const {messageAliases,sameForEachMessage,...view}=JSON.parse(short.slice(0,-suffix.length));
  assert.equal(sameForEachMessage.sender,undefined);
  assert.equal(sameForEachMessage.state,undefined);
  for(const row of view.messages){
    Object.assign(row,sameForEachMessage);
    for(const [k,v]of Object.entries(messageAliases))row[k]=row[String(v)];
  }
  assert.deepEqual(view,base);
  unchanged(host,['o_']);
  unchanged(original,['other_']);
  for(const input of [{},{action:'take'},{action:'list',diagnostics:true}]){
    unchanged([user,agent(tool('o_office_receive',base,input))],['o_']);
  }
  for(const data of [{...base,error:'bad'},{...base,paged:true},{...base,pendingControl:{action:'stop'}},{...base,messages:[a]}]){
    unchanged([user,agent(tool('o_office_receive',data,{action:'list'}))],['o_']);
  }
  console.log('PASS mixed-sender inbox display round-trips, no changes to claims or individual reads');
}

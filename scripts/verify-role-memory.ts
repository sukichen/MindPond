/** Actual separate HTTP MCP catalogs, multiplexed native chats and owner isolation. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { GraphMemory } from '../src/core/graph-memory.js';
import { createNetworkMcpApp } from '../src/integrations/network-server.js';
import { tokenDigest } from '../src/integrations/network-config.js';
import { createOwnerMemoryServer } from '../src/role-memory-service.js';
import { verifiedHostCall,renderReminderPlugin,renderOpenCodeSessionPlugin } from '../src/integrations/host-correlation.js';
import { pathToFileURL } from 'node:url';
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mindpond-role-memory-'));
let offset=0;
const graph = new GraphMemory('.', { clock:()=>Date.now()+offset, dbPath: path.join(dir, 'test.db') });
const admin = { v: 1 as const, principal: 'human', operator: true, issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER };
const hostToken = 'fixture-host-'.repeat(5).slice(0, 43);
const clients: Client[] = [];
let server: any, network: any, userService: any;
try {
    await graph.init();
    await graph.offices.configureAgent({ id: 'host', principal: 'human', name: 'Fixture OpenCode', host: 'opencode', state: 'active', expectedRevision: 0 }, admin);
    const grant = { principal: 'human', agentId: 'host', credentialId: 'fixture', tokenHash: tokenDigest(hostToken), domains: [{ kind: 'personal' as const, id: 'default' }], toolProfile: 'work' as const };
    network = createNetworkMcpApp(graph, { configuration: async () => ({ version: 2, grants: [grant] }), allowedHosts: ['127.0.0.1'], maxPerAccount: 32, idleMs: 100 });
    // Listen before pinning the exact Host header.
    server = network.app.listen(0, '127.0.0.1');
    await new Promise<void>(r => server.once('listening', r));
    const port = server.address().port;
    await network.close();
    await new Promise<void>(r => server.close(r));
    network = createNetworkMcpApp(graph, { configuration: async () => ({ version: 2, grants: [grant] }), allowedHosts: ['127.0.0.1:' + port], maxPerAccount: 32, idleMs: 300000 });
    server = network.app.listen(port, '127.0.0.1');
    await new Promise<void>(r => server.once('listening', r));
    async function connect(endpoint: string, token = hostToken, fixed = 'same-installation') {
        const client = new Client({ name: 'fixture', version: '1' });
        clients.push(client);
        try {
            await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${endpoint}`), { requestInit: { headers: { Authorization: 'Bearer ' + token, 'X-MindPond-Session': fixed } } }));
        }
        catch (e) {
            throw Error('Connection fixture failed at ' + endpoint + ' ' + (token.startsWith('mpr_') ? 'role credential' : 'host credential'), { cause: e });
        }
        return client;
    }
    const office = await connect('/mcp');
    console.log('PASS office host connection');
    const catalog = (await office.listTools()).tools;
    assert(catalog.some(t => t.name === 'role_application'));
    assert(catalog.every(t => !t.name.startsWith('memory_')));
    const call = async (c: Client, name: string, args: any = {}, session?: string) => { const r: any = await c.callTool({ name, arguments: args, ...(session ? { _meta: { 'ai.opencode/sessionID': session } } : {}) }); return { r, data: JSON.parse(r.content[0].text) }; };
    const apply = async (session: string) => { const { r, data } = await call(office, 'role_application', { action: 'submit', name: session, introduction: 'Fictional role', reason: 'Isolation regression', key: 'apply' }, session); assert(!r.isError, JSON.stringify(data)); return graph.roles.review({ action: 'approve', applicationId: data.applicationId, expectedRevision: 1 }, admin); };
    const a = await apply('chat-a'), b = await apply('chat-b');
    assert.notEqual(a.roleId, b.roleId, 'fixed config label must not override per-call native session');
    assert.equal((await call(office, 'role_sync', {}, 'chat-a')).data.identity.roleId, a.roleId);
    assert.equal((await call(office, 'role_sync', {}, 'chat-b')).data.identity.roleId, b.roleId);
    const memory = await connect('/memory/mcp');
    const oversized=await memory.callTool({name:'memory_identity',arguments:{extra:Array(10001).fill(0)},_meta:{'ai.opencode/sessionID':'chat-a'}});
    assert(oversized.isError);assert.match(JSON.stringify(oversized.content),/maximum of 10000 elements/,'independent Memory server enables the SDK input limit');

    assert((await memory.listTools()).tools.every(t => t.name.startsWith('memory_')));
    for (const t of (await memory.listTools()).tools)
        assert(!['domains', 'domain', 'sessionId', 'spaceId', 'ownerId', 'roleId'].some(k => k in (t.inputSchema.properties ?? {})));
    const human = await graph.saveMemory('isolation fixture human environment knowledge', { domain: { kind: 'personal', id: 'another-workspace' }, memberships: [{ spaceId: 'old-project', memoryType: 'work' }] });
    const wrongDimension=await call(memory,'memory_save',{
      content:'isolation fixture A task knowledge',dimensions:['procedure','verification'],idempotencyKey:'save-a'
    },'chat-a');
    assert(wrongDimension.r.isError);
    assert.equal(wrongDimension.data.error.code,'invalid_input');
    assert.equal(wrongDimension.data.error.field,'dimensions');
    assert.deepEqual(wrongDimension.data.error.details.rejected,['procedure','verification']);
    assert.match(wrongDimension.data.error.nextAction,/omit dimensions/);
    const saved = await call(memory, 'memory_save', { content: 'isolation fixture A task knowledge', idempotencyKey: 'save-a' }, 'chat-a');
    assert(!saved.r.isError, JSON.stringify(saved.data));
    const own = await call(memory, 'memory_get', { nodeId: saved.data.id }, 'chat-a');
    assert.equal(own.data.owner.id, a.roleId);
    assert((await call(memory, 'memory_get', { nodeId: saved.data.id }, 'chat-b')).r.isError);
    assert((await call(memory, 'memory_get', { nodeId: human.id }, 'chat-a')).r.isError);
    assert.equal((await call(memory, 'memory_identity', {}, 'unapproved-chat')).data.owner.kind,'user','identified unbound chats are human');
    {
      const text='Native build E412 failure',hint='E412 on release 2 requires a clean output folder';
      const held=await call(memory,'memory_save',{content:hint,dimensions:['fact'],anchors:[{spaceId:'memory',memoryType:'fact',text,basis:hint,hint}],idempotencyKey:'auto-save'},'chat-a');
      assert(!held.r.isError,JSON.stringify(held.data));
      const file=path.join(dir,'reminders.mjs');
      await fs.writeFile(file,renderReminderPlugin());
      const plugin=await import(pathToFileURL(file).href);
      const create=()=>plugin.default({client:{config:{get:async()=>({data:{mcp:{mindpond_memory:{type:'remote',url:'http://127.0.0.1:'+port+'/memory/mcp',headers:{Authorization:'Bearer '+hostToken}}}}})}}});
      let n=0;
      const fire=async(hooks:any,sessionID='chat-a',query=text,history:any[]=[])=>{
        const info={role:'user',sessionID,id:String(n++)};
        const original={info,parts:[{type:'text',text:query}]};
        const out={messages:[...history,original]};
        await hooks['chat.message']({sessionID},{message:info});
        await hooks['experimental.chat.messages.transform']({},out);
        assert.equal(original.parts.length,1,'do not persist a reminder in the user event');
        return out.messages.at(-1).parts;
      };
      const hooks=await create();
      const page=await graph.reminders.page('pending',0),item=page.rows[0];
      assert.equal(item.hint,hint);
      assert.equal((await fire(hooks)).length,1);
      const enabled=await graph.reminders.configure(page.revision,{...page.options,roles:true});
      await assert.rejects(graph.reminders.configure(page.revision,page.options),/刷新/);
      assert.equal((await fire(hooks)).length,1,'drafts require review');
      await graph.reminders.review(item.id,true);
      assert.equal((await fire(hooks,'chat-b')).length,1,'never inject another role');
      assert.equal((await fire(hooks,'unapproved-chat')).length,1,'unbound chats require separate opt-in');
      assert.equal((await fire(hooks,'chat-a','continue')).length,1);
      const prior=(part:any)=>[{info:{role:'assistant',sessionID:'chat-a'},parts:[part]}];
      const check=(part:any)=>fire(hooks,'chat-a',text,prior(part));
      assert.equal((await check({type:'text',text:'Previous reply: '+hint.replace('release 2','release\n  2')})).length,1);
      assert.equal((await check({type:'tool',state:{status:'completed',output:JSON.stringify({content:hint})}})).length,1);
      assert.equal((await check({type:'text',text:hint+'s'})).length,2,'only visible duplicate content suppresses the approved hint');
      assert.equal((await fire(await create(),'chat-a',text+' '+hint)).length,1,'check the current user input too');
      const fresh=await create();
      assert.equal((await fire(fresh,'chat-a',text,prior({type:'tool',state:{status:'completed',time:{compacted:123},output:hint}}))).length,2);
      assert((await fire(await create()))[0].text.includes(hint),'approved signed reminder reaches chat-a');
      assert.equal((await fire(hooks)).length,1,'do not repeat the same approved reminder');
      const turn=await create(),first=await fire(turn);
      const user={info:{role:'user',sessionID:'chat-a',id:first[0].messageID},parts:[{type:'text',text}]};
      const afterTool=async(h=turn,part:any={type:'tool',tool:'read',state:{status:'completed',output:'Project defaults'}})=>{
        const out={messages:[user,{info:{role:'assistant',sessionID:'chat-a'},parts:[part]}]};
        await h['experimental.chat.messages.transform']({},out);
        assert.equal(user.parts.length,1);
        return out.messages[0].parts;
      };
      assert.equal((await afterTool()).length,2,'revalidate the same approved hint after a tool');
      assert.equal((await afterTool(turn,{type:'tool',tool:'read',state:{status:'completed',time:{compacted:10}}})).length,1);
      await graph.reminders.review(item.id,false);
      assert.equal((await afterTool()).length,1,'revocation during a turn invalidates continued hints');
      await graph.reminders.review(item.id,true);
      assert.equal((await afterTool()).length,1,'do not restart a revoked turn');
      const reader=await create(),started=await fire(reader);
      user.info.id=started[0].messageID;
      assert.equal((await afterTool(reader,{type:'tool',tool:'mindpond_memory_memory_get',state:{status:'completed',
        input:{nodeId:held.data.id},output:JSON.stringify({id:held.data.id,content:'already read'})}})).length,1,'full read supersedes the hint');
      await graph.editMemory(held.data.id,{content:hint+' Changed scope.'});
      assert.equal((await graph.reminders.page('stale',0)).stats?.stale,1);
      assert.equal((await fire(await create())).length,1,'invalidated after rewrite');
      await graph.reminders.configure(enabled.revision,page.options);
      console.log('PASS optional reminder plugin via signed MCP, explicit approval, isolation, deduplication and source invalidation');
    }
    const firstLead=await call(memory,'memory_save',{content:'Using relay42 requires a drained queue',idempotencyKey:'prerequisite'},'chat-a');
    const otherRole=await call(memory,'memory_save',{content:'Using relay42 also needs validation',idempotencyKey:'prerequisite'},'chat-b');
    assert(!otherRole.data.linkReview);
    const trigger=await call(memory,'memory_save',{content:'Relay42 has a timeout symptom',idempotencyKey:'trigger'},'chat-a');
    assert.deepEqual(trigger.data.linkReview.candidates.map((pair:any)=>pair.memoryBId),[firstLead.data.id]);
    const member=trigger.data.linkReview.candidates[0].memberAId;
    const focused=await call(memory,'memory_action',{tool:'memory_organization_candidates',arguments:{membershipId:member,limit:2}},'chat-a');
    assert.deepEqual(focused.data.candidates.map((c:any)=>c.memory.id),[trigger.data.id,firstLead.data.id]);
    assert(!JSON.stringify(focused.data).includes(otherRole.data.id));
    const curate=(args:any,session='chat-a')=>call(memory,'memory_action',{tool:'memory_curator',arguments:args},session);
    assert((await curate({action:'list'})).r.isError);
    const status=await graph.curation.status();
    const choice=status.choices.find(c=>c.roleId===a.roleId);
    assert(choice);
    const curatorGrant={binding:choice.binding,epoch:choice.epoch};
    const granted=await graph.curation.configure(status.revision,curatorGrant);
    const list=await curate({action:'list'});
    assert(!list.r.isError,JSON.stringify(list.data));
    assert(list.data.items.some((r:any)=>r.id===otherRole.data.id));
    assert.equal((await curate({action:'read',nodeId:human.id})).data.content,'isolation fixture human environment knowledge');
    assert((await curate({action:'list'},'chat-b')).r.isError);
    assert((await call(memory,'memory_get',{nodeId:human.id},'chat-a')).r.isError);
    const target=await graph.getNodeById(otherRole.data.id,{trackAccess:false});
    const m=otherRole.data.memberships[0];
    const job=await graph.claimOrganizationJob({domain:target!.domain,spaceId:m.spaceId,memoryType:m.memoryType,membershipIds:[m.id]});
    assert(job);
    const queued=await graph.curation.assign(granted.revision,job.id);
    const fetched=await curate({action:'next'});
    assert.equal(fetched.data.jobId,job.id,JSON.stringify(fetched.data));
    assert.match(fetched.data.prompt,/memory_curator/);
    const proposal={action:'propose',jobId:job.id,plan:{operations:[{kind:'keep',membershipIds:[m.id]}]}};
    assert((await curate({...proposal,jobId:human.id})).r.isError);
    const reply=await curate(proposal);
    assert.equal(reply.data.committed,false,JSON.stringify(reply.data));
    assert.deepEqual((await graph.curation.result(job.id)).plan,proposal.plan);
    assert.equal((await graph.getOrganizationJob(job.id))?.status,'leased');
    await graph.releaseOrganizationJob(job.id);
    await assert.rejects(graph.curation.result(job.id));
    await assert.rejects(graph.curation.configure(queued.revision,null));
    await graph.curation.configure((await graph.curation.status()).revision,null);
    assert((await curate({action:'read',nodeId:human.id})).r.isError);
    console.log('PASS separate curator grant, current chat, full-library read, bounded proposals and revoke');
    const assignment = await graph.memoryOwners.allocate([human.id], a.roleId);
    const copyId = assignment.copies[0].copyId;
    assert.equal((await graph.memoryOwners.allocate([human.id], a.roleId)).copies[0].copyId, copyId);
    const copied = await call(memory, 'memory_get', { nodeId: copyId }, 'chat-a');
    assert(copied.data.sourceRefs.some((r: any) => r.uri === 'mindpond:memory/' + human.id));
    assert(!(await call(memory, 'memory_update', { nodeId: copyId, expectedUpdatedAt: copied.data.updatedAt, content: 'A-specific revised knowledge', reason: 'Verified independent copy' }, 'chat-a')).r.isError);
    assert.equal((await graph.getNodeById(human.id))!.content, 'isolation fixture human environment knowledge');
    const crowded=await graph.saveMemory('Source-complete assignment boundary',{sourceRefs:Array.from({length:64},(_,i)=>({uri:'fixture:source/'+i,revision:'v1',context:'reviewed source'}))});
    const crowdedCopy=(await graph.memoryOwners.allocate([crowded.id],a.roleId)).copies[0].copyId;
    const complete=(await call(memory,'memory_get',{nodeId:crowdedCopy},'chat-a')).data;
    assert.equal(complete.sourceRefs.length,64);assert.equal(complete.provenance.sourceId,crowded.id);
    userService = createOwnerMemoryServer(graph);
    const user = new Client({ name: 'human', version: '1' });
    clients.push(user);
    const [x, y] = InMemoryTransport.createLinkedPair();
    await Promise.all([userService.server.connect(x), user.connect(y)]);
    for(const name of ['memory_identity','memory_directory','memory_brief','memory_search','memory_get','memory_save','memory_update','memory_delete','memory_save_policy']){
      const args:any={memory_brief:{task:'human data'},memory_search:{query:'human data'},memory_get:{nodeId:human.id},memory_save:{content:'Must not write human memory',idempotencyKey:'unidentified'},memory_update:{nodeId:human.id,expectedUpdatedAt:0,reason:'Must deny'},memory_delete:{nodeId:human.id,reason:'Must deny'}};
      const denied=await call(user,name,args[name]??{});assert(denied.r.isError,name);assert.equal(denied.data.error.code,'identity_required');
    }
    const all = await graph.listNodes({operatorAll:true});assert(all.nodes.some(n=>n.id===human.id)&&all.nodes.some(n=>n.id===copyId));
    const found=await graph.recall({query:'isolation fixture human environment knowledge',operatorAll:true,limit:20});assert(found.results.some(n=>n.node.id===human.id));
    const remoteWithoutRole=createOwnerMemoryServer(graph,{trusted:{v:1,principal:'legacy-account',transport:'http-mcp',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER}});
    const legacy=new Client({name:'unbound-remote',version:'1'});clients.push(legacy);const [lx,ly]=InMemoryTransport.createLinkedPair();
    await Promise.all([remoteWithoutRole.server.connect(lx),legacy.connect(ly)]);
    try{assert((await call(legacy,'memory_directory')).r.isError,'remote legacy account cannot fall back to human memory');}finally{await legacy.close();await remoteWithoutRole.close();}
    const bounded=(await call(memory,'memory_search',{query:'knowledge',contextBudgetBytes:2048},'chat-a')).data;assert.equal(Buffer.byteLength(JSON.stringify({results:bounded.results})),bounded.contextBudget.used);assert(bounded.contextBudget.used<=2048);
    {
      const basis='Only version 3 supports the release marker.';
      const exception='例外是 2025 年的测试版本。';
      const body=basis+' '+'Long fixture detail. '.repeat(270)+exception;
      const marker='digestfixture';
      const summary='Version 3 release marker.';
      const made=await call(memory,'memory_save',{content:body,tags:[marker],dimensions:['fact'],anchors:[{text:marker,summary,basis,details:[{topic:'适用限制与特殊年份',basis:exception}],spaceId:'memory',memoryType:'fact'}],idempotencyKey:marker},'chat-a');
      assert(!made.r.isError,JSON.stringify(made.data));
      const page=(await call(memory,'memory_brief',{task:marker,tags:[marker],contextBudgetBytes:3000},'chat-a')).data;
      assert.equal(page.results[0].representation,'summary');
      assert.equal(page.results[0].content,summary);
      assert.equal(page.contextBudget.used,Buffer.byteLength(JSON.stringify({results:page.results})));
      const read=page.results[0].read;
      assert.equal((await call(memory,read.tool,read.arguments,'chat-a')).data.content,body.trim());
      assert((await call(memory,read.tool,read.arguments,'chat-b')).r.isError);
      assert.equal((await call(memory,'memory_search',{query:marker,tags:[marker],view:'full'},'chat-a')).data.results[0].content,body.trim());
      assert.match(page.expansionHint,/memory_expand/);
      const {id}=page.results[0];
      assert.deepEqual(page.results[0].details.map((d:any)=>d.topic),[marker],'hide unrelated topics');
      const scoped=(await call(memory,'memory_brief',{task:marker,queries:['适用限制与特殊年份'],tags:[marker]},'chat-a')).data;
      const standalone=(await call(memory,'memory_search',{query:'适用限制与特殊年份',tags:[marker]},'chat-a')).data;
      assert(standalone.results.some((r:any)=>r.id===id&&r.matchedAnchors.some((m:any)=>m.channel==='anchor-detail')));
      assert(!(await call(memory,'memory_search',{query:'适用限制与特殊年份'},'chat-b')).data.results.some((r:any)=>r.id===id));
      assert(scoped.results[0].evidence.includes(exception),'topic retrieves exact evidence without word overlap');
      assert.equal(scoped.results[0].details.length,1);
      const original=(await call(memory,read.tool,read.arguments,'chat-a')).data;
      assert.equal(original.anchors.length,1);
      assert.equal(original.anchors[0].details[0].basis,exception);
      const byRef={id,ref:scoped.results[0].details.find((d:any)=>d.topic==='适用限制与特殊年份').ref},byQuery={id,query:'例外年份'};
      const expand=async(items:any[],extra={})=>(await call(memory,'memory_expand',{items,...extra},'chat-a')).data;
      const result=await expand([byRef,byRef,byQuery],{recallId:page.recallId});
      assert.equal(result.results.length,1);
      const passage=result.results[0].evidence[0];
      assert(passage.includes(exception)&&body.includes(passage)&&!passage.includes(basis));
      assert.equal(result.contextBudget.used,Buffer.byteLength(JSON.stringify({results:result.results})));
      assert.equal(result.omitted[0].reason,'already_shown');
      assert.equal((await expand([{id,mode:'full'}],{contextBudgetBytes:512})).omitted[0].reason,'over_budget');
      assert.equal((await expand([{id,mode:'full'}])).results[0].content,body);
      const limited=(await call(memory,'memory_expand',{nodeId:id,contextBudgetBytes:512},'chat-a')).data;
      assert.equal(limited.results.length,0);assert.equal(limited.omitted[0].reason,'over_budget');
      assert.equal((await call(memory,'memory_expand',{nodeId:id,contextBudgetBytes:10000},'chat-a')).data.results[0].content,body);
      assert.equal((await call(memory,'memory_action',{tool:'memory_expand',arguments:{nodeId:id}},'chat-a')).data.content,body);
      assert((await call(memory,'memory_expand',{items:[byRef]},'chat-b')).r.isError);
      assert((await call(memory,'memory_expand',{items:[byRef,{id:otherRole.data.id,mode:'full'}]},'chat-a')).r.isError);
      assert((await call(memory,'memory_expand',{items:[byRef],nodeId:id},'chat-a')).r.isError);
      assert((await call(memory,'memory_expand',{items:[{...byRef,mode:'full'}]},'chat-a')).r.isError);
      assert.equal((await expand([{id,ref:'another-memory'}])).omitted[0].reason,'stale_ref_repeat_search');
      const revised=await call(memory,'memory_update',{nodeId:id,content:body+' 修订。',expectedUpdatedAt:page.results[0].updatedAt,reason:'Check stale refs'},'chat-a');
      assert(!revised.r.isError,JSON.stringify(revised.data));
      assert.equal((await expand([byRef])).omitted[0].reason,'stale_ref_repeat_search');
      console.log('PASS role compact evidence, scoped batch expansion, duplicate, budget and stale reference checks');
    }
    const wireOnly=await graph.saveMemory('Unique wirebudgetmarker for the recall receipt.',{
        domain:await graph.memoryOwners.domain({kind:'agent',id:a.roleId}),
        tags:['wirebudgetmarker'],
    });
    const unbounded=(await call(memory,'memory_search',{query:'wirebudgetmarker',tags:['wirebudgetmarker']},'chat-a')).data;
    assert.deepEqual(unbounded.results.map((result:{id:string})=>result.id),[wireOnly.id]);
    const filler=await graph.getNodeById(wireOnly.id,{trackAccess:false});
    await graph.editMemory(wireOnly.id,{expectedUpdatedAt:filler!.updatedAt,reason:'Synthetic budget boundary',
        content:filler!.content+' x'.repeat(Math.max(1,Math.floor((2049-unbounded.contextBudget.used)/2))+1),
    });
    const tight=(await call(memory,'memory_search',{query:'wirebudgetmarker',tags:['wirebudgetmarker'],contextBudgetBytes:2048},'chat-a')).data;
    assert.deepEqual(tight.results,[]);
    const wireOmission=tight.contextBudget.omitted.find((entry:{memoryId:string})=>entry.memoryId===wireOnly.id);
    assert(wireOmission.requiredBytes>2048);
    assert.equal(wireOmission.read.arguments.nodeId,wireOnly.id);
    const whole=(await call(memory,'memory_search',{query:'wirebudgetmarker',tags:['wirebudgetmarker'],contextBudgetBytes:wireOmission.requiredBytes},'chat-a')).data;
    assert.equal(whole.results[0].content,(await graph.getNodeById(wireOnly.id,{trackAccess:false}))!.content);
    const db=(graph as any).db;
    const receipt=await db.get('SELECT result_ids FROM memory_recalls WHERE id=?',[tight.recallId]);
    assert.deepEqual(JSON.parse(receipt.result_ids),[]);
    assert.equal((await db.get("SELECT COUNT(*) n FROM memory_action_log WHERE action='memory_read' AND json_extract(reason,'$.recallId')=?",[tight.recallId])).n,0);
    console.log('PASS owner isolation, independent copies and explicit human management');
    // Codex uses _meta.threadId, including on a shared transport with an old
    // fixed installation label. The same textual ID in OpenCode is distinct.
    const codexCall=async(c:Client,name:string,args:any={},threadId='chat-a')=>{const r:any=await c.callTool({name,arguments:args,_meta:{threadId}});return {r,data:JSON.parse(r.content[0].text)};};
    assert.equal((await codexCall(office,'role_sync')).data.state,'unregistered');
    const codexRoles=[];
    for(const threadId of ['chat-a','chat-b']){
        const submitted=await codexCall(office,'role_application',{action:'submit',name:'Codex '+threadId,introduction:'Fictional role',reason:'Codex metadata regression',key:'apply'},threadId);
        assert(!submitted.r.isError,JSON.stringify(submitted.data));
        const role=await graph.roles.review({action:'approve',applicationId:submitted.data.applicationId,expectedRevision:1},admin);codexRoles.push(role.roleId);
        const synced=await codexCall(office,'role_sync',{},threadId);assert.equal(synced.data.identity.roleId,role.roleId);assert.equal(synced.data.identity.bindingMode,'codex_metadata');
        assert.equal((await codexCall(memory,'memory_identity',{},threadId)).data.owner.id,role.roleId);
    }
    assert.notEqual(codexRoles[0],codexRoles[1]);assert.notEqual(codexRoles[0],a.roleId);
    const codexSaved=(await codexCall(memory,'memory_save',{content:'Codex A private fixture',idempotencyKey:'save'},'chat-a')).data;
    assert((await codexCall(memory,'memory_get',{nodeId:codexSaved.id},'chat-b')).r.isError);
    const codexReconnect=await connect('/memory/mcp');assert.equal((await codexCall(codexReconnect,'memory_identity')).data.owner.id,codexRoles[0]);
    const codexCredential=await graph.memoryOwners.issue(codexRoles[0]),codexPinned=await connect('/memory/mcp',codexCredential.token);
    assert.equal((await codexCall(codexPinned,'memory_identity')).data.owner.id,codexRoles[0]);
    await assert.rejects(()=>codexCall(codexPinned,'memory_identity',{},'chat-b'),(e:any)=>e.code===403);
    await assert.rejects(()=>memory.callTool({name:'memory_identity',arguments:{},_meta:{threadId:42}}),(e:any)=>e.code===400,'malformed native ID must never fall back to the old header');
    console.log('PASS Codex per-call threadId: shared connection isolation, source namespaces, role memory, pinned fencing, reconnect and malformed-ID rejection');
    const pin = await graph.memoryOwners.issue(a.roleId), pinned = await connect('/memory/mcp', pin.token);
    assert.equal((await call(pinned, 'memory_identity')).data.owner.id, a.roleId);
    await assert.rejects(() => call(pinned, 'memory_identity', {}, 'chat-b'), (e: any) => e.code === 403, 'pinned role rejects another approved chat');
    const pinOffice = await connect('/mcp', pin.token);
    assert.equal((await call(pinOffice, 'role_sync')).data.identity.roleId, a.roleId);
    await assert.rejects(() => call(pinOffice, 'role_sync', {}, 'chat-b'), (e: any) => e.code === 403);
    const reconnected = await connect('/memory/mcp');
    assert.equal((await call(reconnected, 'memory_identity', {}, 'chat-a')).data.owner.id, a.roleId, 'new MCP transport restores native chat binding');
    const pluginFile = path.join(dir, 'session-plugin.mjs');
    await fs.writeFile(pluginFile, renderOpenCodeSessionPlugin({ tokenEnv: 'MINDPOND_FIXTURE_SESSION_TOKEN', prefixes: ['mindpond_office_', 'mindpond_memory_'] }));
    process.env.MINDPOND_FIXTURE_SESSION_TOKEN = hostToken;
    const hooks = await (await import(pathToFileURL(pluginFile).href)).default();
    async function signed(name: string, args: any, session: string) { const output = { args: { ...args } }; await hooks['tool.execute.before']({ tool: 'mindpond_' + (name.startsWith('memory_') ? 'memory' : 'office') + '_' + name, sessionID: session }, output); return output.args; }
    const selected=async(session:string)=>{
        const args=await signed('memory_identity',{},session);
        return verifiedHostCall(args.hostContext,'memory_identity',args,hostToken).model;
    };
    await hooks['chat.params']({sessionID:'s',model:{id:'m1',providerID:'fixture',version:'v2',settings:'private'}});
    assert.deepEqual(await selected('s'),{id:'m1',provider:'fixture',version:'v2'});
    assert.equal(await selected('other'),undefined);
    await hooks['event']({event:{type:'session.idle',properties:{sessionID:'s'}}});
    assert.equal(await selected('s'),undefined);
    for(const id of ['x'.repeat(5000),'https://example.invalid','sk-test']){
        await hooks['chat.params']({sessionID:'s',model:{id,providerID:'fixture'}});
        assert.equal(await selected('s'),undefined);
    }
    const signedApply = await signed('role_application', { action: 'submit', name: 'plugin-chat', introduction: 'Signed host proof', reason: 'Older OpenCode session isolation', key: 'plugin' }, 'plugin-chat');
    const signedResult = await call(office, 'role_application', signedApply);
    assert(!signedResult.r.isError, JSON.stringify(signedResult.data));
    const pluginRole = await graph.roles.review({ action: 'approve', applicationId: signedResult.data.applicationId, expectedRevision: 1 }, admin);
    const proof = await signed('memory_identity', {}, 'plugin-chat');
    assert.equal((await call(memory, 'memory_identity', proof)).data.owner.id, pluginRole.roleId);
    await assert.rejects(() => call(memory, 'memory_get', { ...proof, nodeId: human.id }), (e: any) => e.code === 403, 'proof cannot authorize a different tool or arguments');
    const spoof: any = await memory.callTool({ name: 'memory_identity', arguments: {}, _meta: { 'mindpond/verifiedSessionID': 'chat-a' } });
    assert(spoof.isError, 'server discards unverified internal metadata');
    delete process.env.MINDPOND_FIXTURE_SESSION_TOKEN;
    const newChat=await call(pinOffice,'role_sync',{},'pinned-new-chat');
    assert.equal(newChat.data.state,'unregistered');assert(newChat.data.activation?.id,'pinned connection must expose a user activation request before accessing a new chat');
    await graph.curation.configure((await graph.curation.status()).revision,curatorGrant);
    offset=3600001;
    assert.equal((await graph.curation.status()).selected,null);
    await assert.rejects(graph.curation.role(a.roleId,choice.binding+':'+choice.epoch,{action:'list'},async()=>{}),/curator chat/);
    offset=0;
    await graph.curation.configure((await graph.curation.status()).revision,curatorGrant);
    assert((await graph.curation.status()).selected);
    const currentRole=(await graph.roles.registry(admin)).roles.find((r:any)=>r.id===a.roleId);
    await graph.roles.activate({requestId:newChat.data.activation.id,roleId:a.roleId,expectedRevision:currentRole.revision},admin);
    await assert.rejects(()=>call(pinned,'memory_identity',{},'pinned-new-chat'),(e:any)=>e.code===401,'a switch revokes downloaded role credentials too');
    assert.equal((await graph.curation.status()).selected,null,'a new binding cannot inherit a curator grant');
    const movedCredential=await graph.memoryOwners.issue(a.roleId);
    const movedMemory=await connect('/memory/mcp',movedCredential.token);
    assert.equal((await call(movedMemory,'memory_identity',{},'pinned-new-chat')).data.owner.id,a.roleId);
    await assert.rejects(()=>call(movedMemory,'memory_identity',{},'chat-a'),(e:any)=>e.code===403,'the original chat loses role access after switching');
    await graph.memoryOwners.issue(a.roleId,true);
    await assert.rejects(() => call(movedMemory, 'memory_identity'), (e: any) => e.code === 401, 'rotated credential is rejected on an already-open session');
    console.log('PASS separate office/memory catalogs; native multi-chat identity beats static header; role-only read/write, independent source-linked copies, human global recall, reconnect recovery and credential revocation');
}
finally {
    for (const c of clients)
        await c.close().catch(() => { });
    await userService?.close();
    await network?.close();
    if (server)
        await new Promise<void>(r => server.close(r));
    await graph.close();
    await fs.rm(dir, { recursive: true, force: true });
}

/** Actual separate HTTP MCP catalogs, multiplexed native chats and owner isolation. */
import {testWeb} from './helpers/web-fixture.js';
import {toolJson} from './helpers/tool-json.js';
import {approveRole} from './helpers/role-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { GraphMemory } from '../src/core/graph-memory.js';
import { organizeConversation } from '../src/core/conversation-memory.js';
import { testGateway, type TestGateway } from './helpers/network-fixture.js';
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
let network: TestGateway | undefined, userService: any;
try {
    await graph.init();
    await graph.offices.configureAgent({ id: 'host', principal: 'human', name: 'Fixture OpenCode', host: 'opencode', state: 'active', expectedRevision: 0 }, admin);
    const grant = { principal: 'human', agentId: 'host', credentialId: 'fixture', tokenHash: tokenDigest(hostToken), domains: [{ kind: 'personal' as const, id: 'default' }], toolProfile: 'work' as const };
    network = await testGateway(graph, { configuration: async () => ({ version: 2, grants: [grant] }), maxPerAccount: 32, idleMs: 300000 });
    const {port} = network;
    async function connect(endpoint: string, token = hostToken, fixed = 'same-installation', catalog?:string) {
        const client = new Client({ name: 'fixture', version: '1' });
        clients.push(client);
        try {
            await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${endpoint}`), { requestInit: { headers: { Authorization: 'Bearer ' + token, 'X-MindPond-Session': fixed, ...(catalog?{'X-MindPond-Catalog':catalog}:{}) } } }));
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
    const call = async (c: Client, name: string, args: any = {}, session?: string) => { const r: any = await c.callTool({ name, arguments: args, ...(session ? { _meta: { 'ai.opencode/sessionID': session } } : {}) }); return { r, data: toolJson(r) }; };
    const apply = async (session: string) => { const { r, data } = await call(office, 'role_application', { action: 'submit', name: session, introduction: 'Fictional role', reason: 'Isolation regression', key: 'apply' }, session); assert(!r.isError, JSON.stringify(data)); return approveRole(graph, data, admin); };
    const a = await apply('chat-a'), b = await apply('chat-b');
    assert.notEqual(a.roleId, b.roleId, 'fixed config label must not override per-call native session');
    assert.equal((await call(office, 'role_sync', {}, 'chat-a')).data.identity.roleId, a.roleId);
    assert.equal((await call(office, 'role_sync', {}, 'chat-b')).data.identity.roleId, b.roleId);
    const memory = await connect('/memory/mcp');
    // Two simultaneous clients on the same account can select different
    // presentations. A header must never grant cross-chat or cross-endpoint access.
    const leanOffice=await connect('/mcp',hostToken,undefined,'lean');
    const leanMemory=await connect('/memory/mcp',hostToken,undefined,'lean');
    for(const [normal,lean] of [[office,leanOffice],[memory,leanMemory]] as const){
      const standard=(await normal.listTools()).tools,small=(await lean.listTools()).tools;
      assert.deepEqual(small.map(t=>t.name),standard.map(t=>t.name));
      assert(JSON.stringify(small).length<JSON.stringify(standard).length);
      assert.deepEqual((await normal.listTools()).tools,standard);
    }
    assert.equal((await call(leanOffice,'role_sync',{},'chat-b')).data.identity.roleId,b.roleId);
    assert.equal((await call(leanOffice,'office_context',{action:'describe',id:'role_sync'},'chat-a')).data.name,'role_sync');
    // MCP SDK validation errors may be plain text rather than JSON.
    const fixtureMeta={'ai.opencode/sessionID':'chat-a'};
    assert((await office.callTool({name:'office_context',arguments:{action:'describe',id:'role_sync'},_meta:fixtureMeta})).isError);
    assert((await leanMemory.callTool({name:'memory_search',arguments:{query:''},_meta:fixtureMeta})).isError);
    await assert.rejects(connect('/mcp',hostToken,undefined,'unsupported'),(e:any)=>e.cause?.code===400);
    const startMode=process.env.MINDPOND_MEMORY_CATALOG;
    try{
      process.env.MINDPOND_MEMORY_CATALOG='lean';
      const restricted=await connect('/memory/mcp',hostToken,undefined,'compact');
      assert.deepEqual((await restricted.listTools()).tools,(await memory.listTools()).tools);
      process.env.MINDPOND_MEMORY_CATALOG='core';
      for(const header of ['lean','compact']){
        const core=await connect('/memory/mcp',hostToken,undefined,header);
        const names=(await core.listTools()).tools.map(t=>t.name);
        assert(names.includes('memory_action')&&!names.includes('memory_save'));
      }
    }finally{
      if(startMode===undefined)delete process.env.MINDPOND_MEMORY_CATALOG;
      else process.env.MINDPOND_MEMORY_CATALOG=startMode;
    }
    console.log('PASS per-connection compact and lean discovery, live validation and chat binding');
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
    assert((await call(memory, 'memory_get', {nodeId:saved.data.id,reuseRecallId:own.data.recallId}, 'chat-b')).r.isError);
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
      const {updatedAt}=(await call(memory,'memory_get',{nodeId:held.data.id},'chat-a')).data;
      const readPart=(tool:string,v:number)=>({type:'tool',tool,state:{status:'completed',
        input:{nodeId:held.data.id},output:JSON.stringify({id:held.data.id,updatedAt:v,content:'already read'})}});
      assert.equal((await afterTool(reader,readPart('other_memory_get',updatedAt))).length,2);
      assert.equal((await afterTool(reader,readPart('mindpond_memory_memory_get',updatedAt-1))).length,2);
      assert.equal((await afterTool(reader,readPart('mindpond_memory_memory_get',updatedAt))).length,1,'full read supersedes the hint');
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
    {
      // A single human preview should not require a full library grant.
      const manage=(input:unknown):Promise<any>=>graph.manageUsage(input,admin);
      const recipient=status.choices.find(c=>c.roleId===b.roleId)!;
      const forB={binding:recipient.binding,epoch:recipient.epoch};
      const {recallId}=(await call(memory,'memory_search',{query:'Using relay42',maxDepth:0},'chat-b')).data;
      const previous=(await call(memory,'memory_search',{query:'Unrelated goal in the same chat'},'chat-b')).data.recallId;
      const nextRead=(await call(memory,'memory_search',{query:'Check the queue again'},'chat-b')).data.recallId;
      const bounded={action:'reviewPreview',recallId:nextRead,target:curatorGrant};
      const onlyCurrent=await manage(bounded);
      assert(onlyCurrent.priorOptions.some((e:any)=>e.recallId===previous&&!e.chosen&&e.relation==='unknown'));
      assert(!JSON.stringify(onlyCurrent.packet).includes('Unrelated goal'));
      await assert.rejects(manage({...bounded,target:{...curatorGrant,earlier:[nextRead]}}),{code:'stale_version'});
      await assert.rejects(manage({...bounded,recallId,target:{...curatorGrant,earlier:[previous]}}),{code:'stale_version'});
      await assert.rejects(manage({...bounded,target:{...curatorGrant,earlier:[previous,previous]}}),{code:'stale_version'});
      const withPrior=await manage({...bounded,target:{...curatorGrant,earlier:[previous]}});
      const choose={action:'shareReview',confirmed:true,recallId:nextRead,fingerprint:withPrior.fingerprint,
        target:{...curatorGrant,expires:withPrior.expires,earlier:[previous]}};
      await assert.rejects(manage({...choose,target:{...choose.target,earlier:[]}}),{code:'stale_version'});
      const delivered=await manage(choose);
      const received=(await curate({action:'feedback',reviewId:delivered.reviewId})).data.packet;
      assert.deepEqual(received,JSON.parse(JSON.stringify(withPrior.packet)));
      assert.equal(received.earlier.length,1);
      assert.equal(received.earlier[0].query,'Unrelated goal in the same chat');
      assert.equal(received.earlier[0].relation,'unknown');
      assert(!JSON.stringify(received).includes(previous));
      // Reopen a pre-selection development database. An old assignment
      // cannot establish which earlier lookups its owner actually approved.
      const db=(graph as any).db as import('sqlite').Database;
      await db.exec('ALTER TABLE memory_usage_review_targets DROP COLUMN prior_ids');
      await graph.curation.init();
      const migrated=await db.get('SELECT invalidated,prior_ids FROM memory_usage_reviews u JOIN memory_usage_review_targets t ON t.review_id=u.id WHERE u.id=?',[delivered.reviewId]);
      assert.deepEqual(migrated,{invalidated:1,prior_ids:'[]'});
      assert.equal((await manage({action:'reviewStatus',recallId:nextRead})).review.status,'stale');
      assert((await curate({action:'feedback',reviewId:delivered.reviewId})).r.isError);
      await manage({action:'withdrawReview',recallId:nextRead,reviewId:delivered.reviewId});
      console.log('PASS upgrading old feedback assignments requires a fresh selection and confirmation');
      const ask={action:'reviewPreview',recallId,target:curatorGrant};
      const preview=await manage(ask);
      assert(preview.limited && preview.chat==='chat-a');
      assert((await curate({action:'feedback'})).r.isError);
      assert((await curate({action:'list'})).r.isError);
      const share={action:'shareReview',recallId,fingerprint:preview.fingerprint,confirmed:true,
        target:{...curatorGrant,expires:preview.expires}};
      await assert.rejects(manage({...share,target:{...forB,expires:preview.expires}}),{code:'stale_version'});
      await assert.rejects(manage({...share,target:{...curatorGrant,expires:preview.expires+1}}),{code:'stale_version'});
      await assert.rejects(manage({...share,includeScenes:true}),{code:'stale_version'});
      const {reviewId}=await manage(share);
      await graph.curation.init();
      assert.deepEqual(await manage(share),{reviewId});
      assert.equal((await graph.curation.status()).selected,null);
      const detail=(await manage({action:'detail',itemId:recallId})).review;
      assert(detail.limited&&detail.status==='pending'&&detail.chat==='chat-a');
      const readReviewStatus=()=>manage({action:'reviewStatus',recallId});
      assert.deepEqual(await readReviewStatus(),{review:detail});
      await assert.rejects(manage({action:'reviewStatus',recallId,includeScenes:true}),{code:'invalid_input'});
      assert.match((await call(memory,'memory_identity',{},'chat-a')).data.feedbackReview,/memory_curator/);
      assert.equal((await call(memory,'memory_identity',{},'chat-b')).data.feedbackReview,undefined);
      assert((await curate({action:'feedback',reviewId},'chat-b')).r.isError);
      assert((await curate({action:'field_next'})).r.isError);
      assert((await curate({action:'read',nodeId:otherRole.data.id})).r.isError);
      assert((await curate({action:'list'})).r.isError);
      assert.deepEqual((await curate({action:'feedback'})).data.packet,JSON.parse(JSON.stringify(preview.packet)));
      await manage({action:'withdrawReview',recallId,reviewId});
      assert.deepEqual(await readReviewStatus(),{review:null});
      assert((await curate({action:'feedback',reviewId})).r.isError);
      await assert.rejects(manage(share),{code:'stale_version'});
      const next=await manage(ask);
      const pending=await manage({...share,target:{...curatorGrant,expires:next.expires},fingerprint:next.fingerprint});
      const advice={action:'feedback_review',reviewId:pending.reviewId,verdict:'uncertain',reason:'Check the deployment first.'};
      assert((await curate(advice,'chat-b')).r.isError);
      offset=3600001;
      try{
        assert((await curate(advice)).r.isError);
        assert((await curate({action:'feedback'})).r.isError);
        assert.equal((await manage({action:'detail',itemId:recallId})).review.status,'stale');
        assert.equal((await manage({action:'list',filter:'curator'})).rows[0].curator,'stale');
        assert.deepEqual(await readReviewStatus(),{review:{reviewId:pending.reviewId,status:'stale'}});
        await manage({action:'withdrawReview',reviewId:pending.reviewId,recallId});
      }finally{offset=0;}
      const fresh=await manage(ask);
      const approved=await manage({...share,target:{...curatorGrant,expires:fresh.expires},fingerprint:fresh.fingerprint});
      const submit={...advice,reviewId:approved.reviewId};
      assert((await curate(submit)).data.submitted);
      assert((await curate(submit)).data.submitted);
      assert((await curate({action:'feedback',reviewId:approved.reviewId})).r.isError);
      assert.deepEqual(await readReviewStatus(),{review:(await manage({action:'detail',itemId:recallId})).review});
      assert.equal((await readReviewStatus()).review.reason,submit.reason);
      assert.equal((await manage({action:'detail',itemId:recallId})).state,'new');
      {
        const sibling=await call(memory,'memory_save',{content:'Using relay42 requires a cool spare before swapping',idempotencyKey:'checked-choice'},'chat-b');
        const search=(await call(memory,'memory_search',{query:'Using relay42',maxDepth:0,view:'full',
          situation:[{key:'rack',value:'warm backup'}]},'chat-b')).data;
        const receipt=search.recallId;
        const logged=await call(memory,'memory_use_report',{reportId:'same-call-evidence',recallId:receipt,
          task:'Inspect a spare',outcome:'completed',observations:[
            {memoryId:otherRole.data.id,disposition:'used',actionCheck:{action:'Select a spare',prerequisites:'unknown'},reason:'Verified spare type',context:'Before the swap'},
            {memoryId:sibling.data.id,disposition:'rejected',actionCheck:{action:'Install a cool spare',prerequisites:'met'},reason:'No cool unit available'}
          ]},'chat-b');
        assert(!logged.r.isError,JSON.stringify(logged.data));
        const target={...curatorGrant,earlier:[]};
        const material=await manage({action:'reviewPreview',recallId:receipt,target,conditionsOnly:true});
        assert(!('checked' in material));
        assert(material.canCheckConditions&&material.packet.conditionsOnly);
        assert.equal(material.packet.entries.length,2);
        assert(!JSON.stringify(material.packet).includes('disposition'));
        assert(!JSON.stringify(material.packet).includes('outcome'));
        assert(!JSON.stringify(material.packet).includes('"fit"'));
        assert(!JSON.stringify(material.packet).includes('prerequisites'));
        assert(material.packet.entries.some((e:any)=>e.checkedAction==='Install a cool spare'));
        const priority=async()=> (await manage({action:'list',filter:'focus'})).rows.find((r:any)=>r.recallId===receipt);
        assert.equal(await priority(),undefined);
        const sendCheck={action:'shareReview',recallId:receipt,confirmed:true,fingerprint:material.fingerprint,
          target:{...target,expires:material.expires}};
        await assert.rejects(manage(sendCheck),{code:'stale_version'});
        await assert.rejects(manage({...sendCheck,conditionsOnly:true,includeDelivery:true}),{code:'invalid_input'});
        const sent=await manage({...sendCheck,conditionsOnly:true});
        const poll=()=>manage({action:'reviewStatus',recallId:receipt});
        const issued=(await curate({action:'feedback',reviewId:sent.reviewId})).data;
        assert.match(issued.next,/checks/);
        assert.deepEqual(issued.packet,JSON.parse(JSON.stringify(material.packet)));
        assert(!('checked' in issued));
        assert((await curate({...advice,reviewId:sent.reviewId})).r.isError);
        const row=(d:string)=>issued.packet.entries.find((e:any)=>e.reason===(d==='used'?'Verified spare type':'No cool unit available'));
        const used={position:row('used').position,fit:'applies',via:'context'};
        const excluded={position:row('rejected').position,fit:'excluded',condition:'cool spare',via:'situation',fact:'warm backup'};
        const correct={action:'feedback_review',reviewId:sent.reviewId,checks:[used,excluded]};
        for(const wrong of [{...correct,verdict:'helpful'},{...correct,reason:'Looks fine'},
          {...correct,action:'feedback'},{...correct,checks:[used]},{...correct,checks:[used,used]},
          {...correct,checks:[used,{...excluded,condition:'needs validation'}]},
          {...correct,checks:[used,{...excluded,via:'reason',fact:'Verified spare type'}]},
          {...correct,checks:[used,{...excluded,via:'context'}]},
          {...correct,checks:[used,{...excluded,disposition:'used'}]}])assert((await curate(wrong)).r.isError);
        assert((await curate(correct,'chat-b')).r.isError);
        assert.equal((await poll()).review.status,'pending');
        assert((await curate(correct)).data.submitted);
        assert((await curate({...correct,checks:[excluded,used]})).data.submitted);
        assert((await curate({...correct,checks:[{...used,fit:'excluded'},excluded]})).r.isError);
        assert((await curate({...advice,reviewId:sent.reviewId})).r.isError);
        const after=await manage({action:'detail',itemId:receipt});
        assert.deepEqual((await poll()).review,after.review);
        assert.equal(after.review.checks.find((e:any)=>e.position===excluded.position).key,'rack');
        assert(after.review.checks.find((e:any)=>e.position===used.position).whole);
        assert(after.review.checks.every((e:any)=>e.alignment==='consistent'));
        const opposite=after.review.checks.find((e:any)=>e.position===excluded.position);
        assert.equal(opposite.reportedFit,'applies');
        assert.equal(opposite.checkedAction,'Install a cool spare');
        assert.deepEqual((await priority()).focusReasons,[{position:excluded.position,issue:'disagreement',receipts:1}]);
        assert.equal(after.state,'new');assert.equal(after.events.length,0);
        const storage=await db.get('SELECT * FROM memory_usage_review_checks WHERE review_id=?',[sent.reviewId]);
        assert(storage&&!/cool spare|warm backup|Before the swap|validation/.test(JSON.stringify(storage)));
        // A changed private judgment cannot be compared with an earlier
        // independent review, even when every public excerpt is identical.
        const assessed=await db.get('SELECT id,payload FROM memory_use_reports WHERE recall_id=?',[receipt]);
        const retargeted=JSON.parse(assessed.payload);
        retargeted.observations.find((o:any)=>o.memoryId===sibling.data.id).checkedAction='Select another spare';
        await db.run('UPDATE memory_use_reports SET payload=? WHERE id=?',[JSON.stringify(retargeted),assessed.id]);
        assert((await poll()).review.checksUnavailable);
        assert.equal(await priority(),undefined);
        const altered=JSON.parse(assessed.payload);
        altered.observations.find((o:any)=>o.memoryId===sibling.data.id).fit='unknown';
        await db.run('UPDATE memory_use_reports SET payload=? WHERE id=?',[JSON.stringify(altered),assessed.id]);
        assert((await poll()).review.checksUnavailable);
        assert.equal(await priority(),undefined);
        await db.run('UPDATE memory_use_reports SET payload=? WHERE id=?',[assessed.payload,assessed.id]);
        assert((await priority()).focusReasons);
        const original=search.results.find((e:any)=>e.id===sibling.data.id);
        const edit=await call(memory,'memory_update',{nodeId:original.id,expectedUpdatedAt:original.updatedAt,
          reason:'Superseded requirements',content:'Check the revised switch procedure.'},'chat-b');
        assert(!edit.r.isError,JSON.stringify(edit.data));
        assert((await poll()).review.checksUnavailable);
        assert(!(await poll()).review.checks);
        assert.equal(await priority(),undefined);
        console.log('PASS MCP checked advice requires exact consent, original and observation, is idempotent, remains advisory and withholds stale citations');
      }
      // Changing the library grant cannot inherit or revive this assignment.
      const different=(await call(memory,'memory_search',{query:'Using relay42 again'},'chat-a')).data.recallId;
      const shown=await manage({...ask,recallId:different,target:forB});
      const old=await manage({...share,recallId:different,target:{...forB,expires:shown.expires},fingerprint:shown.fingerprint});
      assert.equal((await curate({action:'feedback'},'chat-b')).data.reviewId,old.reviewId);
      console.log('PASS one-receipt review: native chat isolation, no library grant, pinned target and deadline, expiry, withdrawal and advisory retry');
    }
    const granted=await graph.curation.configure(status.revision,curatorGrant);
    assert((await curate({action:'feedback'},'chat-b')).r.isError);
    assert.equal((await curate({action:'feedback'})).data.done,true);
    {
      const manage=(input:unknown):Promise<any>=>graph.manageUsage(input,admin);
      const prev=(await call(memory,'memory_brief',{task:'Relay42 deploy preconditions'},'chat-b')).data;
      const {recallId}=(await call(memory,'memory_search',{query:'Using relay42',maxDepth:0},'chat-b')).data;
      const info=await manage({action:'detail',itemId:recallId});
      assert.equal(info.context.sessionSource,'opencode');assert.equal(info.context.sessionId,'chat-b');
      const preview=await manage({action:'reviewPreview',recallId});
      assert.equal(preview.chat,'chat-a');
      assert(preview.packet.earlier.some((t:any)=>t.query==='Relay42 deploy preconditions'));
      assert.equal((await curate({action:'feedback'})).data.done,true);
      const share={action:'shareReview',recallId,fingerprint:preview.fingerprint,confirmed:true};
      await assert.rejects(manage({...share,recallId:prev.recallId}),{code:'stale_version'});
      const {reviewId}=await manage(share);
      assert.deepEqual(await manage(share),{reviewId});
      assert.match((await call(memory,'memory_identity',{},'chat-a')).data.feedbackReview,/memory_curator/);
      assert.equal((await call(memory,'memory_identity',{},'chat-b')).data.feedbackReview,undefined);
      assert((await curate({action:'feedback',reviewId},'chat-b')).r.isError);
      assert((await curate({action:'feedback',reviewId,sessionId:'chat-b'})).r.isError);
      const packet=await curate({action:'feedback',reviewId});
      assert.deepEqual(packet.data.packet,JSON.parse(JSON.stringify(preview.packet)));
      await manage({action:'withdrawReview',reviewId,recallId});
      assert((await curate({action:'feedback',reviewId})).r.isError);
      await assert.rejects(manage(share),{code:'stale_version'},'a delayed confirmation cannot undo a withdrawal');
      assert.equal((await curate({action:'feedback'})).data.done,true);
      const fresh=await manage({action:'reviewPreview',recallId});
      assert.notEqual(fresh.fingerprint,preview.fingerprint);
      const again=await manage({...share,fingerprint:fresh.fingerprint});
      assert.notEqual(again.reviewId,reviewId);
      await assert.rejects(manage({action:'withdrawReview',reviewId,recallId}),{code:'stale_version'});
      const opinion={action:'feedback_review',reviewId:again.reviewId,verdict:'uncertain',reason:'Need a verified deployment outcome.'};
      assert((await curate({...opinion,reviewId})).r.isError);
      assert((await curate(opinion)).data.submitted);
      assert((await curate(opinion)).data.submitted);
      assert((await curate({...opinion,verdict:'helpful'})).r.isError);
      const reviewed=await manage({action:'detail',itemId:recallId});
      assert.equal(reviewed.review.verdict,'uncertain');
      assert.equal(reviewed.state,'new');assert.equal(reviewed.events.length,0);
      assert.equal((await manage({action:'list',filter:'curator'})).rows[0].recallId,recallId);
      assert.equal((await curate({action:'feedback'})).data.done,true);
      assert.equal((await call(memory,'memory_identity',{},'chat-a')).data.feedbackReview,undefined);
      assert.equal((await manage({action:'list',search:'chat-b'})).rows[0].recallId,recallId);
      const sessionId='review-session',sceneText='relayfixture the user requested a staged migration';
      await graph.saveMessage(sessionId,sceneText,'user','review-fixture');
      const event=await graph.eventRecall({sessionId,query:'relayfixture'});
      const reviewScene={action:'reviewPreview',recallId:event.recallId};
      const without=await manage(reviewScene);
      assert(without.canIncludeScenes);
      assert(without.packet.entries.some((e:any)=>e.withheld));
      assert(!JSON.stringify(without.packet).includes('staged migration'));
      const withScenes=await manage({...reviewScene,includeScenes:true});
      assert(withScenes.packet.scenes.some((s:any)=>s.text.includes('staged migration')));
      assert(withScenes.packet.entries.some((e:any)=>e.preview?.includes('staged migration')));
      const sharedScene={action:'shareReview',recallId:event.recallId,includeScenes:true,confirmed:true};
      await assert.rejects(manage({...sharedScene,fingerprint:without.fingerprint}),{code:'stale_version'});
      const selected=await manage({...sharedScene,fingerprint:withScenes.fingerprint});
      assert.deepEqual((await curate({action:'feedback',reviewId:selected.reviewId})).data.packet,JSON.parse(JSON.stringify(withScenes.packet)));
      await graph.setSessionState(sessionId,'closed');
      assert((await curate({action:'feedback',reviewId:selected.reviewId})).r.isError);
      assert.equal((await curate({action:'feedback'})).data.done,true);
      assert.equal((await call(memory,'memory_identity',{},'chat-a')).data.feedbackReview,undefined);
      assert.equal((await manage({action:'list',filter:'curator'})).rows[0].curator,'stale');
      assert.equal((await manage({action:'detail',itemId:event.recallId})).review.status,'stale');
      await manage({action:'withdrawReview',reviewId:selected.reviewId,recallId:event.recallId});
      await graph.purgeClosedSession(sessionId);
      console.log('PASS exact human-selected context, native curator isolation, withdrawal and advisory review only');
    }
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
    const skill=await fs.readFile(new URL('../docs/skills/mindpond-memory/references/organization.md',import.meta.url),'utf8');
    const start=[...skill.matchAll(/```json\n([\s\S]*?)\n```/gu)].map(m=>JSON.parse(m[1]))
      .find(a=>a.tool==='memory_curator'&&a.arguments?.action==='next');
    assert(start,'publish the curator next-job example');
    const fetched=await call(memory,'memory_action',start,'chat-a');
    assert.equal(fetched.data.jobId,job.id,JSON.stringify(fetched.data));
    assert.match(fetched.data.prompt,/memory_curator/);
    const proposal={action:'propose',jobId:job.id,plan:{operations:[{kind:'keep',membershipIds:[m.id]}]}};
    assert((await curate({...proposal,jobId:human.id})).r.isError);
    const directory=await curate({action:'lookup',jobId:job.id,query:'relay42'});
    assert(directory.data.candidates.some((c:any)=>c.membershipId===m.id));
    assert(!JSON.stringify(directory.data).includes(firstLead.data.id));
    assert.equal((await curate({...proposal,action:'validate'})).data.valid,true);
    assert.equal((await graph.curation.status()).hasPlan,false);
    const reply=await curate(proposal);
    assert.equal(reply.data.committed,false,JSON.stringify(reply.data));
    assert.deepEqual((await graph.curation.result(job.id)).plan,proposal.plan);
    assert.equal((await graph.getOrganizationJob(job.id))?.status,'leased');
    await graph.releaseOrganizationJob(job.id);
    await assert.rejects(graph.curation.result(job.id));
    await assert.rejects(graph.curation.configure(queued.revision,null));
    // The dedicated reader can ask for an additional source. Only a manager
    // can replace the lease. Races must never lose or silently enlarge it.
    const addition=await call(memory,'memory_save',{content:'relay42 validation requires a dry run.',idempotencyKey:'related'},'chat-b');
    const scope={domain:target!.domain,spaceId:m.spaceId,memoryType:m.memoryType};
    const single=await graph.claimOrganizationJob({...scope,membershipIds:[m.id]});
    assert(single);
    const assignedScope=await graph.curation.assign((await graph.curation.status()).revision,single.id);
    const request=async()=>{
      const found=await curate({action:'lookup',jobId:single.id,query:'relay42 dry run'});
      assert(!found.r.isError,JSON.stringify(found.data));
      const candidates=found.data.candidates;
      const {membershipId,updatedAt,version}=candidates.find((c:any)=>c.memoryId===addition.data.id);
      return {action:'request_sources',jobId:single.id,reason:'Check the validation precondition.',sources:[{membershipId,version,updatedAt}]};
    };
    const ask=await request();
    assert((await curate(ask,'chat-b')).r.isError);
    for(const membershipId of [m.id,member])assert((await curate({...ask,sources:[{...ask.sources[0],membershipId}]})).r.isError);
    assert.equal((await curate(ask)).data.issued,false);
    assert.equal((await curate(ask)).data.pending,true);
    assert((await curate({...proposal,jobId:single.id})).r.isError);
    assert.equal((await curate({action:'next'})).data.pendingSources,true);
    const firstRequest=(await graph.curation.status()).sourceRequest!;
    assert.equal(firstRequest.sources?.length,1);
    assert.equal((await graph.getOrganizationJob(single.id))?.members.length,1);
    const version=ask.sources[0].updatedAt;
    const changed=await call(memory,'memory_update',{nodeId:addition.data.id,expectedUpdatedAt:version,
      content:'relay42 validation now needs a dry run in staging.',reason:'Environment changed.'},'chat-b');
    assert(!changed.r.isError);
    const decide=(id:string,accept=true)=>graph.curation.reviewSources(assignedScope.revision,single.id,id,accept);
    await assert.rejects(decide(firstRequest.id),e=>(e as any).code==='stale_version');
    assert.equal((await graph.curation.status()).sourceRequest?.sources,null);
    await decide(firstRequest.id,false);
    assert(!(await graph.curation.status()).sourceRequest);
    assert((await curate(ask)).r.isError);
    const current=await request();
    assert((await curate(current)).data.pending);
    const approvedId=(await graph.curation.status()).sourceRequest!.id;
    await assert.rejects(decide(firstRequest.id));
    const other=await graph.claimOrganizationJob({...scope,membershipIds:[current.sources[0].membershipId]});
    assert(other);
    await assert.rejects(decide(approvedId),/leased/);
    assert.equal((await graph.curation.status()).sourceRequest!.id,approvedId);
    assert.equal((await graph.inspectOrganizationJob(single.id)).members.length,1);
    await graph.releaseOrganizationJob(other.id);
    const expanded=await (async()=>{
      // Exercise the actual management surface against the live MCP database.
      const operator='fixture-operator';
      await using web=await testWeb(path.join(dir,'test.db'),{MEMORY_OPERATOR_KEY:operator,MINDPOND_EMBEDDING_MODE:'text'});
      const headers={'content-type':'application/json','x-operator-key':operator};
      const endpoint=web.base+'/api/curation';
      const status=await (await fetch(endpoint,{headers})).json() as any;
      assert.equal(status.sourceRequest.id,approvedId);
      const review={action:'reviewSources',revision:status.revision,jobId:status.jobId,requestId:approvedId,accept:true};
      const request=(data:unknown)=>fetch(endpoint,{method:'POST',headers,body:JSON.stringify(data)});
      assert.equal((await request({...review,sources:[]})).status,400,'a reviewer cannot replace the requested sources');
      const result=await request(review);
      const response=await result.json() as any;
      assert(result.ok,JSON.stringify(response));
      assert(!(await request(review)).ok,'approval cannot be replayed');
      return response;
    })();
    assert(expanded.job&&expanded.job.pageSizeChars&&expanded.job.id!==single.id);
    assert.deepEqual(expanded.job.members.map((v:any)=>v.membership.id).sort(),[m.id,current.sources[0].membershipId].sort());
    await assert.rejects(decide(approvedId));
    await assert.rejects(graph.inspectOrganizationJob(single.id));
    assert((await curate({...proposal,jobId:single.id})).r.isError);
    assert.equal((await curate({action:'next'})).data.jobId,expanded.job.id);
    assert((await curate({...proposal,jobId:expanded.job.id})).r.isError);
    const delivery={action:'page',jobId:expanded.job.id};
    const full=(await curate(delivery)).data;
    assert(JSON.stringify(full.parts).includes('in staging.'));
    assert((await curate({...delivery,acknowledge:full.token})).data.complete);
    assert.equal((await curate({...proposal,jobId:expanded.job.id})).data.committed,false);
    await graph.releaseOrganizationJob(expanded.job.id);
    console.log('PASS explicit supplemental source grant, stale request, atomic rollback, fresh lease, complete reread and old job rejection');
    const fixed=await graph.organizationRequests.createRequest({...scope,batchSize:1});
    const {batch}=await graph.organizationRequests.nextBatch(fixed.requestId);
    assert(batch);
    await graph.curation.assign((await graph.curation.status()).revision,batch.id);
    const fixedAsk=await curate({...current,jobId:batch.id});
    assert(fixedAsk.r.isError);
    assert(JSON.stringify(fixedAsk.r.content).includes('fixed organization request'));
    assert(!(await graph.curation.status()).sourceRequest);
    await graph.organizationRequests.cancelRequest(fixed.requestId,'Release the fixed review scope.');
    console.log('PASS a role cannot enlarge a fixed organization request');
    const pages=await graph.claimOrganizationJob({domain:target!.domain,spaceId:m.spaceId,memoryType:m.memoryType,membershipIds:[m.id],pageSizeChars:1000});
    assert(pages);
    await graph.curation.assign((await graph.curation.status()).revision,pages.id);
    const assigned=await curate({action:'next'});
    assert(!assigned.data.prompt.includes(target!.content));
    const page={action:'page',jobId:pages.id};
    const draft={...proposal,jobId:pages.id};
    assert((await curate(draft)).r.isError);
    assert((await curate({...page,jobId:job.id})).r.isError);
    assert((await curate(page,'chat-b')).r.isError);
    await assert.rejects(graph.organizationPage(pages.id),/different reviewer/);
    const first=(await curate(page)).data;
    assert(first.token&&first.parts.length);
    await graph.curation.configure((await graph.curation.status()).revision,null);
    assert((await curate({...page,acknowledge:first.token})).r.isError);
    assert((await curate({action:'read',nodeId:human.id})).r.isError);
    const resumed=await graph.organizationPage(pages.id);
    assert(!resumed.complete);
    assert.deepEqual(resumed.parts,first.parts);
    assert.notEqual(resumed.token,first.token);
    const restored=await graph.curation.configure((await graph.curation.status()).revision,curatorGrant);
    await graph.curation.assign(restored.revision,pages.id);
    assert((await curate({...page,acknowledge:first.token})).r.isError);
    let segment=(await curate(page)).data;
    assert.deepEqual(segment.parts,first.parts);
    assert.notEqual(segment.token,first.token);
    for(let i=0;i<20&&!segment.complete;i++){
      segment=(await curate({...page,acknowledge:segment.token})).data;
    }
    assert.equal(segment.complete,true);
    assert((await curate({...draft,action:'validate'})).data.valid);
    assert.equal(segment.planRefs[0].membershipId,m.id);
    const shortDraft=structuredClone(draft);
    shortDraft.plan.operations[0].membershipIds=[segment.planRefs[0].ref];
    assert.equal((await curate(shortDraft)).data.committed,false);
    assert.equal((await curate(draft)).data.committed,false);
    assert.deepEqual((await graph.curation.result(pages.id)).plan,draft.plan);
    await graph.releaseOrganizationJob(pages.id);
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
    const {content:transcript,...evidence}=organizeConversation({date:'2026-04-03',
      turns:[{role:'assistant',content:'Close the west gate.'},{role:'user',content:'Close the west gate.'}],
      cues:[{turn:1,text:'Closing decision'}]},{spaceId:'old-project',memoryType:'work'});
    const original=await graph.saveMemory(transcript,{...evidence,dimensions:['work'],domain:{kind:'personal',id:'another-workspace'}});
    const assignedId=(await graph.memoryOwners.allocate([original.id],a.roleId)).copies[0].copyId;
    const assignedCue=(await call(memory,'memory_get',{nodeId:assignedId},'chat-a')).data.anchors.find((x:any)=>x.text==='Closing decision');
    assert.equal(assignedCue.turn,1);
    const quote=(await call(memory,'memory_expand',{items:[{id:assignedId,ref:assignedCue.id}]},'chat-a')).data.results[0];
    assert.equal(quote.source.role,'user');
    assert.equal(quote.source.turn,1);
    assert.deepEqual(quote.evidence,['user: Close the west gate.']);
    assert((await call(memory,'memory_get',{nodeId:original.id},'chat-a')).r.isError);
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
      assert.equal(page.results[0].read,undefined);
      const read={tool:'memory_get',arguments:{nodeId:page.results[0].id}};
      assert.equal((await call(memory,read.tool,read.arguments,'chat-a')).data.content,body.trim());
      assert((await call(memory,read.tool,read.arguments,'chat-b')).r.isError);
      assert.equal((await call(memory,'memory_search',{query:marker,tags:[marker],view:'full'},'chat-a')).data.results[0].content,body.trim());
      assert.match(page.expansionHint,/memory_expand/);
      const {id}=page.results[0];
      assert.deepEqual(page.results[0].details.map((d:any)=>d.topic),[marker],'hide unrelated topics');
      const scoped=(await call(memory,'memory_brief',{task:marker,queries:['适用限制与特殊年份'],tags:[marker]},'chat-a')).data;
      const standalone=(await call(memory,'memory_search',{query:'适用限制与特殊年份',tags:[marker],diagnostics:true},'chat-a')).data;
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
        content:filler!.content+' x'.repeat(Math.max(1,Math.floor((2049-Buffer.byteLength(JSON.stringify({results:unbounded.results})))/2))+1),
    });
    const tight=(await call(memory,'memory_search',{query:'wirebudgetmarker',tags:['wirebudgetmarker'],contextBudgetBytes:2048},'chat-a')).data;
    assert.deepEqual(tight.results,[]);
    const wireOmission=tight.contextBudget.omitted.find((entry:{memoryId:string})=>entry.memoryId===wireOnly.id);
    assert(wireOmission.requiredBytes>2048);
    assert.match(tight.contextBudget.retry,/memory_get/);
    assert.equal((await call(memory,'memory_get',{nodeId:wireOmission.memoryId},'chat-a')).data.content,(await graph.getNodeById(wireOnly.id,{trackAccess:false}))!.content);
    const whole=(await call(memory,'memory_search',{query:'wirebudgetmarker',tags:['wirebudgetmarker'],contextBudgetBytes:wireOmission.requiredBytes},'chat-a')).data;
    assert.equal(whole.results[0].content,(await graph.getNodeById(wireOnly.id,{trackAccess:false}))!.content);
    const db=(graph as any).db;
    const receipt=await db.get('SELECT result_ids FROM memory_recalls WHERE id=?',[tight.recallId]);
    assert.deepEqual(JSON.parse(receipt.result_ids),[]);
    assert.equal((await db.get("SELECT COUNT(*) n FROM memory_action_log WHERE action='memory_read' AND json_extract(reason,'$.recallId')=?",[tight.recallId])).n,0);
    console.log('PASS owner isolation, independent copies and explicit human management');
    // Codex uses _meta.threadId, including on a shared transport with an old
    // fixed installation label. The same textual ID in OpenCode is distinct.
    const codexCall=async(c:Client,name:string,args:any={},threadId='chat-a')=>{const r:any=await c.callTool({name,arguments:args,_meta:{threadId}});return {r,data:toolJson(r)};};
    assert.equal((await codexCall(office,'role_sync')).data.state,'unregistered');
    const codexRoles=[];
    for(const threadId of ['chat-a','chat-b']){
        const submitted=await codexCall(office,'role_application',{action:'submit',name:'Codex '+threadId,introduction:'Fictional role',reason:'Codex metadata regression',key:'apply'},threadId);
        assert(!submitted.r.isError,JSON.stringify(submitted.data));
        const role=await approveRole(graph, submitted.data, admin);codexRoles.push(role.roleId);
        const synced=await codexCall(office,'role_sync',{},threadId);assert.equal(synced.data.identity.roleId,role.roleId);assert.equal(synced.data.identity.bindingMode,'codex_metadata');
        assert.equal((await codexCall(memory,'memory_identity',{},threadId)).data.owner.id,role.roleId);
    }
    assert.notEqual(codexRoles[0],codexRoles[1]);assert.notEqual(codexRoles[0],a.roleId);
    const codexSaved=(await codexCall(memory,'memory_save',{content:'Codex A private fixture',idempotencyKey:'save'},'chat-a')).data;
    assert((await codexCall(memory,'memory_get',{nodeId:codexSaved.id},'chat-b')).r.isError);
    const codexReconnect=await connect('/memory/mcp');assert.equal((await codexCall(codexReconnect,'memory_identity')).data.owner.id,codexRoles[0]);
    const codexContext={query:'verify-current-conditions',situation:[{key:'environment',value:'console'}]};
    const changedContext={...codexContext,situation:[{key:'environment',value:'runner'}]};
    assert.equal((await codexCall(memory,'memory_search',{...codexContext,env:'remember'})).data.environment,'remembered');
    const fakeMark='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const spoofed=await memory.callTool({name:'memory_search',arguments:{query:codexContext.query},
        _meta:{threadId:'chat-a','mindpond/verifiedWorkspace':fakeMark,'mindpond/localWorkspace':fakeMark}});
    assert.equal(toolJson(spoofed,'ok').environment,undefined,'unsigned client metadata cannot signal a workspace switch');
    assert.equal((await codexCall(memory,'memory_search',changedContext,'chat-b')).data.environment,undefined);
    assert.equal((await codexCall(codexReconnect,'memory_search',changedContext)).data.environment,'conflict');
    assert.equal((await codexCall(memory,'memory_search',{...codexContext,env:'remember'})).data.environment,'remembered');
    await codexCall(office,'role_sync');
    assert.equal((await codexCall(memory,'memory_search',changedContext)).data.environment,undefined);
    console.log('PASS Codex role assumptions — isolated threads, reconnect, observed conflict and full sync');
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
    const pluginHost={directory:'isolated-fixture',worktree:'local-only'};
    const hooks = await (await import(pathToFileURL(pluginFile).href)).default(pluginHost);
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
    const pluginRole = await approveRole(graph, signedResult.data, admin);
    const proof = await signed('memory_identity', {}, 'plugin-chat');
    assert.equal((await call(memory, 'memory_identity', proof)).data.owner.id, pluginRole.roleId);
    const workspaceCall=async(args:object)=>{
        const a=await signed('memory_search',args,'plugin-chat');
        const payload=Buffer.from(a.hostContext.split('.')[0],'base64url').toString();
        assert(!payload.includes('isolated-fixture')&&!payload.includes('local-only'));
        return {marker:verifiedHostCall(a.hostContext,'memory_search',a,hostToken).workspace,
          env:(await call(memory,'memory_search',a)).data.environment};
    };
    const lookup={query:'host-environment-test'};
    assert.equal((await workspaceCall(lookup)).marker,undefined);
    const learned=await workspaceCall({...lookup,env:'remember',situation:[{key:'environment',value:'test'}]});
    assert(learned.marker);assert.equal(learned.env,'remembered');
    assert.deepEqual(await workspaceCall(lookup),{marker:learned.marker,env:undefined});
    pluginHost.worktree='local-only-shift';
    const moved=await workspaceCall(lookup);
    assert.notEqual(moved.marker,learned.marker);
    assert.equal(moved.env,'workspace_changed');
    console.log('PASS signed OpenCode workspace signal rotates without exposing host paths');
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
    const currentRole=(await graph.roles.registry(admin)).roles.find(r=>r.id===a.roleId);assert(currentRole);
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
    await graph.close();
    await fs.rm(dir, { recursive: true, force: true });
}

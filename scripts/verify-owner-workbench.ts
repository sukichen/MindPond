/** Exercise the human workbench against its actual HTTP server and stored
 * namespace mappings. No live database, credentials, models or external I/O. */
import { testWeb } from './helpers/web-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {GraphMemory} from '../src/core/graph-memory.js';
import {getEmbeddingService} from '../src/core/embedding.js';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-owner-workbench-'));
const graph=new GraphMemory('.',{dbPath:path.join(dir,'fixture.db')});
const admin={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const embedding=getEmbeddingService(),original=embedding.generateEmbedding;
embedding.generateEmbedding=async()=>[1,...Array(383).fill(0)];
try{
 await graph.init();
 await graph.offices.configureAgent({id:'fixture-host',principal:'human',name:'Fictional host',host:'codex',state:'active',expectedRevision:0},admin);
 const actor={...admin,operator:false,agentId:'fixture-host',runtimeId:'fixture-chat',transport:'http-mcp' as const};
 const application=await graph.roles.application({action:'submit',name:'Fictional reviewer',introduction:'Fixture only',reason:'HTTP owner regression',key:'apply'},actor);
 const role=await graph.roles.review({action:'approve',applicationId:application.applicationId,expectedRevision:1},admin);
 await graph.roles.configureOffice({id:'fixture-office',title:'Fictional room',state:'active',expectedRevision:0,seats:[{id:'fixture-seat',roleId:role.roleId,label:'Reviewer',role:'member'}]},admin);
 const db=(graph as any).db;
 await graph.memoryOwners.domain({kind:'agent',id:role.roleId});await graph.memoryOwners.domain({kind:'office',id:'fixture-office'});
 // Storage mappings are authoritative, even when they differ from a guessed prefix.
 await db.run('UPDATE memory_role_namespaces SET domain_id=? WHERE role_id=?',['fixture-role-namespace',role.roleId]);
 await db.run('UPDATE memory_office_namespaces SET domain_id=? WHERE office_id=?',['fixture-office-namespace','fixture-office']);
 const roleDomain=await graph.memoryOwners.domain({kind:'agent',id:role.roleId});
 const officeDomain=await graph.memoryOwners.domain({kind:'office',id:'fixture-office'});
 const make=(content:string,domain:any)=>graph.saveMemory(content,{domain,memberships:[{spaceId:'fixture-material',memoryType:'fact'}]});
 const human=await make('Fixture human procedure',{kind:'personal',id:'default'});
 const privateA=await make('Fixture private procedure A',roleDomain),privateB=await make('Fixture private procedure B',roleDomain);
 const privateEdge=await graph.upsertAssociation(privateA.memberships[0].id,privateB.memberships[0].id,'fixture-material','fact',.85,{reason:'Verified relationship',context:'Fictional tests'});
 const shared=await make('Fixture shared procedure A',officeDomain);await make('Fixture shared procedure B',officeDomain);
 const unassigned=await make('Fixture unassigned procedure',{kind:'personal',id:'agent:'+role.roleId});
 await graph.memoryOwners.setPolicy(shared.id,true,0);
 const copy=(await graph.memoryOwners.allocate([human.id],role.roleId)).copies[0];
 await graph.roles.configureOffice({id:'fixture-office',title:'Renamed fictional room',state:'active',expectedRevision:1,seats:[{id:'fixture-seat',roleId:role.roleId,label:'Reviewer',role:'member'}]},admin);
 assert.deepEqual(await graph.memoryOwners.domain({kind:'office',id:'fixture-office'}),officeDomain,'renaming an office must preserve its stored namespace');
 assert.equal((await db.get('SELECT title FROM memory_office_namespaces WHERE office_id=?',['fixture-office'])).title,'Renamed fictional room');
 await graph.roles.configure({roleId:role.roleId,name:'Fictional reviewer',introduction:'Fixture only',state:'disabled',expectedRevision:1},admin);
 await using server = await testWeb(path.join(dir, 'fixture.db'), {
   MEMORY_API_KEY:'fixture-api', MEMORY_OPERATOR_KEY:'fixture-operator', MEMORY_CONTEXT_SECRET:'ctx-fixture',
   MEMORY_EMBEDDING_MODE:'text',
 });
 const {base} = server;
 const request=(route:string,body?:unknown,operator=true)=>fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','x-api-key':'fixture-api',...(operator?{'x-operator-key':'fixture-operator'}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 const json=async(route:string,body?:unknown)=>{const r=await request(route,body),data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
 const selected='ownerRoleId='+role.roleId;
 const privateList=await json('/api/memory/list?scope=operator&'+selected);assert(privateList.nodes.some((n:any)=>n.id===privateA.id));assert(privateList.nodes.some((n:any)=>n.id===copy.copyId));assert(!privateList.nodes.some((n:any)=>n.id===human.id||n.id===unassigned.id||n.id===shared.id));
 const sharedList=await json('/api/memory/list?scope=operator&ownerOfficeId=fixture-office');assert(sharedList.nodes.some((n:any)=>n.id===shared.id&&n.officePolicy.locked));assert(sharedList.nodes.every((n:any)=>n.owner.kind==='office'));
 const found=await json('/api/memory/search',{query:'Fixture procedure',ownerOfficeId:'fixture-office',limit:20,useAnchors:false});assert(found.results.some((n:any)=>n.id===shared.id&&n.officePolicy.locked));assert(found.results.every((n:any)=>n.owner.kind==='office'));
 const copies=await json('/api/memory/search',{query:'Fixture human procedure',ownerRoleId:role.roleId,limit:20,useAnchors:false});assert(copies.results.some((n:any)=>n.id===copy.copyId&&n.provenance.sourceId===human.id));
 assert((await json('/api/memory/spaces?'+selected)).spaces.some((s:any)=>s.spaceId==='fixture-material'));
 assert.equal((await request('/api/memory/list?scope=operator&ownerRoleId='+randomUUID())).status,404);
 assert.equal((await request('/api/memory/spaces?'+selected+'&ownerOfficeId=fixture-office')).status,400);
 assert.equal((await request('/api/memory/spaces?'+selected,undefined,false)).status,403);
 const privateGraph=await json('/api/memory/graph?'+selected);
 assert.deepEqual(new Set(privateGraph.nodes.map((n:any)=>n.id)),new Set([privateA.id,privateB.id,copy.copyId]));
 assert(privateGraph.nodes.every((n:any)=>n.owner.kind==='agent'&&n.owner.id===role.roleId));
 assert.deepEqual(privateGraph.edges.map((e:any)=>e.id),[privateEdge.id]);
 const allGraph=await json('/api/memory/graph');
 assert(allGraph.nodes.some((n:any)=>n.id===human.id)&&allGraph.nodes.some((n:any)=>n.id===shared.id)&&allGraph.nodes.some((n:any)=>n.id===privateA.id));
 const officeGraph=await json('/api/memory/graph?ownerOfficeId=fixture-office');
 assert(officeGraph.nodes.some((n:any)=>n.id===shared.id));
 assert(officeGraph.nodes.every((n:any)=>n.owner.kind==='office'&&n.owner.id==='fixture-office'));
 const humanGraph=await json('/api/memory/graph?ownerUser=true');
 assert.deepEqual(new Set(humanGraph.nodes.map((n:any)=>n.id)),new Set([human.id,unassigned.id]));
 assert((await json('/api/memory/spaces?ownerUser=true')).spaces.every((s:any)=>s.spaceId!=='memory'));
 assert.equal((await request('/api/memory/graph?'+selected,undefined,false)).status,403);
 assert.equal((await request('/api/memory/graph?ownerUser=true&'+selected)).status,400);
 const claim=await json('/api/organization/claim',{ownerRoleId:role.roleId,spaceId:'fixture-material',memoryType:'fact',maxMembers:8});assert(claim.job);assert(claim.job.members.every((m:any)=>m.memory.domain.id===roleDomain.id));
 await json('/api/organization/release',{jobId:claim.job.id});
 const req=await json('/api/organization/request',{ownerRoleId:role.roleId,spaceId:'fixture-material',memoryType:'fact',batchSize:2,limit:20,idempotencyKey:'fixture-request'});
 assert((await json('/api/organization/requests?'+selected)).requests.some((r:any)=>r.requestId===req.requestId));
 assert(!(await json('/api/organization/requests?ownerOfficeId=fixture-office')).requests.some((r:any)=>r.requestId===req.requestId));
 const saved=await json('/api/memory/save',{owner:{kind:'office',id:'fixture-office'},content:'Fixture new office fact',dimensions:['fact'],memberships:[{spaceId:'memory',memoryType:'fact'}]});
 assert.equal((await graph.getNodeById(saved.id))!.domain.id,officeDomain.id);assert((await graph.getMemberships(saved.id)).some(m=>m.spaceId==='memory'&&m.memoryType==='fact'));
 const catalog=await json('/api/memory/capabilities');assert(catalog.operations.some((o:any)=>o.name==='memory_finish'&&!o.direct));assert(catalog.instructions.includes('memory_capabilities'));
 const login=await request('/api/office-admin/login',{apiKey:'fixture-api',operatorKey:'fixture-operator'});assert.equal(login.status,200);const cookie=login.headers.get('set-cookie')!.split(';')[0];
 const manage=async(route:string,input:unknown,origin?:string)=>fetch(base+'/api/office-admin/role/continuity'+route,{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie,...(origin?{Origin:origin}:{})},body:JSON.stringify(input)});
 assert.equal((await fetch(base+'/api/office-admin/role/continuity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({roleId:role.roleId})})).status,401);
 const checkpoint={roleId:role.roleId,expectedRevision:0,summary:{goal:'Fictional recovery',progress:'Human verified the fixture',nextSteps:['Continue the fixture review']},reason:'Human records a handoff',key:'human-checkpoint'};
 assert.equal((await manage('/checkpoint',checkpoint,'https://untrusted.example')).status,403);
 const saveCheckpoint=await manage('/checkpoint',checkpoint);assert.equal(saveCheckpoint.status,200,await saveCheckpoint.clone().text());
 const recovery=await (await manage('',{roleId:role.roleId})).json();assert.equal(recovery.checkpoints[0].goal,'Fictional recovery');assert.equal(recovery.checkpoints[0].recordedBy.kind,'human');
 assert.equal((await manage('/checkpoint',{...checkpoint,key:'stale-human'})).status,409);
 const recoveredHistory=await (await manage('/history',{roleId:role.roleId})).json();assert.equal(recoveredHistory.records[0].recordedBy.kind,'human');
 const html=await (await fetch(base)).text();assert(html.includes('id="orgOwner"'));for(const id of ['newDomainKind','newDomainId','newScope','requestDomainId'])assert(!html.includes('id="'+id+'"'));
 assert.equal((await db.get('PRAGMA quick_check')).quick_check,'ok');
 console.log('PASS real workbench HTTP: stored namespace filtering, disabled-owner visibility, search locks/provenance, organization attribution, new-memory dimensions and operator-only owner selection');
}finally{
 await graph.close();embedding.generateEmbedding=original;await fs.rm(dir,{recursive:true,force:true});
}

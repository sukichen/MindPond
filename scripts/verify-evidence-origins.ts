import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GraphMemory} from '../src/core/graph-memory.js';
import {organizeConversation,readConversation,sourceLocator} from '../src/core/conversation-memory.js';
import {normalizeAnchors} from '../src/core/anchors.js';
import {expandBatch} from '../src/core/memory-expansion.js';
import {topicPassages} from '../src/core/conversation-topics.js';
import {organizationPlanSchema} from '../src/core/host-contract.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
const root=await mkdtemp(join(tmpdir(),'pond-origins-'));
const dbPath=join(root,'test.db');
let time=Date.now();
let g=new GraphMemory(root,{dbPath,clock:()=>++time});
const scope={spaceId:'archive',memoryType:'conversation'};
const ctx={domains:[{kind:'personal' as const,id:'default'}]};
const date='2026-03-12';
const same='周五出发 🛶。\nassistant: 仅带一件行李。';
const discussion=organizeConversation({date,turns:[
  {role:'assistant',content:same},{role:'user',content:'哪些航线？'},
  {role:'assistant',content:'只限东岸。'},{role:'user',content:same}],
  cues:[{turn:0,text:'小船提议'},{turn:3,text:'本人确认'}]},scope);
const {content,...options}=discussion;
const basis=same.replace('\n','\n  ');
const get=async(id:string)=>(await g.getNodeById(id,{trackAccess:false,context:ctx}))!;
try{
  await g.init();
  const locate=sourceLocator(content);
  assert.equal(locate(basis),undefined);
  assert.equal(locate(basis,3)?.start,content.lastIndexOf(basis));
  assert.equal(locate(basis,3)?.role,'user');
  assert.equal(locate(basis,0)?.role,'assistant');
  assert.equal(locate(basis,1),undefined);
  assert.throws(()=>normalizeAnchors([{...discussion.anchors[0],turn:1}],content,[scope]));
  assert.throws(()=>normalizeAnchors([{...discussion.anchors[0],details:[{basis,topic:'bad',turn:4}]}],content,[scope]));
  assert.throws(()=>normalizeAnchors([{...scope,basis:'ordinary',text:'plain',turn:0}],'ordinary note',[scope]));
  const record=await g.saveMemory(content,options);
  const node=await get(record.id);
  const confirm=node.anchors!.find(a=>a.text==='本人确认')!;
  const propose=node.anchors!.find(a=>a.text==='小船提议')!;
  assert.equal(confirm.turn,3);
  assert.equal(propose.turn,0);
  const details=propose.details!;
  assert.deepEqual(details.filter(d=>d.basis===basis).map(d=>d.turn),[0,3]);
  const quoteIndex=details.findIndex(d=>d.turn===3);
  const expand=(ref:string)=>expandBatch(g,{items:[{id:record.id,ref}]},ctx);
  for(const ref of [confirm.id,propose.id+'.'+quoteIndex]){
    const result=JSON.parse(JSON.stringify((await expand(ref)).results[0]));
    assert.equal(result.source.role,'user');
    assert.equal(result.source.turn,3);
    assert.equal(content.slice(result.source.start,result.source.end),basis);
    assert.deepEqual(result.evidence,['user: '+basis]);
  }
  const parsed=readConversation(content)!;
  const parts=parsed.turns.map(({role,content:text},turn)=>({role,turn,text,source:0,position:turn}));
  const card={summary:'',basis,details:details.map((d,i)=>({...d,ref:String(i)}))};
  const selected=topicPassages('小船提议 本人确认',[{parts,date}],[card]);
  assert.equal(selected.get(0),'小船提议');
  assert.equal(selected.get(3),'本人确认');
  const legacy=await g.saveMemory(content+'\nuser: More.',{memberships:[scope],anchors:[{...scope,text:'Old quote',basis}]});
  const oldRef=(await get(legacy.id)).anchors![0].id;
  const unresolved=await expandBatch(g,{items:[{id:legacy.id,ref:oldRef}]},ctx);
  assert.deepEqual(unresolved.omitted,[{index:0,reason:'ambiguous_ref_read_full'}]);
  const edited=await g.editMemory(record.id,{content:content+'\nuser: The date changed.',reason:'New evidence.'});
  assert.equal((await expand(confirm.id)).omitted[0].reason,'stale_ref_repeat_search');
  await g.restoreMemoryEdit(record.id,{revisionId:edited.revisionId,expectedUpdatedAt:(await get(record.id)).updatedAt,reason:'Retract the correction.',context:ctx});
  await g.close();
  g=new GraphMemory(root,{dbPath,clock:()=>++time});
  await g.init();
  assert.equal((await get(record.id)).anchors!.find(a=>a.id===confirm.id)?.turn,3);
  assert.equal(JSON.parse(JSON.stringify((await expand(confirm.id)).results[0])).source.turn,3);
  console.log('PASS speaker-safe anchors and details, nested labels, Unicode, ambiguity, edit, restore and reopen');

  const reviewId=record.memberships[0].id;
  const review=await g.claimOrganizationJob({...scope,membershipIds:[reviewId]});
  assert(review);
  const reanchor=(turn:number)=>organizationPlanSchema.parse({operations:[{kind:'reanchor',membershipIds:[reviewId],
    reason:'Keep distinct attribution for proposal and confirmation.',
    anchors:options.anchors.map(a=>a.text==='本人确认'?{...a,turn}:a)}]});
  const switched=await g.validateOrganizationPlan(review.id,reanchor(0));
  assert(switched.anchorChanges[0].removedOrChanged.includes(confirm.id),'changing only the speaker changes the reviewed source');
  await assert.rejects(g.validateOrganizationPlan(review.id,reanchor(1)));
  const correct=await g.validateOrganizationPlan(review.id,reanchor(3));
  assert.deepEqual(correct.anchorChanges[0].removedOrChanged,[]);
  await g.commitOrganizationPlan(review.id,reanchor(3));
  const fresh=(await get(record.id)).anchors!.find(a=>a.text==='本人确认')!;
  assert.notEqual(fresh.id,confirm.id);
  assert.equal(fresh.turn,3);
  assert.equal(JSON.parse(JSON.stringify((await expand(fresh.id)).results[0])).source.role,'user');
  const twin=await g.saveMemory(content,{memberships:[scope]});
  assert.notEqual(twin.id,record.id);
  await g.mergeDuplicates(twin.id,[record.id]);
  const copied=(await get(twin.id)).anchors!.find(a=>a.text==='小船提议')!;
  assert.equal(copied.turn,0);
  assert.deepEqual(copied.details?.filter(d=>d.basis===basis).map(d=>d.turn),[0,3]);
  const swapped=await g.saveMemory(content.replace('assistant: 周五','user: 周五'),{memberships:[scope]});
  await g.mergeDuplicates(swapped.id,[twin.id]);
  assert.equal((await get(swapped.id)).anchors!.find(a=>a.text==='小船提议')!.status,'needs_review');
  console.log('PASS reanchor change preview, invalid turn rejection, identical-body carry and changed speaker review');

  const base={spaceId:'schedules',memoryType:'work'};
  const entry={memberships:[base],dimensions:['work']};
  const previous=await g.saveMemory('The original gate opens at seven.',entry);
  const newer=await g.saveMemory('Open at 08:00. East gate only.',{...entry,tags:['east']});
  const ids=[previous.memberships[0].id,newer.memberships[0].id];
  const job=await g.claimOrganizationJob({...base,membershipIds:ids});
  assert(job);
  // A synthesis formatted like a conversation still must be labeled as a note.
  const manuscript='Session date: June\nuser: Gatebriefkey opens at 08:00 in the east.';
  const plan=organizationPlanSchema.parse({operations:[{kind:'synthesize',membershipIds:ids,
    content:manuscript,reason:'Current opening hours.',profile:{title:'Gate hours',coverage:['East gate'],unknowns:['West']},
    supports:[{membershipId:ids[0],claim:'Previously seven.',context:'Historical'},
      {membershipId:ids[1],claim:'08:00',context:'East only'}]}]});
  const committed=await g.commitOrganizationPlan(job.id,plan);
  const profile=committed.createdMemoryIds[0];
  const ask={...ctx,...base,query:'Gatebriefkey',minScore:0,limit:10};
  const before=await g.conversationBrief(ask,{limit:1});
  assert.equal(before.results[0].id,profile);
  assert.equal(before.results[0].quotes[0].role,'note');
  assert.equal(before.results[0].profile?.revision,1);
  assert.equal(before.contextBudget.used,Buffer.byteLength(JSON.stringify({results:before.results})));
  const child=(await g.getMemberships(profile))[0].id;
  const authority=await g.saveMemory('The access office publishes the opening times.',entry);
  const refs=[child,authority.memberships[0].id];
  const joint=await g.claimOrganizationJob({...base,membershipIds:refs});
  assert(joint);
  const parent=(await g.commitOrganizationPlan(joint.id,organizationPlanSchema.parse({operations:[{
    kind:'synthesize',membershipIds:refs,content:'Courtyardguidekey. Office lists the gate opening at 08:00.',
    profile:{title:'Office guide',coverage:['Visitor access'],unknowns:['Holidays']},reason:'Visitor access overview.',
    supports:[{membershipId:refs[0],claim:'Gate hours',context:'East gate'},{membershipId:refs[1],claim:'Hours published by office',context:'Administration'}]
  }]}))).createdMemoryIds[0];
  await g.editMemory(newer.id,{content:'Correction. East gate opens at 09:30.',reason:'Confirmed by operator.'});
  const exposed:string[]=[];
  const after=await g.conversationBrief(ask,{limit:1,models:{review:async(q,items)=>{
    assert.equal(q,ask.query);
    exposed.push(JSON.stringify(items));return [];
  }}});
  assert((after.retrieval.withheldProfiles??0)>=1);
  const nested={...ask,query:'Courtyardguidekey',limit:1};
  const shallow=await g.conversationBrief({...nested,maxDepth:1});
  assert(!shallow.results.some(r=>r.id===newer.id),'one hop cannot reach the grandchild');
  const deep=await g.conversationBrief({...nested,limit:10,maxDepth:2},{models:{review:async(_,items)=>{
    assert(!JSON.stringify(items).includes('08:00'));return [];
  }}});
  const resolved=deep.results.find(r=>r.id===newer.id)!;
  assert(resolved&&resolved.viaProfile);
  assert.equal(resolved.viaProfile.membershipId,(await g.getMemberships(parent))[0].id);
  assert.equal(resolved.viaProfile.hops,2);
  assert.equal(resolved.viaProfile.freshness,'unknown');
  assert.equal(deep.contextBudget.used,Buffer.byteLength(JSON.stringify({results:deep.results})));
  assert(!deep.results.some(r=>r.id===profile||r.id===parent));
  assert.deepEqual(resolved.quotes.map(q=>q.role),['note']);
  console.log('PASS nested current originals, provenance, unverified state and depth limits');
  assert.equal(after.results[0].id,newer.id);
  assert(JSON.stringify(after).includes('09:30'));
  assert(!JSON.stringify(after).includes('08:00'));
  assert(exposed.length&&!exposed.join('').includes('08:00'));
  const recent=await g.conversationBrief({...ask,query:'unrelatedkeyword'},{models:{review:async(_,items)=>{
    assert(!JSON.stringify(items).includes('08:00'));return [];
  }}});
  assert(!recent.results.some(r=>r.id===profile));
  const explicit=await g.conversationBrief({...ask,nodeId:profile,maxDepth:0});
  assert.equal(explicit.results.length,0);
  assert.equal((await g.conversationBrief({...ask,domains:[]})).results.length,0);
  assert.equal((await g.conversationBrief({...ask,spaceId:'unrelated'})).results.length,0);
  assert.equal(after.contextBudget.used,Buffer.byteLength(JSON.stringify({results:after.results})));
  console.log('PASS provenance, real corrected evidence, scoped fallback, model boundaries and exact byte budgets');

  const panel={spaceId:'visitor-log',memoryType:'conversation'};
  const guide={uri:'repo:guide/walk.md',context:'public',revision:'v1'};
  const log=(text:string,withSource=false)=>{
    const {content,...opts}=organizeConversation({date,turns:[{role:'user',content:text}]},panel);
    return g.saveMemory(content,withSource?{...opts,sourceRefs:[guide]}:opts);
  };
  const address='Enter through green double doors behind Pier Seven.';
  const route=await log(address,true);
  const flyer=await log('Our festival schedule starts with a lighthouse walk.');
  for(let n=0;n<10;n++)await log('The festival schedule lists an open rehearsal for group '+n+'.');
  const routeQuery={...ctx,...panel,query:'festival schedule',minScore:0,limit:20};
  const examine=async(select:boolean,maxDepth=2,mutation?:()=>Promise<void>)=>{
    const displayed:string[]=[];
    const brief=await g.conversationBrief({...routeQuery,maxDepth},{limit:1,inspectionBudgetBytes:300,models:{
      review:async(_,topics)=>{
        const lead=topics.find(t=>t.quote.text.includes('lighthouse walk'));
        if(mutation)await mutation();
        return lead?[lead.index]:[];
      },
      inspect:async(_,rows)=>{
        displayed.push(...rows.map(r=>r[5]));
        return select?rows.filter(r=>r[5]===address).map(r=>r[0]):[];
      },
    }});
    assert.deepEqual(brief.retrieval.failed,[]);
    assert(brief.retrieval.inspection!.bytes<=300);
    assert(!JSON.stringify({brief,displayed}).includes('PRIVATE_LINK_TEXT'));
    return {displayed,brief};
  };
  // Merely adding a route to an already available document must not change
  // direct model inputs, even if the inspector declines the suggestion.
  const directoryInput=async(limit:number,minScore=0)=>{
    const input:string[]=[];
    const result=await g.conversationBrief({...routeQuery,limit,minScore},{limit:3,models:{
      embed:async texts=>{input.push(JSON.stringify(texts));return texts.map(()=>[1,0]);},
      rerank:async(_,texts)=>{input.push(JSON.stringify(texts));return texts.map(()=>0);},
      review:async(_,rows)=>{input.push(JSON.stringify(rows));return [];},
      inspect:async()=>[]
    }});
    assert.deepEqual(result.retrieval.failed,[]);
    assert.equal(input.length,3);
    return {input,results:result.results};
  };
  const complete=await directoryInput(20);
  const narrow=await directoryInput(4);
  const baseline=await examine(true);
  assert(!baseline.displayed.includes(address));
  const link=await g.upsertAssociation(route.memberships[0].id,flyer.memberships[0].id,panel.spaceId,panel.memoryType,.75,
    {reason:'PRIVATE_LINK_TEXT Directions for the scheduled walk.',context:'Arrival for the guided visit.'});
  const replayed=await directoryInput(20);
  assert.deepEqual(replayed,complete,'a path to an existing record must not contribute a second vote or reshuffle the review');
  assert.deepEqual(await directoryInput(4),narrow,'an indirect match must not displace direct matches in a full shortlist');
  // Without recent fallback an authorized graph-only original can still
  // contribute its own text to a directory with room for discovery.
  assert((await directoryInput(20,0.001)).input[0].includes(address),'a genuinely new original must remain discoverable');
  const plain=await g.search({...routeQuery,minScore:0.001});
  assert(plain.some(hit=>hit.node.id===route.id&&hit.depth===1&&hit.routes?.includes('graph')),
    'plain graph search still exposes the weighted path');
  assert(!plain.some(hit=>hit.routes?.includes('associationLead')));
  console.log('PASS direct ranking and bounded candidate inputs remain independent from graph inspection');
  const skipped=await examine(false);
  assert(skipped.displayed.includes(address));
  assert.deepEqual(skipped.brief.results,baseline.brief.results,'an edge alone cannot change selected excerpts');
  const offered=await examine(true);
  assert.equal(offered.brief.retrieval.inspection?.viaAssociation,1);
  assert.equal(offered.brief.retrieval.inspection?.additionalSources,1);
  assert.equal(offered.brief.results[0].id,route.id);
  assert.deepEqual(offered.brief.results[0].quotes,[{role:'user',turn:0,text:address}]);
  assert.equal((await examine(true,0)).brief.retrieval.inspection?.viaAssociation,undefined);
  // Changing a link while a host reviews the directory must invalidate its old panel.
  await assert.rejects(examine(true,2,async()=>{
    await g.reviewAssociationEvidence(link.id,link.evidence![0].id,'retire','The meeting point has changed.');
  }),(e:any)=>e.code==='stale_version');
  assert.equal((await examine(true)).brief.retrieval.inspection?.viaAssociation,undefined);
  assert(!(await directoryInput(20,0.001)).input[0].includes(address),'a retired connection cannot supply a new original');
  await g.reviewAssociationEvidence(link.id,link.evidence![0].id,'confirm','Reconfirmed the original directions.');
  await g.observeSource({...guide,revision:'v2',status:'present',expectedVersion:0});
  assert.equal((await examine(true)).brief.retrieval.inspection?.viaAssociation,undefined);
  assert(!(await directoryInput(20,0.001)).input[0].includes(address),'stale evidence cannot supply a graph-only original');
  await g.observeSource({...guide,status:'present',expectedVersion:1});
  assert.equal((await examine(true)).brief.retrieval.inspection?.viaAssociation,1);
  await g.editMemory(route.id,{content:(await get(route.id)).content+'\nuser: Use the other entrance now.',reason:'Revised route.'});
  assert.equal((await examine(true)).brief.retrieval.inspection?.viaAssociation,undefined);
  console.log('PASS supported directions lead to actual quotes only after selection, with depth, retirement, race and edit guards');
}finally{
  await g.close();
  await rm(root,{recursive:true,force:true});
}

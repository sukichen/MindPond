import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GraphMemory} from '../src/core/graph-memory.js';
import {organizationInput,organizationMaterial} from '../src/core/organization-material.js';
import {organizationTask} from '../src/core/organization-policy.js';
import {organizationPlanSchema} from '../src/core/host-contract.js';
import {MindPondError} from '../src/core/errors.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
process.env.ORGANIZATION_MATERIAL_BUDGET_CHARS='48000';
const root=await mkdtemp(join(tmpdir(),'pond-pages-'));
let now=Date.now();
const make=async()=>{
  const g=new GraphMemory(root,{dbPath:join(root,'test.db'),clock:()=>++now});
  await g.init();
  return g;
};
let g=await make();
const scope={spaceId:'memory',memoryType:'work'};
const options={memberships:[scope],dimensions:['work']};
const noChange={operations:[]};
const snapshot=(x:unknown)=>JSON.parse(JSON.stringify(x));
const invalid=(e:unknown)=>e instanceof MindPondError&&e.code==='invalid_input';
try{
  const long='Original. '+'When the wind rises, keep the overflow gates closed. '.repeat(9).trim();
  const repeated='Same condition.';
  const text=long+'\n'+repeated+'\n'+repeated+'\n例外 \\"🚣\\": 保持通道畅通。';
  const index={...scope,basis:long,text:'When to close the gates',summary:'Check conditions.',
    details:[{topic:'wind',basis:long},{topic:'overlap',basis:long.slice(0,120)},{topic:'duplicates',basis:repeated}]};
  const a=await g.saveMemory(text,{...options,anchors:[index]});
  const first=a.memberships[0].id;
  const test=await g.claimOrganizationJob({...scope,membershipIds:[first]});
  assert(test);
  const raw=snapshot(organizationMaterial(test)),packed=snapshot(organizationInput(test));
  assert(JSON.stringify(packed).length<JSON.stringify(raw).length);
  assert(organizationTask(test).prompt!.includes(JSON.stringify(packed)));
  const source=packed.memories[a.id],anchor=source.anchors[0];
  assert.equal(anchor.basis,1);
  assert.equal(anchor.details[0].basis,1);
  assert.equal(anchor.details[1].basis,long.slice(0,120).trim());
  assert.equal(anchor.details[2].basis,repeated);
  const spans=new Map<number,string>();
  source.content=source.content.map((s:string|[number,string])=>{
    if(typeof s==='string')return s;
    spans.set(s[0],s[1]);return s[1];
  }).join('');
  anchor.details[0].basis=spans.get(anchor.details[0].basis);
  anchor.basis=spans.get(anchor.basis);
  assert.deepEqual(source,raw.memories[a.id]);
  assert.deepEqual(snapshot(organizationMaterial(test)),raw);
  await g.releaseOrganizationJob(test.id);

  const b=await g.saveMemory('Earlier guidance for the gates.',options);
  const second=b.memberships[0].id;
  const external=await g.saveMemory('Only effective for the west canal.',options);
  const context='Except in winter. 只适用于西侧。';
  await g.upsertAssociation(first,external.memberships[0].id,scope.spaceId,scope.memoryType,.7,
    {reason:'The older limits covered one canal.',context,relation:'updates'});
  const body='Start. 🛶🌧️\n'+('西门🛟  \\"x\\"\n\t🚲').repeat(4100)+'\n尾部限制。This excludes winter.';
  assert(body.length>48000);
  const c=await g.saveMemory(body,options);
  const third=c.memberships[0].id;
  const claim={...scope,membershipIds:[first,second,third],pageSizeChars:2741};
  await assert.rejects(g.claimOrganizationJob({...scope,membershipIds:[first,third],requireAll:true}),
    e=>e instanceof MindPondError&&e.code==='material_over_budget');
  await assert.rejects(g.claimOrganizationJob({...scope,membershipIds:[third]}),
    e=>e instanceof MindPondError&&e.code==='material_over_budget');
  await assert.rejects(g.claimOrganizationJob({...claim,pageSizeChars:800}),invalid);
  const job=await g.claimOrganizationJob(claim);
  assert(job);
  assert.equal(job.members.length,3);
  const directory=organizationTask(job);
  for(const data of [long,context,'尾部限制','Earlier guidance','Only effective'])assert(!JSON.stringify(directory).includes(data));
  const read=(token?:string)=>g.organizationPage(job.id,token);
  const blocked=async()=>{
    await assert.rejects(g.validateOrganizationPlan(job.id,noChange),invalid);
    await assert.rejects(g.commitOrganizationPlan(job.id,noChange),invalid);
  };
  await blocked();
  await assert.rejects(read('fake'),invalid);
  let page:Awaited<ReturnType<typeof read>>=await read();
  assert(!page.complete);
  assert.deepEqual(await read(),page);
  await assert.rejects(g.organizationPage(job.id,page.token,async()=>{throw new Error('revoked');}),/revoked/);
  assert.deepEqual(await read(),page);
  const rebuilt=new Map<string,string>();
  const quotes=new Map<string,string>();
  let count=0,bytes=0,firstToken='',lastToken='';
  while(!page.complete){
    assert(++count<80);
    assert(JSON.stringify(page.parts).length<=claim.pageSizeChars);
    bytes+=Buffer.byteLength(JSON.stringify(page.parts));
    const fragments:Extract<Awaited<ReturnType<typeof read>>,{complete:false}>['parts']=page.parts;
    for(const f of fragments){
      const text:string=typeof f.text==='string'?f.text:f.text.map((span:string|[number,string])=>{
        if(typeof span==='string')return span;
        const key=f.id+'/'+span[0];
        quotes.set(key,(quotes.get(key)??'')+span[1]);
        return span[1];
      }).join('');
      assert.equal(Buffer.from(text).toString('utf8'),text);
      const key:string=f.kind+'/'+f.id;
      const previous:string=rebuilt.get(key)??'';
      assert.equal(f.offset,previous.length);
      rebuilt.set(key,previous+text);
    }
    if(count===1){
      firstToken=page.token;
      await g.close();
      g=await make();
      assert.deepEqual(await read(),page,'page and token survive a process restart');
      await g.renewOrganizationJob(job.id);
    }
    if(!page.more)await blocked();
    lastToken=page.token;
    const next:Awaited<ReturnType<typeof read>>=await read(lastToken);
    if(count===1||next.complete)assert.deepEqual(await read(lastToken),next);
    if(count===3)await assert.rejects(read(firstToken),invalid);
    page=next;
  }
  assert(count>10&&bytes>Buffer.byteLength(body));
  assert.deepEqual(await read(),page);
  assert.deepEqual(page.planRefs,directory.planRefs);
  assert.deepEqual(page.planRefs.map(r=>r.membershipId),job.members.map(m=>m.membership.id));
  const refs=page.planRefs;
  const short=(id:string)=>refs.find(r=>r.membershipId===id)!.ref;
  const material=organizationMaterial(job);
  assert.equal(quotes.get(a.id+'/1'),long);
  for(const [id,record] of Object.entries(material.memories)){
    const {content,...index}=record;
    assert.equal(rebuilt.get('content/'+id),content);
    const restored=JSON.parse(rebuilt.get('index/'+id)!, (key,v)=>
      typeof v==='number'&&['text','topic','basis'].includes(key)?quotes.get(id+'/'+v):v);
    assert.deepEqual(restored,snapshot(index));
  }
  for(const edge of material.associations)assert.deepEqual(JSON.parse(rebuilt.get('association/'+edge.id)!),snapshot(edge));
  for(const member of material.members)assert.deepEqual(JSON.parse(rebuilt.get('membership/'+member.membership.id)!),snapshot(member));
  assert.equal(rebuilt.get('content/'+c.id),body);
  assert.equal(rebuilt.get('content/'+external.id),'Only effective for the west canal.');
  const plan=organizationPlanSchema.parse({operations:[{kind:'associate',membershipIds:[third,second],
    relation:'updates',reason:'Scope of new guidance.',context:'In summer only.',weight:.78},
    {kind:'keep',membershipIds:[first]}]});
  await assert.rejects(g.validateOrganizationPlan(job.id,{operations:[{kind:'keep',membershipIds:[external.memberships[0].id]}]}),/outside/);
  assert((await g.validateOrganizationPlan(job.id,plan)).valid);
  const compact=structuredClone(plan);
  for(const op of compact.operations)op.membershipIds.forEach((id,i)=>{op.membershipIds[i]=short(id);});
  const invalidRef=short(second).slice(0,-1)+(short(second).endsWith('0')?'1':'0');
  const wrong=structuredClone(compact);
  wrong.operations[0].membershipIds[1]=invalidRef;
  await assert.rejects(g.validateOrganizationPlan(job.id,wrong),/outside/);
  const duplicate=structuredClone(compact);
  duplicate.operations[0].membershipIds[1]=third;
  await assert.rejects(g.commitOrganizationPlan(job.id,duplicate),/outside/);
  assert.deepEqual((await g.validateOrganizationPlan(job.id,compact)).operations,plan.operations);
  assert.equal(compact.operations[0].membershipIds[0],short(third),'do not mutate the caller');
  const result=await g.commitOrganizationPlan(job.id,compact);
  assert.deepEqual(await g.commitOrganizationPlan(job.id,plan),result);
  await assert.rejects(read(),/completed/);
  const replacement=await g.claimOrganizationJob({...claim,leaseMs:10000});
  assert(replacement);
  assert.notDeepEqual(organizationTask(replacement).planRefs,refs);
  await assert.rejects(g.organizationPage(replacement.id,lastToken),invalid);
  const old=await g.organizationPage(replacement.id);
  assert(!old.complete);
  await g.editMemory(a.id,{content:text+'\nCorrection.',reason:'New source revision.'});
  await assert.rejects(g.organizationPage(replacement.id,old.token),/stale_snapshot/);
  await g.releaseOrganizationJob(replacement.id);
  const expiring=await g.claimOrganizationJob({...claim,leaseMs:10000});
  assert(expiring);
  await g.organizationPage(expiring.id);
  now+=10001;
  await assert.rejects(g.organizationPage(expiring.id),/expired/);
  console.log('Verified lossless packing, acknowledged pages, complete association context, replay, restart, expiry and scope checks.',{count,bytes});
}finally{
  await g.close();
  await rm(root,{recursive:true,force:true});
}

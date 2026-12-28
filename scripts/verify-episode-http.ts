/** Signed HTTP continuations use the current grants and transport identity.
 * All material, identities and keys are ephemeral, on a loopback test server. */
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GraphMemory} from '../src/core/graph-memory.js';
import {signContextToken,verifyContextToken,type TrustedTokenInput} from '../src/core/trust.js';
import {testWeb} from './helpers/web-fixture.js';

process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.EMBEDDING_ZH_ENABLED='false';
process.env.MINDPOND_SEMANTIC_BUILD='off';
const dir=await mkdtemp(join(tmpdir(),'mindpond-episode-web-'));
const db=join(dir,'library.db');
const key=()=>randomBytes(32).toString('hex');
const secret=key(),api=key(),operator=key();
const cue='潮声回廊',situation=[{key:'purpose',value:'馆藏清点'}];
const admin={v:1 as const,principal:'manager',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};

async function seed(){
  const graph=new GraphMemory('.',{dbPath:db});
  try{
    await graph.init();
    const {settings}=await graph.manageEpisodes({action:'status'},admin);
    await graph.manageEpisodes({action:'configure',expected:settings.revision,enabled:true,hops:1,capture:false,halfLifeDays:0},admin);
    const add=async(body:string,trigger:string)=>{
      const {id}=await graph.saveMemory(body,{memberships:[{spaceId:'library',memoryType:'reference'}]});
      const n=await graph.getNodeById(id,{trackAccess:false});assert(n);
      const [m]=await graph.getMemberships(id,{activeOnly:true});
      const point=await graph.manageEpisodes({action:'record',key:id,reason:'Reviewed at the archive.',cues:[trigger],
        members:[{nodeId:id,membershipId:m.id,updatedAt:n.updatedAt}]},admin);
      return {id,updatedAt:n.updatedAt,point};
    };
    const a=await add('The catalogue stays beside the return desk.',cue);
    const b=await add('The night key is on the top shelf.','秋日会场');
    await graph.manageEpisodes({action:'link',from:a.point.id,to:b.point.id,fromVersion:a.point.revision,toVersion:b.point.revision,
      conditions:situation,prior:.6,reason:'The cabinet needs to be opened for inventory.'},admin);
    return {a:a.id,b:b.id,window:[a,b].map(({id,updatedAt})=>({id,updatedAt}))};
  }finally{await graph.close();}
}
try{
  const {a,b,window}=await seed();
  await using web=await testWeb(db,{MEMORY_CONTEXT_SECRET:secret,MEMORY_API_KEY:api,MEMORY_OPERATOR_KEY:operator,
    MINDPOND_EMBEDDING_MODE:'text',MINDPOND_SEMANTIC_BUILD:'off'});
  const alice:TrustedTokenInput={principal:'reader-a',agentId:'catalogue',runtimeId:'desk',credentialId:'one',
    domains:[{kind:'personal',id:'default'}]};
  const bob={...alice,principal:'reader-b'};
  const auth=verifyContextToken(signContextToken(alice,secret),secret);
  assert.equal(auth.agentId,undefined);assert.equal(auth.runtimeId,undefined);
  assert.equal(auth.credentialId,undefined);
  async function post(path:string,body:unknown,user?:TrustedTokenInput,expect=200){
    const headers:Record<string,string>={'content-type':'application/json','x-api-key':api};
    if(user)headers['x-mindpond-context']=signContextToken(user,secret);
    else headers['x-operator-key']=operator;
    const response=await fetch(web.base+'/api/memory/'+path,{method:'POST',headers,body:JSON.stringify(body)});
    const data=await response.json() as any;
    assert.equal(response.status,expect,JSON.stringify(data).slice(0,250));
    assert.equal(data.ok,expect===200);
    return data;
  }
  await post('episodes',{action:'status'},alice,403);
  await post('episodes',{action:'choiceReplay'},alice,403);
  const browse={action:'graph',view:{kind:'browse'},window};
  await post('episodes',browse,alice,403);
  assert.equal((await post('episodes',browse)).links.length,1);
  assert.equal((await post('episodes',{action:'choiceReplay'})).tasks,0);
  assert.equal((await post('episodes',{action:'status'})).counts.active,2);
  const task={query:cue,situation,runId:'inventory-1',hostId:'common-host'};
  const main=await post('search',{...task,limit:1},alice);
  assert.equal(main.results.length,1);
  assert.equal(main.results[0].id,a);
  const follow={recallId:main.recallId,supplement:'episode'};
  for(const user of [bob,{...alice,domains:[]},{...alice,runtimeId:'van'},{...alice,nativeChatId:'unrelated'},
     {...alice,sessionId:'elsewhere'},{...alice,credentialId:'two'},{...alice,roleBindingEpoch:2},{...alice,expiresAt:Date.now()-1000}]){
    await post('supplement',follow,user,403);
  }
  await post('supplement',{...follow,domains:[]},alice,403);
  await post('supplement',{...follow,domains:'[]'},alice,400);
  await post('supplement',follow,undefined,403);
  for(const maxGroups of [0,9,2.5,null,'2'])await post('supplement',{...follow,maxGroups},alice,400);
  await post('supplement',{...follow,maxGroups:3},bob,403);
  const extra=await post('supplement',{...follow,maxGroups:3},alice);
  assert.equal(extra.results.length,1);
  assert.equal(extra.results[0].id,b);
  assert(!('routes' in extra.results[0]));
  const evidence=async(id:string)=>{
    const receipt=await post('episodes',{action:'receipt',recallId:id});
    const p=receipt.paths.find((x:{nodeId:string})=>x.nodeId===b);
    assert(p);return p;
  };
  assert.equal((await evidence(extra.recallId)).weight,.6);
  const trace={...browse,view:{kind:'trace',recallId:extra.recallId,nodeId:b}};
  await post('episodes',trace,alice,403);
  const path=await post('episodes',trace);
  assert.equal(path.links[0].currentWeight,.6);
  assert(!JSON.stringify(path).includes('inventory-1'));
  assert.equal((await post('episodes',{...trace,window:window.slice(1)})).points.length,0);
  const locate={...trace,window:[],view:{...trace.view,locate:'memories'}};
  await post('episodes',locate,alice,403);
  const restored=await post('episodes',locate);
  assert.deepEqual(restored.trace,path.trace);
  assert.equal(restored.located.length,2);
  assert(!JSON.stringify(restored).includes('inventory-1'));
  assert.equal((await post('episodes',{...locate,memoryType:'reference'})).points.length,0);
  await post('episodes',{...browse,view:{kind:'browse',locate:'memories'}},undefined,400);
  const rating={action:'rate',recallId:extra.recallId,nodeId:b,vote:'helped',confirmed:true};
  await post('episodes',rating,alice,403);
  await post('episodes',rating);
  const revised=await post('episodes',trace);
  assert.equal(revised.trace.strength,path.trace.strength);
  assert(revised.links[0].currentWeight>.6);
  const [next,other]=await Promise.all([
    post('search',{...task,runId:'inventory-2'},{...alice,runtimeId:'desk-2'}),
    post('search',task,bob)
  ]);
  assert((await evidence(next.recallId)).weight>.6);
  const untouched=await evidence(other.recallId);
  assert.equal(untouched.weight,.6);
  assert(untouched.canVote);
  assert.equal((await post('search',{query:cue},bob)).results.length,1);
  assert.equal((await post('search',{...task,episodes:false},alice)).results.length,0);
  console.log('PASS episodes — signed HTTP grants, session isolation and independent feedback');
}finally{
  await rm(dir,{recursive:true,force:true});
}

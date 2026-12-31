import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {Tool} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {memoryCatalog,type MemoryCatalog} from '../src/core/role-memory-catalog.js';
import {MEMORY_CAPABILITY_CONTRACT} from '../src/core/memory-capability-contract.js';
import {testRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';
import {expectedLean} from './helpers/lean-contract.js';

// Allow only specific presentation differences from SDK discovery. Compare
// every other field including annotations, custom patterns and nested limits.
function contract(tool:Tool){
  return JSON.parse(JSON.stringify(tool,function(key,value){
    if(key==='description'&&typeof value==='string'||key==='$schema')return;
    if(key==='pattern'&&(this.format==='date'&&value===z.toJSONSchema(z.iso.date()).pattern||
      this.format==='uuid'&&value===z.toJSONSchema(z.uuid()).pattern))return;
    return value;
  }));
}
const bytes=(v:unknown)=>Buffer.byteLength(JSON.stringify(v));
assert.throws(()=>memoryCatalog('unknown'));
delete process.env.MINDPOND_MEMORY_CATALOG;
assert.equal(memoryCatalog(),'compact');
process.env.MINDPOND_MEMORY_CATALOG='core';
assert.equal(memoryCatalog(),'core');
assert.equal(memoryCatalog('full'),'full');
delete process.env.MINDPOND_MEMORY_CATALOG;

const f=await testRole();
const expected=[...new Set(MEMORY_CAPABILITY_CONTRACT.flatMap(c=>[...c.public]))].sort();
const complete=new Map<string,Tool>(),schemas=new Map<string,unknown>();
async function check(catalog:MemoryCatalog){
  const service=createOwnerMemoryServer(f.graph,{trusted:f.host,catalog:catalog==='compact'?undefined:catalog});
  const client=new Client({name:'memory-catalog-test',version:'1'});
  const [x,y]=InMemoryTransport.createLinkedPair();
  const invoke=(name:string,args:Record<string,unknown>={})=>client.callTool({name,arguments:args,_meta:{'ai.opencode/sessionID':'demo'}});
  const call=async(name:string,args:Record<string,unknown>={})=>toolJson(await invoke(name,args),'ok');
  const reject=async(name:string,args:Record<string,unknown>)=>assert.equal((await invoke(name,args)).isError,true,name);
  try{
    await Promise.all([service.server.connect(x),client.connect(y)]);
    const {tools,nextCursor}=await client.listTools();
    assert(!nextCursor);
    assert.deepEqual((await client.listTools()).tools,tools);
    const names=tools.map(t=>t.name);
    const index=await call('memory_capabilities'),detail=await call('memory_capabilities',{detail:true});
    const lean=await call('memory_capabilities',{detail:false});
    assert.deepEqual(index,catalog==='full'?detail:lean);
    assert.deepEqual([...detail.directTools].sort(),[...names].sort());
    assert.deepEqual(lean.directTools,detail.directTools);
    assert.deepEqual(lean.actions,detail.actions.map(({name}:{name:string})=>({name})));
    assert.deepEqual(lean.capabilities,detail.capabilities.map(({family,routes}:any)=>({family,routes})));
    assert(detail.actions.every((a:any)=>a.description)&&detail.administrativeOnly.length);
    assert(bytes(lean)<bytes(detail)/2);
    assert.deepEqual([...names,...lean.actions.map((a:any)=>a.name)].sort(),expected);
    for(const t of tools){
      if(catalog==='full')complete.set(t.name,t);
      else if(catalog==='lean')assert.deepEqual(contract(t),contract(expectedLean(complete.get(t.name)!)),t.name);
      else assert.deepEqual(contract(t),contract(complete.get(t.name)!),t.name);
      if(t.name==='memory_search'||t.name==='memory_brief'){
        assert.match(t.description!,/what to find/);
        const help=(t.inputSchema.properties?.situation as {description:string}).description;
        for(const cue of ['Exact','1-3','purpose','environment','constraints'])assert(help.includes(cue));
      }
    }
    if(catalog==='compact'||catalog==='lean')assert.deepEqual(names,[...complete.keys()]);
    if(catalog==='core'){
      assert(!names.includes('memory_save')&&names.includes('memory_action'));
      assert.match(client.getInstructions()!,/unlisted/);
    }
    for(const tool of expected){
      if(tool==='memory_action')continue;
      const desc=await call('memory_action',{tool,describe:true});
      assert(desc.description&&desc.inputSchema?.properties);
      if(catalog==='full')schemas.set(tool,desc);
      else assert.deepEqual(desc,schemas.get(tool),tool);
    }
    const curator={tool:'memory_curator',describe:true};
    const all=await call('memory_action',curator),base=all.inputSchema.properties;
    assert.deepEqual(await call('memory_action',{...curator,arguments:{action:'feedback'}}),all);
    const covered=new Set(['action']);
    for(const action of base.action.enum){
      const item=await call('memory_action',{...curator,arguments:{forAction:action}});
      assert.deepEqual(await call('memory_action',{tool:curator.tool,arguments:{action:'describe',forAction:action}}),item);
      const {properties,required,additionalProperties}=item.inputSchema;
      assert.equal(item.name,curator.tool);
      assert.deepEqual(properties.action.enum,[action]);
      assert.equal(additionalProperties,false);
      assert(required.includes('action'));
      for(const key of Object.keys(properties))if(key!=='action'){
        assert.deepEqual(properties[key],base[key],action+' '+key);
        covered.add(key);
      }
      if(action==='feedback_review'){
        assert.deepEqual(required,['action','reviewId']);
        assert.deepEqual(Object.keys(properties),['action','reviewId','checks','verdict','reason']);
        assert(bytes(item)<bytes(all)/6);
      }
      if(action==='field_propose')assert.deepEqual(required,['action','jobId','drafts']);
      if(!['validate','propose'].includes(action))assert(!properties.plan);
    }
    assert.deepEqual([...covered].sort(),Object.keys(base).sort());
    for(const args of [{forAction:'toString'},{forAction:'__proto__'},{forAction:null},{forAction:'feedback',reviewId:'invalid'}])
      await reject('memory_action',{...curator,arguments:args});
    await reject('memory_action',{tool:'memory_curator',arguments:{forAction:'feedback'}});
    const knowledge={tool:'memory_knowledge',describe:true};
    const contractAll=await call('memory_action',knowledge),library=contractAll.inputSchema.properties;
    const fields=new Set(['action']);
    for(const action of library.action.enum){
      const item=await call('memory_action',{...knowledge,arguments:{forAction:action}});
      assert.deepEqual(await call('memory_action',{tool:knowledge.tool,arguments:{action:'describe',forAction:action}}),item);
      const {properties,required,additionalProperties}=item.inputSchema;
      assert.equal(item.name,knowledge.tool);
      assert.deepEqual(properties.action.enum,[action]);
      assert.equal(additionalProperties,false);
      assert(required.includes('action'));
      for(const key of Object.keys(properties))if(key!=='action'){
        assert.deepEqual(properties[key],library[key],action+' '+key);
        fields.add(key);
      }
      if(action==='profile')assert.deepEqual(Object.keys(properties),['action']);
      if(action==='propose_profile')assert.deepEqual(required,['action','base','profile']);
      if(action==='save')assert.deepEqual(required,['action','kind','title','body','expectedRevision']);
      if(action==='observe'){
        assert.deepEqual(required,['action','key','observation']);
        assert(bytes(item)<bytes(contractAll)/2);
      }
    }
    assert.deepEqual([...fields].sort(),Object.keys(library).sort());
    for(const [kind,topic,absent] of [['office','directory','workflow'],['project','workflow','directory'],['role','constraint','directory']]){
      const space=kind+':fictional'; // Static help, never a new grant.
      const help=await call('memory_action',{...knowledge,arguments:{forAction:'observe',space}});
      const {properties,required}=help.inputSchema;
      assert(required.includes('space'));
      assert.deepEqual(await call('memory_action',{...knowledge,arguments:{action:'observe',forAction:'observe',space}}),help);
      assert.equal(properties.space.const,space);
      const topics=properties.observation.properties.topic.enum;
      assert(topics.includes(topic)&&!topics.includes(absent));
    }
    for(const args of [{forAction:'toString'},{forAction:'__proto__'},{forAction:null},{forAction:'profile',roleId:'other'},
      {forAction:'list',action:'save'},{forAction:'get',space:'role:x'},{forAction:'observe',space:'project:'},{forAction:'observe',space:'bad:x'},
      {forAction:'observe',space:null},{forAction:'observe',space:123}])
      await reject('memory_action',{...knowledge,arguments:args});
    await reject('memory_action',{tool:knowledge.tool,arguments:{forAction:'profile'}});
    for(const {tool} of [curator,knowledge]){
      const nested={tool,arguments:{action:'describe'}};
      assert.deepEqual(await call('memory_action',nested),await call('memory_action',{tool,describe:true}));
      await reject('memory_action',{...nested,describe:false});
      await reject('memory_action',{tool,arguments:{action:'describe',id:'unused'}});
      await reject('memory_action',{tool,arguments:{action:'describe',forAction:'save',body:'never write'}});
    }
    const length=bytes(tools),original=bytes([...complete.values()]);
    if(catalog!=='full')assert(length<original*({compact:.8,core:.4,lean:.7}[catalog]),'Review the wire cost before expanding default discovery');
    await reject('memory_search',{query:''});
    await reject('memory_brief',{task:'x'.repeat(10001)});
    await reject('memory_identity',{diagnosticId:'invalid-uuid'});
    await reject('memory_search',{query:'calendar',asOf:'2025-02-29'});
    await reject('memory_action',{tool:'memory_search',arguments:{query:'calendar',asOf:'2025-02-29'}});
    await reject('memory_search',{query:'scope',roleId:f.roleId});
    await reject('memory_brief',{query:'missing task'});
    await reject('memory_action',{tool:'memory_action',describe:true});
    await reject('memory_action',{tool:'memory_save',arguments:{content:'forbidden',idempotencyKey:'bad',domain:{kind:'personal',id:'default'}}});
    const dispatch=(tool:string,args:Record<string,unknown>)=>names.includes(tool)?call(tool,args):call('memory_action',{tool,arguments:args});
    const args={content:'Archive calendar '+catalog,idempotencyKey:'catalog-'+catalog};
    const saved=await dispatch('memory_save',args);
    assert.equal(saved.owner.id,f.roleId);
    assert.equal((await call('memory_action',{tool:'memory_save',arguments:args})).id,saved.id);
    const recalled=await call('memory_search',{query:args.content,asOf:'2024-02-29',limit:10});
    assert(recalled.results.some((r:any)=>r.id===saved.id));
    assert.equal((await call('memory_get',{nodeId:saved.id})).content,args.content);
    const report={reportId:'report-'+catalog,recallId:recalled.recallId,task:'Check catalog',outcome:'completed',
      observations:[{memoryId:saved.id,disposition:'used',reason:'Verified original'}]};
    const invalid={...report,coUses:[{memoryIds:[saved.id],spaceId:'a',memoryType:'b',reason:'r',context:'c'}]};
    if(names.includes('memory_use_report'))await reject('memory_use_report',invalid);
    await reject('memory_action',{tool:'memory_use_report',arguments:invalid});
    assert(await dispatch('memory_use_report',report));
    console.log('PASS catalog',catalog,names.length,'direct',expected.length,'total',length,'bytes',bytes(index),'directory bytes');
  }finally{await client.close();await service.close();}
}
try{for(const mode of ['full','compact','core','lean'] as const)await check(mode);}
finally{await f[Symbol.asyncDispose]();}

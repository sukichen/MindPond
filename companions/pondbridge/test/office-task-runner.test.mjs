import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import test from 'node:test';
import {OfficeTaskRunner} from '../src/office-task-runner.mjs';
import {Store} from '../src/store.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
function fixture(t){
  const dir=mkdtempSync('/tmp/pond-office-runner-');
  const store=new Store(dir);
  const role={id:'reviewer',name:'Reviewer',mindpondId:'remote-reviewer',session:'existing-private-chat',engine:'codex',model:'fixture',status:'active'};
  const source='export const snapshot = "测试";',calls=[];
  const data={snapshot:source,bindingId:'binding',reportLost:false,shouldStop:false,created:0,runs:0,result:'No checks run. See the frozen snapshot.'};
  const execution={id:randomUUID(),taskId:'existing-task',officeId:'studio',roleId:role.mindpondId,
    state:'queued',taskRevision:2,bindingId:'binding',bindingEpoch:1,source:{materialId:'frozen',sha256:digest(source)}};
  const engine={
    async create(input){
      assert.equal(input.model,'fixture');assert.equal(input.roleId,undefined);
      if(data.writerBusy)throw Error('Thread already has an active writer');
      data.created++;return 'isolated-model-chat';
    },
    async verifyReviewSession(session){assert.equal(session,'isolated-model-chat');},
    async run({session,tools,text,signal,onDelta}){
      assert.equal(session,'isolated-model-chat');assert.equal(tools,null);signal.throwIfAborted();
      assert.equal(JSON.parse(text.slice(text.indexOf('\n')+1)).snapshot,source);
      data.history=JSON.parse(text.slice(text.indexOf('\n')+1)).history;
      data.runs++;onDelta('Observed output');
      if(data.blockUntilStop){
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
        throw Object.assign(Error('Engine stopped'),{confirmed:data.confirmedStop});
      }
      return data.result;
    }
  };
  const roles={require(account){if(account!=='owner')throw Error('unauthorized');},get:id=>id===role.id?role:null,all:()=>[role],
    locks:new Set(),provisioning:new Set(),adapter:()=>engine,office:{async call(actor,name,args,kind,_,{signal}={}){
      signal?.throwIfAborted();
      calls.push({name,kind,args});
      assert.equal(actor.session,'existing-private-chat');
      if(name==='memory_brief'){
        assert.equal(kind,'memory');assert.equal(args.officeId,'studio');
        return {owner:{kind:'agent',id:role.mindpondId},results:[{owner:{kind:data.private?'agent':'office',id:'studio'},id:'record',partial:true,excerpt:'past'}]};
      }
      if(name==='memory_identity')return {identity:{roleId:role.mindpondId,bindingId:data.bindingId,bindingEpoch:1}};
      if(name==='office_material'){
        assert.equal(args.materialId,execution.source.materialId);
        return {manifest:{id:'frozen',sha256:digest(source),bytes:Buffer.byteLength(source),office_id:'studio'},
          chunk:{number:0,content:data.snapshot},nextNumber:null};
      }
      assert.equal(name,'office_task_execution');assert.equal(args.officeId,'studio');
      if(args.action==='next')return {execution};
      if(args.action==='report_handoff')return {handoff:{outcome:args.outcome,at:Date.now()}};
      assert.equal(args.executionId,execution.id);assert.match(args.runKey,/^[0-9a-f-]{36}$/);
      if(args.action==='claim')return {execution:{...execution,state:'claimed'},task:{id:execution.taskId,ownerId:role.mindpondId,title:'Check',goal:'Report',acceptance:'Explain',guidance:data.guidance}};
      if(args.action==='status')return {execution:{...execution,state:'claimed'},shouldStop:data.shouldStop};
      if(args.action==='submit'){
        assert.equal(args.report,data.result);
        if(data.reportLost)throw Error('network interrupted after submit');
        return {execution:{state:'submitted',resultMaterialId:'review-report'}};
      }
      if(args.action==='stopped')assert.equal(args.failure,'interrupted');
      return {execution:{state:args.action}};
    }}};
  const bridge={roles,active:new Map()};
  const makeRunner=()=>new OfficeTaskRunner({bridge,store,pollMs:10});
  const runner=makeRunner();
  const configure=(enabled=true)=>runner.configure('owner',{enabled,routes:[{officeId:'studio',roleId:role.id}],
    timeoutSeconds:30,maxConcurrent:1,expectedRevision:runner.settings().revision});
  async function launch(){
    await runner.tick();
    return runner.active.get(execution.id)?.promise;
  }
  t.after(async()=>{await runner.close();store.close();rmSync(dir,{recursive:true,force:true});});
  return {runner,makeRunner,configure,launch,calls,data,role,roles,execution,bridge,store};
}

test('Office runner is opt-in and owner-only; a lost delivery receipt retries only the same report',async t=>{
  const f=fixture(t);
  assert.throws(()=>f.runner.view('visitor'),/unauthorized/);
  await f.runner.tick();assert.deepEqual(f.calls,[]);
  f.configure();f.data.reportLost=true;
  await f.launch();
  const job=f.runner.get(f.execution.id);
  assert.equal(job.state,'receipt_pending');assert.equal(f.data.runs,1);
  assert.equal(f.runner.view('owner').jobs[0].report,undefined);
  assert.equal(f.runner.view('owner').jobs[0].runKey,undefined);
  assert.equal(f.roles.locks.size,0);
  f.data.reportLost=false;
  await f.runner.action('owner',{action:'retry_receipt',id:job.id});
  assert.equal(f.runner.get(job.id).state,'submitted');
  assert.equal(f.data.runs,1);
  assert.deepEqual(f.calls.filter(call=>call.args.action==='submit').map(call=>call.args.runKey),[job.runKey,job.runKey]);
  await f.runner.tick();assert.equal(f.data.runs,1);
});

test('snapshot mismatch or role mismatch never opens a model session',async t=>{
  for(const [field,value,reason] of [
    ['snapshot','changed source','source_unavailable'],['bindingId','rebound','scope_changed']
  ]){
    const f=fixture(t);f.data[field]=value;f.configure();
    await f.launch();
    assert.equal(f.data.created,0);assert.equal(f.data.runs,0);
    assert.equal(f.runner.get(f.execution.id).failure,reason);
    assert(f.calls.some(call=>call.args.action==='failed'));
  }
});

test('a busy role reports a skip without taking the task, and can claim after releasing its local lock',async t=>{
  const f=fixture(t),other={...f.role,id:'another',mindpondId:'another-remote'};
  const lookup=f.roles.get,call=f.roles.office.call;
  const otherCalls=[];
  f.roles.get=id=>id===other.id?other:lookup(id);
  f.roles.office.call=(actor,...args)=>{
    if(actor!==other)return call(actor,...args);
    otherCalls.push(args[1].action);
    return Promise.resolve({execution:null});
  };
  f.runner.configure('owner',{enabled:true,routes:[{officeId:'studio',roleId:f.role.id},{officeId:'studio',roleId:other.id}],
    timeoutSeconds:30,maxConcurrent:1,expectedRevision:f.runner.settings().revision});
  f.roles.locks.add(f.role.id);
  await f.runner.tick();await f.runner.tick();
  assert.equal(f.data.created,0);
  assert.equal(f.runner.active.size,0);
  assert.deepEqual(f.calls.filter(call=>call.args.action==='report_handoff').map(call=>call.args),[{
    action:'report_handoff',officeId:'studio',taskId:f.execution.taskId,expectedRevision:2,outcome:'host_busy'
  }]);
  assert.equal(f.runner.view('owner').pollErrors[0].outcome,'host_busy');
  assert.deepEqual(otherCalls,['next','next'],'an occupied role does not prevent checking the next role');
  f.roles.locks.delete(f.role.id);
  await f.launch();
  assert.equal(f.runner.get(f.execution.id).state,'submitted');
  assert.deepEqual(f.runner.view('owner').pollErrors,[]);
});

test('an active native writer is classified without opening another turn',async t=>{
  const f=fixture(t);f.configure();f.data.writerBusy=true;
  await f.launch();
  assert.equal(f.runner.get(f.execution.id).failure,'writer_busy');
  assert.equal(f.data.runs,0);
  assert.equal(f.calls.find(call=>call.args.action==='failed').args.failure,'writer_busy');
});

test('a stop fences delivery and reports whether the engine confirmed interruption',async t=>{
  for(const confirmedStop of [true,false]){
    const f=fixture(t);f.data.blockUntilStop=true;f.data.confirmedStop=confirmedStop;f.configure();
    await f.runner.tick();
    const completed=f.runner.active.get(f.execution.id).promise;
    while(!f.data.runs)await new Promise(resolve=>setTimeout(resolve,1));
    f.data.shouldStop=true;
    const keepAlive=setTimeout(()=>{},100);
    try{await completed;}finally{clearTimeout(keepAlive);}
    assert.equal(f.runner.get(f.execution.id).state,confirmedStop?'stopped':'failed');
    assert.equal(f.runner.get(f.execution.id).failure,confirmedStop?'interrupted':'stop_unconfirmed');
    assert(!f.calls.some(call=>call.args.action==='submit'));
  }
});

test('an interrupted attempt is reconciled after restart without opening a new model turn',async t=>{
  const f=fixture(t);f.configure();
  f.runner.save({id:f.execution.id,taskId:f.execution.taskId,officeId:'studio',roleId:f.role.id,
    runKey:randomUUID(),originalSession:f.role.session,engine:f.role.engine,state:'running'});
  await f.runner.close();
  const reopened=f.makeRunner();t.after(()=>reopened.close());
  await reopened.tick();
  assert.equal(reopened.get(f.execution.id).state,'failed');
  assert(f.calls.some(call=>call.args.action==='failed'&&call.args.failure==='interrupted'));
  assert.equal(f.data.created,0);
});

test('review gets only office evidence and rejects mixed scopes',async t=>{
  for(const deny of [false,true]){
    const f=fixture(t);
    f.configure();f.data.private=deny;f.data.guidance={memory:{arguments:{task:'review'}}};
    await f.launch();
    assert.equal(f.data.runs,deny?0:1);
    if(!deny)assert.equal(f.data.history.records[0].excerpt,'past');
  }
});

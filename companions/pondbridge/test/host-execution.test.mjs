import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {Store} from '../src/store.mjs';
import {HostExecution} from '../src/host-execution.mjs';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function fixture(t){const dir=mkdtempSync('/tmp/pondbridge-host-run-'),store=new Store(dir),jobs=new HostExecution(store);t.after(async()=>{await jobs.close();store.close();rmSync(dir,{recursive:true,force:true});});return {dir,store,jobs};}
test('host execution deduplicates side effects, returns long output pages, persists receipts and enforces job ownership',async t=>{
 const {dir,jobs}=fixture(t),signal=new AbortController().signal,role={id:'host-role'};
 const args={command:'printf x >> counter; head -c 75000 /dev/zero | tr "\\0" a'};
 const first=await jobs.run(role,'owner','run-1',args,signal,dir);assert.equal(first.exitCode,0);assert.equal(first.output.length,60000);
 const repeat=await jobs.run(role,'owner','run-1',args,signal,dir);assert.equal(repeat.jobId,first.jobId);assert.equal(readFileSync(dir+'/counter','utf8'),'x');
 const tail=await jobs.process(role.id,'owner',{jobId:first.jobId,offset:first.nextOffset});assert.equal(tail.output.length,15000);
 await assert.rejects(jobs.process(role.id,'guest',{jobId:first.jobId}),/没有获授权/);
 await assert.rejects(jobs.process('other','owner',{jobId:first.jobId}),/没有获授权/);
});
test('background tasks survive the turn signal, can be polled and explicitly cancelled',async t=>{
 const {dir,jobs}=fixture(t),controller=new AbortController();
 const result=await jobs.run({id:'a'},'owner','run-bg',{command:'printf started; sleep 60',background:true},controller.signal,dir);assert.equal(result.status,'running');controller.abort();
 await wait(60);assert.equal((await jobs.process('a','owner',{jobId:result.jobId})).status,'running');
 const stopped=await jobs.process('a','owner',{jobId:result.jobId,operation:'stop'});assert.equal(stopped.status,'cancelled');assert.match(stopped.output,/started/);
});
test('foreground cancellation kills the process and stores an interrupted result',async t=>{
 const {dir,jobs}=fixture(t),controller=new AbortController();
 const work=jobs.run({id:'a'},'owner','run-cancel',{command:'sleep 60'},controller.signal,dir);await wait(40);controller.abort();assert.equal((await work).status,'cancelled');
});
test('restart marks running jobs interrupted without replaying the command',async t=>{
 const {dir,store,jobs}=fixture(t);await jobs.recovery;
 const job={id:'Hfake',roleId:'a',owner:'owner',operation:'interrupted-operation',status:'running',cwd:dir,output:'partial'};jobs.save(job);
 const recovered=new HostExecution(store);await recovered.recovery;assert.equal(recovered.get('a','owner','Hfake').status,'interrupted');await recovered.close();
});

/** Tests for opt-in host adapters. All files and events are synthetic. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {appendFile,link,mkdir,mkdtemp,readFile,readdir,rename,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {codexCompactEvent} from '../src/integrations/codex-compaction.js';
import {compactText,compactSender,type CompactSender} from '../src/integrations/compact-host.js';
import {verifyHostSession} from '../src/integrations/host-correlation.js';
import {officeConnection} from '../src/integrations/office-connection.js';
import {prepareRoleClientBundle,roleClientLaunch} from '../src/integrations/role-client-bundle.js';

const root=await mkdtemp(join(tmpdir(),'compact-host-'));
const config={url:'https://example.invalid/site/mcp',tokenEnv:'SYNTHETIC_MINDPOND_COMPACT'};
const token=randomUUID();
const line=(type:string,payload:unknown)=>JSON.stringify({type,payload})+'\n';
const compact=(message:string)=>line('compacted',{message,replacement_history:[{text:'private'}]});
const callLog:{phase:string;id:string;text?:string}[]=[];
const sender:CompactSender={
  async begin(id){callLog.push({id,phase:'begin'});return randomUUID();},
  async end(id,_ticket,text){callLog.push({phase:'end',id,text});},
  async cancel(id){callLog.push({id,phase:'cancel'});}
};

async function codex(){
  const sessions=join(root,'sessions','2026','02','12'),local=join(root,'mindpond-compact');
  await mkdir(sessions,{recursive:true});
  const session_id=randomUUID(),turn_id=randomUUID();
  const path=join(sessions,'rollout-2026-02-12T13-11-55-'+session_id+'.jsonl');
  const init=line('session_meta',{id:session_id,base_instructions:'private'})+compact('OLD');
  const hook=(after=false,override={})=>codexCompactEvent(config,{session_id,turn_id,trigger:'manual',transcript_path:path,
    hook_event_name:after?'PostCompact':'PreCompact',...override},root,sender);
  await writeFile(path,init);
  await hook(true);
  for(const invalid of [{trigger:'unrelated'},{agent_id:'child'},{agent_type:'child'},{session_id:'bad'},{turn_id:''}])
    await hook(false,invalid);
  assert.equal(callLog.length,0);
  await hook();
  const file=join(local,(await readdir(local))[0]);
  const meta=await readFile(file,'utf8');
  for(const s of [path,session_id,turn_id,'OLD','private','instructions','example.invalid'])assert(!meta.includes(s));
  if(process.platform!=='win32')assert.equal((await stat(file)).mode&0o777,0o600);
  await appendFile(path,line('response_item',{message:'user content'})+compact('New, verified record'));
  await hook(true,{turn_id:randomUUID()});await hook(true,{trigger:'auto'});
  assert.equal(callLog.length,1);
  await hook(true);await hook(true);
  assert.deepEqual(callLog.at(-1),{phase:'end',id:session_id,text:'New, verified record'});
  assert.equal(callLog.length,2);assert.deepEqual(await readdir(local),[]);
  await hook();
  await Promise.all([hook(true),wait(40).then(()=>appendFile(path,compact('late flush')))]);
  assert.equal(callLog.at(-1)?.text,'late flush');
  const reject=async(write:()=>Promise<unknown>,override={})=>{
    const n=callLog.length;await hook(false,override);await write();await hook(true,override);
    assert.deepEqual(callLog.slice(n).map(c=>c.phase),['begin','end']);
    assert.equal(callLog.at(-1)?.text,undefined);
  };
  await reject(()=>appendFile(path,compact('')+line('response_item',{message:'never use'})));
  await reject(()=>appendFile(path,compact('one')+compact('two')));
  await reject(()=>appendFile(path,'bad json\n'+compact('after malformed')));
  await reject(()=>appendFile(path,'x'.repeat(8*1024*1024)+compact('large')));
  await reject(async()=>{await rename(path,path+'.previous');await writeFile(path,init+compact('replacement'));});
  await reject(async()=>{},{transcript_path:null});
  await writeFile(path,line('session_meta',{id:randomUUID()}));await reject(()=>appendFile(path,compact('another thread')));
  const outside=join(root,'rollout-2026-02-12T13-11-55-'+session_id+'.jsonl');
  await writeFile(outside,init);await reject(()=>appendFile(outside,compact('outside')),{transcript_path:outside});
  await rm(path);await link(outside,path);await reject(()=>appendFile(path,compact('hard link')));
  if(process.platform!=='win32'){
    await rm(path);await symlink(outside,path);await reject(()=>appendFile(path,compact('symbolic link')));
    await rm(local,{recursive:true});await symlink(sessions,local);
    await hook();assert.equal(callLog.at(-1)?.phase,'cancel');
  }
  console.log('PASS Codex pair, bounded append, delayed flush, private cursor, child/opaque/ambiguous events, path and file identity');
}

async function bundles(){
  const fixture={id:'agent',...config,identityMode:'native' as const};
  assert(!officeConnection({...fixture,host:'codex'}).files);
  const opt={...fixture,host:'codex',compactResume:true};
  for(const changes of [{identityMode:'connection' as const},{approvalProfile:'inspection' as const},
    {host:'claude'},{url:'http://example.invalid/mcp'},{url:'https://example.invalid/memory/mcp'},
    {url:'https://example.invalid/;touch/mcp'},{tokenEnv:'SHELL=unsafe'},{openCode2:true}])
    assert.throws(()=>officeConnection({...opt,...changes}));
  for(const mode of ['codex','opencode','v2'] as const){
    const directory=join(root,mode),client=mode==='v2'?'opencode':mode;
    const out=await prepareRoleClientBundle({...config,directory,client,compactResume:true,openCode2:mode==='v2'});
    assert(out.compactResume);assert(!JSON.stringify(out).includes(token));
    const launch=await roleClientLaunch(directory,[],{[config.tokenEnv]:token});
    assert.equal(launch.command,client);assert(!launch.args.join(' ').includes(token));
    const plugin=join(directory,client==='codex'?'.codex/hooks.json':mode==='v2'
      ?'.opencode/plugins/mindpond-compact-mindpond_office/index.ts':'.opencode/plugins/mindpond-session-office.js');
    const source=await readFile(plugin,'utf8');
    assert(!source.includes(token));
    if(client==='codex'){
      const hooks=JSON.parse(source).hooks;
      assert.deepEqual(Object.keys(hooks),['PreCompact','PostCompact']);
      assert.equal(hooks.PreCompact[0].hooks[0].command,'mindpond-connect codex-compact --remote-url '+config.url+' --token-env '+config.tokenEnv);
    }else{
      const mcp=JSON.parse(await readFile(join(directory,'opencode.json'),'utf8')).mcp;
      assert.equal((mode==='v2'?mcp.servers:mcp).mindpond_office.url,config.url);
      const mod=join(root,mode+'.mjs');await writeFile(mod,source);
      assert((await import(pathToFileURL(mod).href)).default);
    }
    await appendFile(plugin,'\n');
    await assert.rejects(roleClientLaunch(directory,[],{[config.tokenEnv]:token}),/changed/);
  }
  console.log('PASS per-chat templates, default opt-out, rejection of unsafe URLs, client-specific configuration and file hashes');
}

const originalFetch=globalThis.fetch,oldToken=process.env[config.tokenEnv];
try{
  process.env[config.tokenEnv]=token;
  await codex();await bundles();
  const events:any[]=[];
  globalThis.fetch=async(url,init)=>{
    assert.equal(url,'https://example.invalid/site/role-compaction');
    assert.equal(init?.redirect,'error');
    const headers=new Headers(init.headers);
    assert.equal(headers.get('authorization'),'Bearer '+token);
    const body=JSON.parse(String(init.body));
    assert.equal(verifyHostSession(headers.get('x-mindpond-host-context'),'role_compaction',body,token),'demo');
    events.push(body);
    return Response.json({ticket:randomUUID()});
  };
  const send=compactSender(config,'codex',()=>{throw Error('offline');});
  assert.equal(await send.begin('demo'),undefined);
  const v1=(await import(pathToFileURL(join(root,'opencode.mjs')).href)).default;
  const message={sessionID:'demo',id:'summary',parentID:'marker',finish:'stop',role:'assistant',summary:true};
  let text='new',reads=0;
  const plugin=await v1({client:{session:{message:async({path}:any)=>{
    reads++;assert.deepEqual(path,{id:'demo',messageID:'summary'});
    return {data:{info:message,parts:[{type:'reasoning',text:'private'},{type:'text',ignored:true,text:'skip'},
      {type:'text',messageID:'other',text:'foreign'},{type:'text',sessionID:'elsewhere',text:'skip'},{type:'text',text}]}};
  }}}});
  const emit=(type:string,properties:any)=>plugin.event({event:{type,properties}});
  const start=async()=>{
    await emit('message.part.updated',{part:{messageID:'marker',sessionID:'demo',type:'compaction'}});
    await plugin['experimental.session.compacting']({sessionID:'demo'});
  };
  const finish=()=>emit('session.compacted',{sessionID:'demo'});
  await finish();assert.equal(events.length,0);
  await start();
  await emit('message.updated',{info:{...message,parentID:'other'}});await finish();assert.equal(reads,0);
  await emit('message.updated',{info:{...message,error:'failed'}});await finish();
  assert.equal(events.at(-1).phase,'cancel');assert.equal(reads,0);
  for(const sample of ['clean',token,'safe beginning'+'😀'.repeat(7000)+' api_key=sample','中😀'.repeat(6000)+' Final step']){
    text=sample;await start();await emit('message.updated',{info:message});await finish();await finish();
    const saved=events.at(-1);assert.equal(saved.phase,'complete');
    if(sample==='clean')assert.equal(saved.text,sample);
    else if(sample.endsWith('Final step')){
      assert(saved.excerpt&&saved.text.endsWith('Final step')&&saved.text.startsWith('中😀'));
      assert(Buffer.byteLength(JSON.stringify(saved.text))<=24000);assert(!saved.text.includes('\uFFFD'));
    }else assert(saved.filtered&&!saved.text);
  }
  assert.equal(reads,4);assert(!JSON.stringify(events).includes(token));
  assert.equal(compactText('   '),undefined);
  const v2=(await import(pathToFileURL(join(root,'v2.mjs')).href)).default;
  const location={directory:root,workspaceID:'current'},beginIndex=events.length;
  const stop=v2.setup({location,session:{get:async({sessionID:id}:any)=>({id,location:id==='demo'?location:{...location,workspaceID:'other'}})},
    event:{async *subscribe(){
      for(const [id,phase,native] of [['elsewhere','ended',false],['demo','failed',false],['demo','ended',true],['demo','ended',false]]){
        yield {type:'session.compaction.started',data:{sessionID:id}};
        yield {type:'session.compaction.'+phase,data:{sessionID:id,text:'only readable',native}};
      }
      for(const inputID of ['first','second'])
        yield {type:'session.compaction.started',data:{sessionID:'demo',inputID}};
      for(const text of ['late','new'])yield {type:'session.compaction.ended',data:{sessionID:'demo',text}};
    }}});
  for(let i=0;i<20&&events.length<beginIndex+8;i++)await wait(10);
  stop();
  const results=events.slice(beginIndex);assert.deepEqual(results.map(x=>x.phase),['begin','cancel','begin','complete','begin','complete','begin','cancel']);
  assert(!results[3].text);assert.equal(results[5].text,'only readable');
  console.log('PASS generated OpenCode 1/2 events, terminal assistant matching, private project isolation, no credential text and no raw fallback');
}finally{
  globalThis.fetch=originalFetch;
  if(oldToken===undefined)delete process.env[config.tokenEnv];else process.env[config.tokenEnv]=oldToken;
  await rm(root,{recursive:true,force:true});
}

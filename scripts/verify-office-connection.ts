import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { officeConnection, credentialConnectionDownload, OFFICE_CAPABILITIES } from '../src/integrations/office-connection.js';
import { prepareRoleClientBundle } from '../src/integrations/role-client-bundle.js';
import { officeWaitCapacity } from '../src/core/office-wait-policy.js';
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mindpond-office-config-'));
try{
  for(const host of ['codex','opencode','claude','generic-http-mcp']){
    const c=officeConnection({host,id:'example',url:'https://memory.example/mcp'});
    assert(!c.text.includes('X-MindPond-Catalog'));
    for(const identityMode of ['native','connection'] as const){
      const options={host,id:'example',url:'https://memory.example/mcp',leanCatalog:true,identityMode};
      const lean=officeConnection(options);
      assert(lean.leanCatalog);
      const withToken=credentialConnectionDownload({...options,token:'synthetic-no-secret'});
      for(const {text} of [lean,withToken]){
        const count=host==='generic-http-mcp'?1:2;
        assert.equal(text.split('X-MindPond-Catalog').length-1,count,host);
        assert.equal(text.split('X-MindPond-Identity').length-1,identityMode==='connection'?count:0);
        if(host==='codex')assert.equal(text.match(/^http_headers = /gm)?.length,2);
        if(host==='opencode'||host==='claude'){
          const cfg=JSON.parse(text);
          for(const server of Object.values(cfg.mcp??cfg.mcpServers) as any[]){
            assert.equal(server.headers['X-MindPond-Catalog'],'lean');
            assert.equal(server.headers['X-MindPond-Identity'],identityMode==='connection'?'connection':undefined);
          }
        }
      }
    }
    assert.equal(c.identityMode,'connection');assert(c.text.includes('X-MindPond-Identity'));assert.equal(Object.keys(c.files??{}).length,0,'ordinary configurations never require a plugin');
    const fallback=credentialConnectionDownload({host,id:'example',url:'https://memory.example/mcp',token:'synthetic-no-secret'});assert(fallback.text.includes('X-MindPond-Identity'),'implicit download mode must agree with the public template');
    const native=officeConnection({host,id:'example',url:'https://memory.example/mcp',identityMode:'native'});assert.equal(native.identityMode,'native');assert(!native.text.includes('X-MindPond-Identity'));assert.equal(Object.keys(native.files??{}).length,host==='opencode'?1:0);
    assert(!c.text.includes('65000')&&!c.text.includes('= 65\n'));
    if(host==='codex')assert.match(c.text,/tool_timeout_sec = 1860\n/);
    else if(host!=='generic-http-mcp'){
      const parsed=JSON.parse(c.text),server=host==='opencode'?parsed.mcp.mindpond_example:parsed.mcpServers.mindpond_example;
      assert.equal(server.timeout,1860000);assert.equal(server.url,'https://memory.example/mcp');
      assert(!server.headers.Authorization.includes('actual-secret'));
    }else assert(c.text.includes('at least 1860 seconds'));
  }
  for(const host of ['codex','opencode','claude','generic-http-mcp']){const sampleToken=randomBytes(32).toString('base64url'),download=credentialConnectionDownload({host,id:'example',url:'https://memory.example/mcp',token:sampleToken,identityMode:'connection'});assert(download.text.includes(sampleToken));assert(download.text.includes('X-MindPond-Identity'));if(host==='codex'){assert.equal((download.text.match(/^http_headers = /gm)??[]).length,2);assert(!download.text.includes('bearer_token_env_var'));}else if(host!=='generic-http-mcp'){const config=JSON.parse(download.text);for(const server of Object.values(config.mcp??config.mcpServers) as any[])assert.equal(server.headers.Authorization,'Bearer '+sampleToken);}}
  for(const approvalProfile of ['inspection','reviewer','supervisor'] as const){
    const preset=officeConnection({host:'codex',id:'example',url:'https://memory.example/mcp',identityMode:'native',approvalProfile});
    assert.match(preset.text,/\[mcp_servers.mindpond_example.tools.office_guided_task_read\]\napproval_mode = "approve"/);
    assert.match(preset.text,/\[mcp_servers.mindpond_memory_example.tools.memory_identity\]\napproval_mode = "approve"/);
    assert.equal(preset.text.includes('.tools.office_guided_task]'),approvalProfile!=='inspection');
    assert.equal(preset.text.includes('.tools.office_directory]'),approvalProfile==='supervisor');
    assert(!preset.text.includes('approval_policy')&&!preset.text.includes('memory_save'));
    for(const identityMode of ['native','connection'] as const){
      for(const leanCatalog of [false,true]){
        const selected=officeConnection({host:'codex',id:'example',url:'https://memory.example/mcp',
          identityMode,approvalProfile,leanCatalog});
        const [office,memory]=selected.text.split('[mcp_servers.mindpond_memory_example]\n');
        assert.equal(office.includes('"X-MindPond-Catalog" = "lean"'),leanCatalog);
        assert(office.includes('.tools.office_context]'));
        assert(memory.includes('"X-MindPond-Catalog" = "compact"'));
        assert(!memory.includes('memory_action')&&!memory.includes('lean'));
        assert.deepEqual(selected.text.match(/^enabled_tools = .*$/gm),preset.text.match(/^enabled_tools = .*$/gm));
        for(const section of [office,memory])assert.equal(section.includes('X-MindPond-Identity'),identityMode==='connection');
      }
    }
  }
  const longId=officeConnection({host:'codex',id:'a'.repeat(128),url:'https://memory.example/mcp'});assert(longId.env.length<=128&&longId.name.length<=128);
  assert.equal(OFFICE_CAPABILITIES.wait.maxMs,300000);assert.equal(OFFICE_CAPABILITIES.wait.wakesStoppedHost,false);
  for(const client of ['codex','opencode'] as const){
    const directory=path.join(dir,client);
    await prepareRoleClientBundle({client,directory,url:'https://memory.example/mcp',sessionLabel:'fixture',tokenEnv:'MINDPOND_FIXTURE_TOKEN'});
    const shared=officeConnection({host:client,id:'office',name:'mindpond_office',url:'https://memory.example/mcp',sessionLabel:'fixture',tokenEnv:'MINDPOND_FIXTURE_TOKEN',identityMode:'native'});
    if(client==='codex')assert.equal(await fs.readFile(path.join(directory,'.codex/config.toml'),'utf8'),shared.text);
    else assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory,'opencode.json'),'utf8')).mcp,(shared.config as any).mcp);
  }
  assert(officeConnection({host:'codex',id:'example',url:'http://127.0.0.1:7904/mcp'}).warnings.some(w=>w.includes('本机地址')));
  assert.throws(()=>officeConnection({host:'codex',id:'example',url:'https://user:secret@example.com/mcp'}));
  assert.throws(()=>officeWaitCapacity({MINDPOND_OFFICE_WAIT_PER_ACCOUNT:'65',MINDPOND_OFFICE_WAIT_GLOBAL:'64'}));
  assert.deepEqual(officeWaitCapacity({MINDPOND_OFFICE_WAIT_PER_ACCOUNT:'16',MINDPOND_OFFICE_WAIT_GLOBAL:'128'}),{maxPerPrincipal:16,maxGlobal:128});
  const browser=await fs.readFile(new URL('../web/office.js',import.meta.url),'utf8');
  assert(!browser.includes('function template('),'no second browser-only configuration generator');
  assert(browser.includes('state.data.connectionTemplates?.[agent.id]'));
  console.log('PASS shared public browser/CLI connection contract, no credentials, five-minute inbox wait/31-minute client deadline, host-specific syntax and configurable bounded capacity');

  const manifestPath=path.join(dir,'toolchain.json'),input=path.join(dir,'frozen-input'),marker=path.join(dir,'executed');
  const name=process.platform==='win32'?'fixture-tool.cmd':'fixture-tool';
  const executable=path.join(dir,name);
  await fs.writeFile(executable,`#!/bin/sh\ntouch "${marker}"\n`,{mode:0o700});
  await fs.writeFile(input,'frozen artifact content');
  const sha256=createHash('sha256').update('frozen artifact content').digest('hex');
  const manifest={
    tools:[{name,version:'declared 1.0'},{name:'missing-explicit',path:path.join(dir,'absent',name)},{name:'missing-from-path'}],
    files:[{path:input,access:'read',sha256},{path:dir,access:'read_write'}]
  };
  const launchDoctor=(...flags:string[])=>{
    const result=spawnSync(process.execPath,['--import','tsx','src/office-doctor.ts',...flags],{
      env:{...process.env,PATH:dir},encoding:'utf8',timeout:5000
    });
    assert.ifError(result.error);
    return result;
  };
  for(const flag of ['--help','-h']){
    const help=launchDoctor(flag);
    assert.equal(help.status,0);
    assert.equal(help.stderr,'');
    assert.match(help.stdout,/Usage:/);
    assert.match(help.stdout,/Examples:[\s\S]*--toolchain[\s\S]*--verify-digests/);
  }
  const fakeSecret=randomBytes(24).toString('hex');
  for(const [flags,message] of [
    [['--toolchain'],'--toolchain requires a manifest path.'],
    [['--toolchain','--verify-digests'],'--toolchain requires a manifest path.'],
    [['--toolchain='],'--toolchain requires a manifest path.'],
    [['--verify-digests'],'--verify-digests requires --toolchain FILE.'],
    [['--verify-digests=true'],'--verify-digests does not accept a value.'],
    [['--unknown='+fakeSecret],'Unknown option.'],
    [[fakeSecret],'Unexpected positional argument.'],
    [['--url','https://user:'+fakeSecret+'@example.test/mcp'],'--url requires an HTTP or HTTPS MCP endpoint'],
    [['--timeout-ms','999'],'--timeout-ms must be an integer'],
    [['--token-env','MINDPOND_OFFICE_DOCTOR_UNSET_FIXTURE'],'Set the token environment variable']
  ] as const){
    const invalid=launchDoctor(...flags);
    assert.equal(invalid.status,1);
    assert.equal(invalid.stdout,'');
    assert(invalid.stderr.startsWith('Error: '+message),invalid.stderr);
    assert.match(invalid.stderr,/^Usage:/m);
    assert.doesNotMatch(invalid.stderr,/^\s+at |Node\.js|ERR_PARSE_ARGS/m);
    assert(!invalid.stderr.includes(fakeSecret));
  }
  const doctor=(...flags:string[])=>{
    const result=launchDoctor('--toolchain',manifestPath,...flags);
    assert(result.stdout,result.stderr);
    return {status:result.status,...JSON.parse(result.stdout)};
  };
  await fs.writeFile(manifestPath,JSON.stringify(manifest));
  const missing=doctor();
  assert.equal(missing.status,2);
  assert.equal(missing.tools[0].path,executable);
  assert.equal(missing.tools[0].versionStatus,'not_checked');
  assert.equal(missing.tools[1].status,'unavailable');
  assert.equal(missing.tools[2].status,'not_on_path');
  assert.equal(missing.files[0].digestStatus,'not_checked');
  assert.equal(missing.files[1].status,'available');
  assert.equal(missing.files[1].access,'read_write');
  manifest.tools=[{name,path:executable}];
  await fs.writeFile(manifestPath,JSON.stringify(manifest));
  assert.equal(doctor('--verify-digests').files[0].digestStatus,'matched');
  assert.equal(doctor('--verify-digests').status,0);
  await fs.writeFile(input,'a different version');
  const mismatch=doctor('--verify-digests');
  assert.equal(mismatch.status,2);
  assert.equal(mismatch.files[0].digestStatus,'mismatch');
  await assert.rejects(fs.access(marker),{code:'ENOENT'});
  if(process.platform!=='win32'){
    await fs.chmod(executable,0o600);
    const denied=doctor();
    assert.equal(denied.status,2);
    assert.equal(denied.tools[0].code,'EACCES');
  }
  await fs.writeFile(manifestPath,JSON.stringify({files:[{path:'relative/file',access:'read'}]}));
  assert.equal(doctor().issues[0].field,'files.0.path');
  console.log('PASS Office Doctor help and argument errors: examples, exit status, no stack or raw credential');
  console.log('PASS local toolchain diagnosis: explicit path and PATH, access, digest mismatch, no executable launch');
}finally{await fs.rm(dir,{recursive:true,force:true});}

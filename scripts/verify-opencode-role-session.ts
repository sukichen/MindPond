/** Installed OpenCode plugin loader, real session events and tools. The
 * loopback completion fixture only issues a fixed set of read calls. */
import {toolJson} from './helpers/tool-json.js';
import {approveRole} from './helpers/role-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {createServer} from 'node:http';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { GraphMemory } from '../src/core/graph-memory.js';
import { testGateway, type TestGateway } from './helpers/network-fixture.js';
import { tokenDigest } from '../src/integrations/network-config.js';
import { renderReminderPlugin,renderOpenCodeSessionPlugin, verifyHostSession } from '../src/integrations/host-correlation.js';
if (!process.env.MINDPOND_TEST_OPENCODE_BIN)
    throw Error('Set MINDPOND_TEST_OPENCODE_BIN to an installed OpenCode executable');
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mindpond-native-role-'));
await fs.chmod(dir, 0o700);
const graph = new GraphMemory('.', { dbPath: path.join(dir, 'fixture.db') }), token = 'fixture-host-'.repeat(5).slice(0, 43);
const admin = { v: 1 as const, principal: 'human', operator: true, issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER };
let logs = '';
let network: TestGateway | undefined, child: ReturnType<typeof spawn> | undefined;
const clients: Client[] = [];
const requests:string[]=[];
const replayMarker='Verify the synthetic shipping log';
const plan:Array<[string,Record<string,string>]>=[],outgoing:string[][]=[];
const mock=createServer(async(req,res)=>{
    // A fresh OpenCode home may try to update its optional SDK at startup.
    // Simulate an offline registry without contacting npm or waiting for retries.
    if(req.url?.startsWith('/offline/')){res.writeHead(404,{'Content-Type':'application/json'});res.end('{}');return;}
    let body='';
    for await (const chunk of req)body+=chunk;
    requests.push(body);
    const input=JSON.parse(body);
    let call:typeof plan[number]|undefined;
    if(input.messages?.some((m:any)=>m.role==='user'&&JSON.stringify(m.content).includes(replayMarker))&&
       input.tools?.some((t:any)=>t.function?.name==='mindpond_memory_memory_brief')){
      outgoing.push(input.messages.filter((m:any)=>m.role==='tool').map((m:any)=>m.content));
      call=plan.shift();
    }
    const delta=call?{role:'assistant',tool_calls:[{type:'function',index:0,id:'read-'+outgoing.length,
        function:{name:call[0],arguments:JSON.stringify(call[1])}}]}:{role:'assistant',content:'verified'};
    const frame={id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta,finish_reason:null}]};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify(frame)+'\n\ndata: '+JSON.stringify({...frame,choices:[{index:0,delta:{},finish_reason:call?'tool_calls':'stop'}],usage:{prompt_tokens:20,completion_tokens:3,total_tokens:23}})+'\n\ndata: [DONE]\n\n');
});
try {
    await graph.init();
    await graph.offices.configureAgent({ id: 'fixture', principal: 'human', name: 'Native fixture', host: 'opencode', state: 'active', expectedRevision: 0 }, admin);
    network = await testGateway(graph, { maxPerAccount: 32, configuration: async () => ({ version: 2, grants: [{ principal: 'human', agentId: 'fixture', credentialId: 'fixture', tokenHash: tokenDigest(token), domains: [{ kind: 'personal', id: 'default' }], toolProfile: 'work' }] }) });
    const {port} = network;
    const pluginDir = path.join(dir, '.opencode/plugins');
    await fs.mkdir(pluginDir, { recursive: true });
    const helper = path.join(dir, 'host-session.mjs');
    await fs.writeFile(helper, renderOpenCodeSessionPlugin());
    const plugin = `import createHooks from '../../host-session.mjs';import fs from 'node:fs/promises';export default async host=>{const hooks=await createHooks(host);return {...hooks,'chat.message':async(input)=>{const record={sessionID:input.sessionID};for(const [tool,key] of [['mindpond_office_role_sync','office'],['mindpond_memory_memory_identity','memory']]){const output={args:{}};await hooks['tool.execute.before']({tool,sessionID:input.sessionID},output);record[key]=output.args;}await fs.writeFile(${JSON.stringify(dir)}+'/'+input.sessionID+'.json',JSON.stringify(record),{mode:0o600});}};};`;
    await fs.writeFile(path.join(pluginDir, 'verify-session.js'), plugin);
    await fs.writeFile(path.join(pluginDir,'mindpond-reminders.js'),renderReminderPlugin());
    await new Promise<void>(r=>mock.listen(0,'127.0.0.1',r));
    const mockPort=(mock.address() as net.AddressInfo).port;
    const cfg = {model:'fixture/fixture',small_model:'fixture/fixture',enabled_providers:['fixture'],provider:{fixture:{npm:'@ai-sdk/openai-compatible',name:'Fixture',options:{baseURL:'http://127.0.0.1:'+mockPort+'/v1',apiKey:'test'},models:{fixture:{name:'Fixture'}}}},mcp: { mindpond_office: { type: 'remote', url: `http://127.0.0.1:${port}/mcp`, oauth: false, headers: { Authorization: 'Bearer ' + token } }, mindpond_memory: { type: 'remote', url: `http://127.0.0.1:${port}/memory/mcp`, oauth: false, headers: { Authorization: 'Bearer ' + token } } } };
    const configFile = path.join(dir, 'opencode.json');
    const permission=Object.fromEntries(['brief','search','get','identity','resume'].map(op=>['mindpond_memory_memory_'+op,'allow']));
    permission.mindpond_office_role_sync='allow';
    await fs.writeFile(configFile, JSON.stringify({...cfg,permission}), { mode: 0o600 });
    const reserve = net.createServer();
    await new Promise<void>(r => reserve.listen(0, '127.0.0.1', r));
    const hostPort = (reserve.address() as net.AddressInfo).port;
    await new Promise<void>(r => reserve.close(() => r()));
    child = spawn(process.env.MINDPOND_TEST_OPENCODE_BIN!, ['--print-logs', 'serve', '--hostname', '127.0.0.1', '--port', String(hostPort)], { cwd: dir, env: { MINDPOND_USAGE_SERVER:'mindpond_office',PATH:process.env.PATH,HOME:dir,npm_config_registry:'http://127.0.0.1:'+mockPort+'/offline/',NPM_CONFIG_REGISTRY:'http://127.0.0.1:'+mockPort+'/offline/',HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost',OPENCODE_DISABLE_AUTOUPDATE:'true',OPENCODE_CONFIG: configFile, OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data'), XDG_CACHE_HOME: path.join(dir, 'cache'), OPENCODE_SERVER_PASSWORD: '', OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout?.on('data', d => logs = (logs + d).slice(-5000));
    child.stderr?.on('data', d => logs = (logs + d).slice(-5000));
    const api = async (url: string, body?: unknown) => { const r = await fetch(`http://127.0.0.1:${hostPort}` + url, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(150000) }); if (!r.ok)
        throw Error('Native fixture API ' + r.status); return r.json(); };
    let ready = false;
    for (let n = 0; n < 100; n++) {
        try {
            await api('/global/health');
            ready = true;
            break;
        }
        catch {
            if (child.exitCode !== null)
                break;
            await new Promise(r => setTimeout(r, 300));
        }
    }
    assert(ready, 'Installed OpenCode fixture startup failed: ' + logs);
    const office = new Client({ name: 'verification', version: '1' }), memory = new Client({ name: 'verification', version: '1' });
    clients.push(office, memory);
    for (const [c, endpoint] of [[office, '/mcp'], [memory, '/memory/mcp']] as const)
        await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}${endpoint}`), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }));
    const seen = [];
    for (const name of ['native-a', 'native-b']) {
        const session = await api('/session', {});
        await api('/session/' + session.id + '/message', { noReply: true, parts: [{ type: 'text', text: 'Verify host session correlation without model inference' }] });
        let record: any;
        for (let n = 0; n < 40; n++) {
            try {
                record = JSON.parse(await fs.readFile(path.join(dir, session.id + '.json'), 'utf8'));
                break;
            }
            catch {
                await new Promise(r => setTimeout(r, 100));
            }
        }
        assert(record, 'Actual chat.message did not load the host adapter');
        assert.equal(verifyHostSession(record.office.hostContext, 'role_sync', record.office, token), session.id);
        const response: any = await office.callTool({ name: 'role_sync', arguments: record.office });
        assert(!response.isError, JSON.stringify(response));
        const state = toolJson(response);
        const unbound:any=await memory.callTool({name:'memory_identity',arguments:record.memory});assert(!unbound.isError);assert.equal(toolJson(unbound).owner.kind,'user','a real native OpenCode chat is human until role binding');
        const actor = { v: 1 as const, principal: 'human', agentId: 'fixture', runtimeId: 'seed-' + name, transport: 'http-mcp' as const, issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER };
        const app = await graph.roles.application({ action: 'submit', name, introduction: 'Fictional native test', reason: 'No model inference', key: name }, actor);
        const role = await approveRole(graph, app, admin);
        await graph.roles.activate({ requestId: state.activation.id, roleId: role.roleId, expectedRevision: 1 }, admin);
        const r: any = await memory.callTool({ name: 'memory_identity', arguments: record.memory });
        assert(!r.isError, JSON.stringify(r));
        const owner = toolJson(r).owner;
        assert.equal(owner.id, role.roleId);
        if(!seen.length){
          const trigger='How do I reconcile the E1742 offline package?',hint='E1742: review the independent build manifest first.';
          const roleDomain=await graph.memoryOwners.domain({kind:'agent',id:owner.id});
          await graph.saveMemory(hint,{domain:roleDomain,memberships:[{spaceId:'memory',memoryType:'fact'}],anchors:[{text:trigger,basis:hint,hint,spaceId:'memory',memoryType:'fact'}]});
          const page=await graph.reminders.page('pending',0);
          await graph.reminders.review(page.rows[0].id,true);
          await graph.reminders.configure(page.revision,{...page.options,roles:true});
          const result=await api('/session/'+session.id+'/message',{model:{providerID:'fixture',modelID:'fixture'},parts:[{type:'text',text:trigger}]});
          assert(requests.some(body=>body.includes(hint)),JSON.stringify({error:result?.info?.error,requests:requests.length,trigger:requests.some(b=>b.includes(trigger))}));
          const history=await api('/session/'+session.id+'/message');
          assert(!JSON.stringify(history).includes(hint),'injected hints must stay out of persistent chat history');
          console.log('PASS OpenCode sends a reviewed hint to the loopback fixture without persisting it in the chat');
        }
        const goal='Inspect the synthetic release '+name;
        await api('/session/'+session.id+'/message',{model:{providerID:'fixture',modelID:'fixture'},parts:[{type:'text',text:'#交办[release-check] '+goal}]});
        const assigned=await graph.roleContinuity.resume({roleId:owner.id,human:true});
        assert.equal(assigned.activeTasks,1,'Only explicit commands register a task for this session');
        const task=assigned.tasks[0];
        assert.equal(task.title,goal);
        assert.equal(task.intake.origin,'role');
        assert(requests.some(body=>body.includes(task.uid)&&body.includes('任务回执')));
        assert(!JSON.stringify(await api('/session/'+session.id+'/message')).includes('任务回执'));
        await api('/session/'+session.id+'/message',{noReply:true,parts:[{type:'text',text:'#交办[release-check] '+goal}]});
        assert.equal((await graph.roleContinuity.resume({roleId:owner.id,human:true})).activeTasks,1);
        console.log('PASS OpenCode explicit assignment, transient receipt and deduplicated retry');
        await graph.roleContinuity.claim({roleId:owner.id},{uid:task.uid,expectedRevision:task.revision});
        await api('/session/'+session.id+'/message',{model:{providerID:'fixture',modelID:'fixture'},parts:[{type:'text',text:'Perform the synthetic task'}]});
        const summary=()=>graph.taskRecording.roleSummary({roleId:owner.id,taskId:task.id,officeId:null},admin);
        for(let n=0;n<50&&!(await summary()).usage.direct.records;n++)await new Promise(r=>setTimeout(r,100));
        const report=await summary();
        assert.equal(report.usage.direct.records,1);
        assert.equal(report.usage.groups[0].source,'signed');
        assert.equal(report.usage.direct.knownTokens,23);
        console.log('PASS OpenCode signed receipt, only during claimed work');
        if(seen.length){
          const content='Shipping log.\n'+Array.from({length:42},(_,i)=>'Warehouse '+i+' requires a packing receipt. 请核对运单。').join('\n');
          const domain=await graph.memoryOwners.domain({kind:'agent',id:owner.id});
          const {id}=await graph.saveMemory(content,{domain,memberships:[{spaceId:'memory',memoryType:'work'}]});
          plan.push(['mindpond_memory_memory_brief',{task:'shipping log'}],
            ['mindpond_memory_memory_search',{query:'shipping log'}],['mindpond_memory_memory_get',{nodeId:id}]);
          const chat=(text:string)=>api('/session/'+session.id+'/message',
            {model:{providerID:'fixture',modelID:'fixture'},parts:[{type:'text',text}]});
          await chat(replayMarker);
          assert.deepEqual(outgoing.map(v=>v.length),[0,1,2,3]);
          const last=outgoing.at(-1)!;
          const [brief,search,get]=last.map(s=>JSON.parse(s));
          assert.equal(get.content,content);
          for(const item of [brief,search]){
            const row=item.results.find((r:any)=>r.id===id);
            assert(!Object.hasOwn(row,'content'));
            assert.equal(row.updatedAt,get.updatedAt);
            assert.deepEqual(row.contentRef,{tool:'mindpond_memory_memory_get',recallId:get.recallId});
          }
          await chat('Check the same receipt again.');
          assert.equal(outgoing.length,5);
          assert.deepEqual(outgoing.at(-1),last,'replay must not expand the prior turn');
          const history=await api('/session/'+session.id+'/message');
          const reads=history.flatMap((m:any)=>m.parts??[]).filter((p:any)=>p.type==='tool');
          assert.equal(reads.length,3);
          for(const part of reads){
            const record=JSON.parse(part.state.output);
            assert.equal((record.results?.find((r:any)=>r.id===id)??record).content,content);
            assert(!part.state.output.includes('contentRef'));
          }
          console.log('PASS original persisted reads and stable duplicate references across two real OpenCode requests');
          const recover=async(text:string)=>{
            for(const name of ['mindpond_office_role_sync','mindpond_memory_memory_identity','mindpond_memory_memory_resume'])
              plan.push([name,{}]);
            await chat(text);
            assert.equal(plan.length,0);
          };
          await recover('Check my working context.');
          const first=outgoing.at(-1)!.slice(-3);
          assert(first.every(x=>!x.includes('sameResultAs')));
          await recover('Recheck my working context.');
          const replay=outgoing.at(-1)!.slice(-6);
          const stored=(await api('/session/'+session.id+'/message')).flatMap((m:any)=>m.parts??[])
            .filter((p:any)=>p.type==='tool').slice(-6);
          assert.equal(stored.length,6);
          assert(stored.every((p:any)=>!p.state.output.includes('sameResultAs')));
          for(let i=0;i<3;i++){
            const old=JSON.parse(replay[i].split('\n\n')[0]);
            const actual=stored[i+3];
            assert.deepEqual(old.sameResultAs,{tool:actual.tool,callID:actual.callID});
            assert.equal(replay[i+3],actual.state.output);
            assert.equal(first[i],stored[i].state.output);
          }
          console.log('PASS three role reads repeated in separate turns, current and persistent outputs intact');
        }
        seen.push(owner.id);
    }
    assert.notEqual(seen[0], seen[1]);
    console.log('PASS installed OpenCode: real plugin loading, host config credentials and two native noReply chat IDs produce distinct role memory identities over shared MCP; no model inference');
}
catch (error) {
    console.error('Native fixture diagnostics:', logs.replaceAll(token, '[fixture-credential]'));
    throw error;
}
finally {
    mock.close();
    child?.kill('SIGTERM');
    if (child && child.exitCode === null)
        await new Promise<void>(r => { const timer = setTimeout(() => { child?.kill('SIGKILL'); r(); }, 4000); child!.once('exit', () => { clearTimeout(timer); r(); }); });
    for (const c of clients)
        await c.close().catch(() => { });
    await network?.close();
    await graph.close();
    await fs.rm(dir, { recursive: true, force: true });
}

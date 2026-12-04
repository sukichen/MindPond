import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bindSettings} from '../public/settings.js';
function fixture({roleList=true}={}){
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8'),nodes=new Map();
 function node(){return{value:'',textContent:'',disabled:false,open:false,children:[],handlers:{},addEventListener(type,fn){this.handlers[type]=fn;},replaceChildren(){this.children=[];},append(n){this.children.push(n);},showModal(){this.open=true;},close(){this.open=false;this.handlers.close?.();}};}
 for(const id of html.matchAll(/id="([^"]+)"/g))nodes.set(id[1],node());const $=id=>{assert.ok(nodes.has(id),id);return nodes.get(id);};
 const defaults={provider:'ark',modelId:'test',baseURL:'https://example.test/v1',keyConfigured:true,revision:0,available:true,restarting:false},state={role:{id:'codex',engine:'codex'},roles:roleList?[{id:'homework',name:'作业助手',engine:'opencode'}]:[]},calls=[],opened=[];let polls=0,refresh=0;
 let grants=[];let collaboration={enabled:false,supervisorRoleId:'',timeoutSeconds:120,revision:0};
 const fetcher=async(url,options={})=>{calls.push({url,options});if(url.endsWith('/collaboration-connections')){
 if(options.method==='POST'){const b=JSON.parse(options.body);if(b.action==='issue'){assert.equal(b.officeRoleId,'office-one');const g={id:'grant-one',name:'Office 测试主管',expires:Date.now()+86400000};grants.push(g);return{ok:true,json:async()=>({...g,token:'test-only-credential',endpoint:'mcp/work'})};}grants=[];return{ok:true,json:async()=>({revoked:true})};}
 return{ok:true,json:async()=>({roles:[{id:'office-one',name:'Office 测试主管',host:'codex'}],connections:grants})};
 }if(url.endsWith('/collaboration')){if(options.method==='POST'){const input=JSON.parse(options.body);assert.equal(input.expectedRevision,collaboration.revision);collaboration={enabled:input.enabled,supervisorRoleId:input.supervisorRoleId,timeoutSeconds:input.timeoutSeconds,revision:collaboration.revision+1};}return{ok:true,json:async()=>({...collaboration,jobs:[]})};}if(options.method==='POST')return{ok:true,json:async()=>({...defaults,revision:1,restarting:true,changed:true})};if(calls.some(c=>c.options.method==='POST'&&c.url.endsWith('/default-provider')))return{ok:true,json:async()=>({...defaults,revision:1,restarting:++polls<2})};return{ok:true,json:async()=>defaults};};
 const panel=bindSettings({document:{baseURI:'https://example.test/pondbridge/',querySelector:selector=>$(selector.slice(1)),createElement:()=>node()},getState:()=>state,fetcher,openRole:r=>opened.push(r.id),refresh:async()=>refresh++,wait:async()=>{}});
 return{$,panel,calls,opened,state,refreshCount:()=>refresh};
}
test('the dedicated Key settings entry works for the default housekeeper without a selected or existing role',async()=>{
 const f=fixture({roleList:false});assert.equal(typeof f.$('settings-open').handlers.click,'function');await f.panel.open();assert.equal(f.$('settings-key-dialog').open,true);assert.equal(f.$('default-key-save').disabled,false);assert.equal(f.$('default-key').value,'');assert.match(f.$('default-key').placeholder,/已配置/);assert.equal(f.$('settings-role-edit').disabled,true);
 f.$('default-key').value='dummy-new-key';await f.$('default-key-save').handlers.click();const sent=f.calls.filter(c=>c.options.method==='POST');assert.equal(sent.length,1);assert.deepEqual(JSON.parse(sent[0].options.body),{apiKey:'dummy-new-key',expectedRevision:0});assert.equal(f.$('default-key').value,'');assert.match(f.$('default-key-status').textContent,/已重新连接/);assert.equal(f.refreshCount(),1);assert.equal(f.$('default-key-save').disabled,false);
});
test('role Provider settings can be opened from the dedicated picker even while the selected chat is Codex',async()=>{
 const f=fixture();await f.panel.open();assert.equal(f.$('settings-role').value,'homework');f.$('settings-role-edit').handlers.click();assert.deepEqual(f.opened,['homework']);assert.equal(f.state.role.id,'codex');assert.equal(f.$('settings-key-dialog').open,false);
});
test('closing Key settings clears the typed secret; empty submissions do not call the API',async()=>{
 const f=fixture();await f.panel.open();const prior=f.calls.length;await f.$('default-key-save').handlers.click();assert.equal(f.calls.length,prior);assert.match(f.$('default-key-status').textContent,/新的 API Key/);
 f.$('default-key').value='unsaved-dummy';f.$('settings-close').handlers.click();assert.equal(f.$('default-key').value,'');
});
test('the visible collaboration switch saves explicit authority and can turn the experiment off again',async()=>{
 const f=fixture();f.state.roles[0].status='active';await f.panel.open();
 assert.equal(f.$('collaboration-enabled').checked,false);assert.ok(f.$('collaboration-supervisor').children.some(n=>n.value==='homework'));
 f.$('collaboration-enabled').checked=true;f.$('collaboration-supervisor').value='homework';f.$('collaboration-timeout').value='90';await f.$('collaboration-save').handlers.click();
 let posts=f.calls.filter(c=>c.url.endsWith('/collaboration')&&c.options.method==='POST');assert.deepEqual(JSON.parse(posts[0].options.body),{enabled:true,supervisorRoleId:'homework',timeoutSeconds:90,expectedRevision:0});assert.match(f.$('collaboration-status').textContent,/已开启/);
 f.$('collaboration-enabled').checked=false;await f.$('collaboration-save').handlers.click();posts=f.calls.filter(c=>c.url.endsWith('/collaboration')&&c.options.method==='POST');assert.equal(JSON.parse(posts[1].options.body).expectedRevision,1);assert.equal(JSON.parse(posts[1].options.body).enabled,false);assert.match(f.$('collaboration-status').textContent,/已关闭/);
});
test('Office connection UI scopes one-time credential to the displayed MCP URL and clears it on revoke or close',async()=>{
 const f=fixture();await f.panel.open();await f.$('collaboration-office-load').handlers.click();
 assert.equal(f.$('collaboration-office-issue').disabled,false);assert.ok(f.$('collaboration-office-role').children.some(n=>n.value==='office-one'));
 f.$('collaboration-office-role').value='office-one';await f.$('collaboration-office-issue').handlers.click();
 const config=JSON.parse(f.$('collaboration-office-config').value);assert.equal(config.mcpServers.pondbridge_work.url,'https://example.test/pondbridge/mcp/work');assert.equal(config.mcpServers.pondbridge_work.headers.Authorization,'Bearer test-only-credential');
 assert.match(f.$('collaboration-office-status').textContent,/全局协作当前关闭/);
 const issue=f.calls.find(c=>c.options.method==='POST'&&c.url.endsWith('/collaboration-connections'));assert.deepEqual(JSON.parse(issue.options.body),{action:'issue',officeRoleId:'office-one',expectedRevision:0});
 f.$('settings-close').handlers.click();assert.equal(f.$('collaboration-office-config').value,'');
 await f.panel.open();await f.$('collaboration-office-load').handlers.click();f.$('collaboration-office-grant').value='grant-one';await f.$('collaboration-office-revoke').handlers.click();assert.match(f.$('collaboration-office-status').textContent,/已撤销/);assert.equal(f.$('collaboration-office-config').value,'');
 const revoke=f.calls.filter(c=>c.options.method==='POST'&&c.url.endsWith('/collaboration-connections')).at(-1);assert.deepEqual(JSON.parse(revoke.options.body),{action:'revoke',id:'grant-one'});
});

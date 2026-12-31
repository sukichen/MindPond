/** Real configuration form callbacks: an async mode switch must not silently
 * download a different identity or discard edits made while loading. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const source=await fs.readFile(new URL('../web/office.js',import.meta.url),'utf8');
class Node{
 constructor(tag,text){this.tagName=tag;this.textContent=text??'';this.children=[];this.dataset={};this.listeners={};this.disabled=false;}
 append(...nodes){for(const n of nodes){n.remove();n.parent=this;this.children.push(n);}}
 remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}}
 replaceWith(node){const parent=this.parent,index=parent.children.indexOf(this);node.remove();parent.children[index]=node;node.parent=parent;this.parent=null;}
 addEventListener(type,fn){this.listeners[type]=fn;}
 replaceChildren(...nodes){for(const child of [...this.children])child.remove();this.append(...nodes);}
 setAttribute(name,value){this[name]=value;}
 showModal(){this.open=true;}
 close(){this.open=false;}
 focus(){this.focused=true;}
 select(){this.selected=true;}
 get firstElementChild(){return this.children[0];}
 get isConnected(){return this.root||Boolean(this.parent?.isConnected);}
 querySelector(selector){if(selector==='textarea')return this.all().find(n=>n.tagName==='textarea')??null;const key=selector.slice(6,-1).replace(/-([a-z])/g,(_,c)=>c.toUpperCase());return this.all().find(n=>key in n.dataset)??null;}
 all(){return this.children.flatMap(n=>[n,...n.all()]);}
}
const make=(tag,text)=>new Node(tag,text),root=make('div');root.root=true;
const template=mode=>({identityMode:mode,env:'SYNTHETIC_TOKEN',place:'Host settings',text:'Public '+mode+' configuration',warnings:[]});
const state={logged:true,authEpoch:1,data:{settings:{mcpUrl:'https://mindpond.example/mcp'},connectionTemplates:{host:template('connection')},credentialPolicies:{host:{assignmentIds:['seat-a']}},credentialIssuance:true}};
const dialog=make('dialog'),body=make('div'),title=make('h2');dialog.root=true;dialog.append(title,body);
const ids={officeConnectionConfig:dialog,officeConnectionConfigBody:body,officeConnectionConfigTitle:title};
const copies=[],downloads=[],navigator={clipboard:{async writeText(text){copies.push(text);}}};
let requests=[],errors=[];
const context=vm.createContext({state,make,URL,navigator,el:id=>ids[id],refresh:async()=>{},download:(text,filename)=>downloads.push({text,filename}),input(value){const n=make('input');n.value=value;return n;},label(text,control){const n=make('label',text);n.append(control);return n;},
 api(route,args){return new Promise((resolve,reject)=>requests.push({route,args,resolve,reject}));},
 async run(fn,control){if(control?.disabled)return;if(control)control.disabled=true;try{await fn();}catch(error){errors.push(error);}finally{if(control)control.disabled=false;}},
 button(text,click){const n=make('button',text);n.click=()=>context.run(click,n);return n;}
});
vm.runInContext(source.slice(source.indexOf('  function clearConnectionConfig('),source.indexOf('  function roleChoices(')),context);
context.connectionDetails({id:'host',state:'pending',revision:1},root);
let detail=root.firstElementChild,mode=detail.all().find(n=>n.tagName==='select'),restriction=detail.querySelector('[data-restrictions]'),issue=detail.querySelector('[data-issue-credential]');
assert.equal(mode.value,'connection');restriction.value='seat-a,seat-b';restriction.listeners.input();
mode.value='native';let loading=mode.listeners.change();assert(issue.disabled,'download cannot race a pending identity switch');requests.at(-1).reject(Error('Synthetic unavailable'));await loading;
assert.equal(mode.value,'connection','failure must restore the displayed active identity');assert.equal(restriction.value,'seat-a,seat-b');assert.equal(issue.disabled,false);assert.equal(errors.length,1);
mode.value='native';loading=mode.listeners.change();restriction.value='seat-a,seat-c';restriction.listeners.input();requests.at(-1).resolve(template('native'));await loading;
detail=root.firstElementChild;assert.equal(detail.all().find(n=>n.tagName==='select').value,'native');assert.equal(detail.querySelector('[data-restrictions]').value,'seat-a,seat-c','edits during the request must survive');assert.equal(detail.dataset.connectionDraft,'true');
mode=detail.all().find(n=>n.tagName==='select');mode.value='connection';loading=mode.listeners.change();requests.at(-1).resolve(template('native'));await loading;assert.equal(mode.value,'native');assert.match(errors.at(-1).message,/身份范围不一致/);
// A policy/host change arriving during the template request cannot unfreeze an old draft.
mode.value='connection';loading=mode.listeners.change();detail.dataset.configurationStale='true';requests.at(-1).resolve(template('connection'));await loading;
assert.equal(root.firstElementChild,detail,'a mode response must not replace a stale policy form');assert.equal(mode.value,'native');assert.equal(detail.querySelector('[data-issue-credential]').disabled,true);assert.match(errors.at(-1).message,/配置已更新/);
// A response from an abandoned login cannot replace a fresh form.
mode.value='connection';loading=mode.listeners.change();state.authEpoch++;detail.remove();const fresh=make('details');root.append(fresh);requests.at(-1).resolve(template('connection'));await loading;assert.equal(root.firstElementChild,fresh);
// A confirmation belongs to the login that opened it, never the next login.
state.logged=true;fresh.remove();context.connectionDetails({id:'host',state:'active',revision:1},root);
detail=root.firstElementChild;issue=detail.querySelector('[data-issue-credential]');let accept;
context.confirmAction=()=>new Promise(resolve=>accept=resolve);
const beforeConfirm=requests.length,signing=issue.click();state.authEpoch++;state.logged=false;accept(true);await signing;
assert.equal(requests.length,beforeConfirm,'logout while confirming must not issue a credential');
// Preview and copy the normal template without a credential request.
state.logged=true;detail.remove();context.connectionDetails({id:'host',host:'codex',state:'pending',revision:1},root);
detail=root.firstElementChild;
const requestCount=requests.length;
await detail.all().find(n=>n.textContent==='查看 / 复制配置模板').click();
assert.equal(requests.length,requestCount);
assert(dialog.open);
const textField=()=>body.querySelector('textarea');
const copy=()=>body.all().find(n=>n.textContent==='复制配置').click();
assert.equal(textField().value,template('connection').text);
assert(textField().readOnly);
await copy();assert.equal(copies.at(-1),template('connection').text);
const oldField=textField();context.clearConnectionConfig();assert.equal(oldField.value,'');assert.equal(body.children.length,0);

// Full config comes from the existing issuance response, then can be copied
// or downloaded without calling the endpoint again. HTTP can select the text.
const credentialButton=detail.querySelector('[data-issue-credential]');
const issuing=credentialButton.click();
assert.equal(requests.at(-1).route,'credential');
const config={token:'fixture',download:{text:'Configuration containing a synthetic credential',filename:'example.toml'}};
requests.at(-1).resolve(config);await issuing;
assert.equal(config.token,'');assert.equal(config.download.text,'');
assert.equal(textField().value,'Configuration containing a synthetic credential');
navigator.clipboard=undefined;
await copy();assert(textField().selected);
await body.all().find(n=>n.textContent==='下载配置').click();
assert.equal(downloads.at(-1).filename,'example.toml');
assert.equal(requests.length,requestCount+1);
context.clearConnectionConfig();

// A late issuance response from a departed login cannot expose a credential.
const late=credentialButton.click();state.authEpoch++;state.logged=false;
const abandoned={token:'abandoned',download:{text:'stale synthetic secret',filename:'stale.toml'}};
requests.at(-1).resolve(abandoned);await late;
assert(!dialog.open);assert.equal(body.children.length,0);assert.equal(abandoned.download.text,'');
state.logged=true;
const profile=detail.all().find(n=>n.tagName==='select'&&n.children.some(child=>child.value==='reviewer'));
const preview=detail.all().find(n=>n.textContent==='预览逐工具审批配置');
profile.value='reviewer';const pendingProfile=preview.click();
assert.equal(requests.at(-1).route,'connection-template');
assert.equal(requests.at(-1).args.approvalProfile,'reviewer');
profile.value='inspection';requests.at(-1).resolve({...template('connection'),text:'Wrong preset'});
await pendingProfile;assert(!textField(),'a stale template cannot replace the visible choice');
const chosen=preview.click();requests.at(-1).resolve({...template('connection'),text:'Public inspection template'});
await chosen;assert.equal(textField().value,'Public inspection template');
context.clearConnectionConfig();

// Changing the catalog only refreshes the public template, including approval presets.
let catalog=detail.querySelector('[data-catalog]');
assert.equal(catalog.value,'default');
catalog.value='lean';loading=catalog.listeners.change();
assert.equal(requests.at(-1).args.leanCatalog,true);
assert(detail.querySelector('[data-issue-credential]').disabled);
assert(detail.all().filter(n=>n.tagName==='select')[0].disabled);
requests.at(-1).resolve(template('connection'));await loading;
assert.equal(catalog.value,'default');assert.match(errors.at(-1).message,/工具声明选项不一致/);
catalog.value='lean';loading=catalog.listeners.change();
detail.querySelector('[data-restrictions]').value='seat-a,seat-b';
const leanTemplate={...template('connection'),leanCatalog:true,text:'Public lean configuration'};
requests.at(-1).resolve(leanTemplate);await loading;
detail=root.firstElementChild;
assert.equal(detail.querySelector('[data-catalog]').value,'lean');
assert.equal(detail.querySelector('[data-restrictions]').value,'seat-a,seat-b');
const leanPreview=detail.all().find(n=>n.textContent==='预览逐工具审批配置').click();
assert.equal(requests.at(-1).route,'connection-template');assert.equal(requests.at(-1).args.leanCatalog,true);
requests.at(-1).resolve(leanTemplate);await leanPreview;
assert.equal(textField().value,leanTemplate.text);context.clearConnectionConfig();
const leanIssue=detail.querySelector('[data-issue-credential]').click();
assert.equal(requests.at(-1).route,'credential');assert.equal(requests.at(-1).args.leanCatalog,true);
assert.equal(requests.at(-1).args.assignmentIds.join(','),'seat-a,seat-b');
requests.at(-1).resolve({token:'fixture',download:{text:'Synthetic',filename:'example.toml'}});await leanIssue;
context.clearConnectionConfig();
detail.remove();context.connectionDetails({id:'host',state:'pending',accountAccess:'collaborator'},root);
detail=root.firstElementChild;catalog=detail.querySelector('[data-catalog]');catalog.value='lean';
loading=catalog.listeners.change();assert.equal(requests.at(-1).args.identityMode,'native');
requests.at(-1).reject(Error('Synthetic unavailable'));await loading;
assert.equal(detail.all().find(n=>n.tagName==='select').disabled,true);
assert.equal(catalog.disabled,false);
detail.remove();context.connectionDetails({id:'host',state:'active',host:'opencode'},root);
detail=root.firstElementChild;
const plugin=detail.all().find(n=>n.textContent==='下载正文去重插件（可选）');
const priorDownloads=downloads.length;
const pending=plugin.click();
assert.equal(requests.at(-1).route,'connection-template');
assert.equal(requests.at(-1).args.contextPlugin,true);
requests.at(-1).resolve({...template('connection'),contextPlugin:{source:'Example optional plugin',filename:'optional.js'}});
await pending;
assert.deepEqual(downloads.at(-1),{text:'Example optional plugin',filename:'optional.js'});
const stalePlugin=plugin.click();state.authEpoch++;
requests.at(-1).resolve({...template('connection'),contextPlugin:{source:'stale',filename:'stale.js'}});
await stalePlugin;assert.equal(downloads.length,priorDownloads+1);
assert(!detail.all().some(n=>n.textContent==='生成自动接续配置'),'no shared-identity capture');
for(const host of ['opencode','codex']){
  detail.remove();context.connectionDetails({id:'host',state:'active',host},root,'native',template('native'));
  detail=root.firstElementChild;
  const generate=detail.all().find(n=>n.textContent==='生成自动接续配置');
  const major=detail.all().find(n=>n.tagName==='select'&&n.value==='1');
  if(host==='opencode')major.value='2';
  const producing=generate.click();
  const req=requests.at(-1);
  assert.equal(req.route,'connection-template');assert.equal(req.args.compactResume,true);
  assert.equal(req.args.identityMode,'native');assert.equal(req.args.openCode2,host==='codex'?undefined:true);
  const file=host==='codex'?'.codex/hooks.json':'.opencode/plugins/mindpond-compact-demo/index.ts';
  const config={...template('native'),files:{[file]:'synthetic public config'}};
  req.resolve(config);await producing;
  const action=detail.all().find(n=>n.textContent===(host==='codex'?'下载压缩钩子':'下载接续插件'));
  await action.click();
  assert.equal(downloads.at(-1).filename,file.split('/').at(-1));
  const count=downloads.length;
  const stale=generate.click();state.authEpoch++;requests.at(-1).resolve(config);await stale;
  await action.click();assert.equal(downloads.length,count,'old login cannot download a new plugin');
}
console.log('PASS opt-in templates for native Codex and OpenCode, explicit V2 config and stale-login download fences');

const diagnostics=make('section');ids.officeDiagnostics=diagnostics;
context.states={active:'启用'};
state.data.agents=[{id:'host',name:'Host',state:'active'}];
state.data.offices=[{id:'office',title:'办公室',state:'active'}];
state.data.characters={roles:[{id:'role',binding_id:'binding',name:'审查角色',state:'active',connection:{connectorId:'host',bindingId:'binding'}}]};
state.data.modelChecks=[{roleId:'role',bindingId:'binding',officeId:'office',checks:{
  office:{outcome:'observed'},tasks:{outcome:'approval_blocked'}
}}];
vm.runInContext(source.slice(source.indexOf('  function renderDiagnostics('),source.indexOf('  function renderRoomChoices(')),context);
context.renderDiagnostics();
const diagnosticHas=text=>diagnostics.all().some(n=>n.textContent===text);
assert(diagnosticHas('Office 身份 · 已收到回执'));
assert(diagnosticHas('任务读取 / 交付预检 · 宿主报告 · 审批阻拦'));
assert(diagnosticHas('Memory 身份 · 等待回执'));
assert(diagnosticHas('任务更新工具（领取、提交） · 等待回执'));
const prepare=diagnostics.all().find(n=>n.textContent==='重新生成聊天诊断').click();
assert.equal(requests.at(-1).route,'model-check');
assert.equal(requests.at(-1).args.roleId,'role');
requests.at(-1).resolve({diagnosticId:'check-token',officeId:'office'});
await prepare;
assert.equal(title.textContent,'聊天诊断指令');
assert.equal(textField().value.match(/"diagnosticId":"check-token"/g).length,4);
assert.match(textField().value,/Office office_guided_task_read.*"officeId":"office"/);
context.clearConnectionConfig();
console.log('PASS model check UI: separate observed, missing and host-reported stages and copyable scoped checkout instructions');

console.log('PASS config UI: default connection identity, pending-download exclusion, failed/mismatched-mode rollback, edits retained during loading, stale-policy switch refusal and confirmation/login fencing, template and one-time config copy, manual fallback and secret cleanup');

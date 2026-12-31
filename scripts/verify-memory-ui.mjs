/** Exercise the actual page handlers with deterministic delayed responses. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const source=await fs.readFile(new URL('../web/app.js',import.meta.url),'utf8');
const html=await fs.readFile(new URL('../web/index.html',import.meta.url),'utf8');
const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);assert.equal(ids.length,new Set(ids).size,'page IDs must be unique');
for(const [,id] of source.matchAll(/\$\('([^']+)'\)/g))assert(ids.includes(id),'missing page control: '+id);
const nodes=new Map();const element=id=>{if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',hidden:false,checked:false,disabled:false,children:[],classList:{add(){},contains(){return false}},replaceChildren(...c){this.children=c;},append(...c){this.children.push(...c);},onchange(){}});return nodes.get(id);};
for(const [id,value] of Object.entries({query:'first query',searchLimit:'10',searchDepth:'2',searchScore:'.3',searchOwner:'role-a'}))element(id).value=value;
const requests=[],state={selected:new Map()};let exported,apiCalls=0;
const context=vm.createContext({$:element,state,assignmentSelection:new Map(),memoryOffices:[{id:"room",title:"Room"}],memoryRoles:[{id:'role-a',name:'Role A',state:'active'},{id:'role-b',name:'Role B',state:'active'}],performance:{now:()=>1},api:()=>new Promise((resolve,reject)=>requests.push({resolve,reject})),empty:(title,note)=>({title,note}),text:()=>({append(){}}),button:()=>({}),document:{querySelectorAll:()=>[]},console});
vm.runInContext(source.slice(source.indexOf('function memoryRoleName('),source.indexOf('function memoryConnectionStatus(')),context);
vm.runInContext(source.slice(source.indexOf('const relationLabels ='),source.indexOf('function evidenceView(')),context);
assert.equal(context.relationLabel({relation:'supersedes',direction:'incoming'}),'对方替代了本条');
assert.equal(context.relationLabel({relation:'supersedes',direction:'incoming'},true),'本条替代了对方');
assert.equal(context.relationLabel({relation:'contradicts',direction:'mutual'},true),'两条记忆存在冲突');
assert.match(context.sourceLabel({context:'repo',revision:'1',observedAt:'2024-01-01',effectiveFrom:'2024-01-03'}),/观察于 2024-01-01.*自 2024-01-03 生效/);
const originalRoles=context.memoryRoles;
context.memoryRoles=[{id:'12345678-a',name:'张三',connectorName:'Codex',memoryCount:2},{id:'12345678-b',name:'张三',memoryCount:0},{id:'unique',name:'李四'}];
const duplicateLabels=context.memoryRoles.slice(0,2).map(r=>context.memoryRoleName(r));
assert.notEqual(duplicateLabels[0],duplicateLabels[1]);assert.match(duplicateLabels[0],/Codex.*2 条记忆/);assert.match(duplicateLabels[1],/未连接.*0 条记忆/);
assert.equal(context.memoryRoleName(context.memoryRoles[2]),'李四');
assert(context.ownerLabel({kind:'agent',id:'12345678-b'}).includes(duplicateLabels[1]));
context.memoryRoles=originalRoles;
const guidedResults=[];
context.memoryUI={setSearching(){},recent(){},searchMiss:()=>({empty:true}),practiceStep:hits=>guidedResults.push(hits.map(hit=>hit.id))};
let feedbackPages=[];
context.usageUI={search(pages){feedbackPages=pages.slice();}};
const episodes=await fs.readFile(new URL('../web/memory-episodes.js',import.meta.url),'utf8');
for(const [,id] of episodes.matchAll(/\$\('([^']+)'\)/g))assert(ids.includes(id),'missing episode control: '+id);
context.window={};
for(const id of ['episodeDialog','resetOptions'])element(id).addEventListener=()=>{};
vm.runInContext(episodes,context);
context.episodeUI=context.window.MindPondEpisodes({$:element});
element('searchSituation').value='purpose=复核，stage=预发';
assert.equal(JSON.stringify(context.episodeUI.situation()),JSON.stringify([{key:'purpose',value:'复核'},{key:'stage',value:'预发'}]));
element('searchTaskKey').value='task-42';
const search=source.slice(source.indexOf('async function search()'),source.indexOf('\nfunction selectionChanged()'));
vm.runInContext('let searchRevision=0;'+search+'\nglobalThis.invoke=search;',context);
const first=context.invoke();element('query').value='second query';element('searchOwner').value='role-b';const second=context.invoke();
const response={results:[],recallId:'fixture'};requests[1].resolve(response);await second;const applied=element('searchSummary').textContent;assert(applied.includes('second query')&&applied.includes('Role B'));
requests[0].resolve(response);await first;assert.equal(element('searchSummary').textContent,applied,'late first result must not overwrite current scope');assert.equal(state.search.request.ownerRoleId,'role-b');
assert.equal(state.search.request.situation[1].value,'预发');assert.equal(state.search.request.runId,'task-42');
assert.deepEqual(feedbackPages.map(page=>page.recallId).join(','),'fixture','only the latest visible page is rateable');
assert.equal(guidedResults.length,1,'a late response cannot change the guidance for the current result');
assert.equal(element('recallActions').hidden,true);
assert.equal(element('searchResults').children[0].empty,true);
const clear=source.slice(source.indexOf('function clearAssignmentSelection()'),source.indexOf("on('assignSelected'"));vm.runInContext(clear,context);
element('query').value='obsolete';const pending=context.invoke();context.assignmentSelection.set('before','old');element('searchOwner').value='role-a';element('searchOwner').onchange();
assert.equal(feedbackPages.length,0,'feedback receipt must clear with owner change');
assert.equal(context.assignmentSelection.size,0);
assert.equal(element('searchResults').children.length,0);
assert.equal(element('copySearch').disabled,true);
requests[2].reject(Error('old request failed'));await pending;assert.equal(state.search,null);assert.match(element('searchSummary').textContent,/尚未搜索/);
{
  const originalApi=context.api;
  const calls=[];
  context.button=(label,action)=>({label,action});
  context.document.createElement=()=>({append(){}});
  context.card=()=>({append(){},querySelector:()=>({prepend(){}})});
  context.api=async(url,body)=>{
    calls.push(body);
    return {results:[{id:String(calls.length),depth:0,content:'full '+calls.length,score:1}],nextCursor:body.cursor?null:'opaque',remaining:body.cursor?0:1};
  };
  await context.invoke();
  const more=element('searchResults').children.at(-1);
  assert.match(more.label,/加载更多完整记忆/);
  await more.action();
  assert.equal(calls[1].cursor,'opaque');
  assert.equal(calls[0].ownerRoleId,calls[1].ownerRoleId);
  assert.equal(element('searchResults').children.length,2);
  assert.equal(element('recallActions').hidden,false);
  assert.equal(guidedResults.at(-1).join(','),'1,2','finding a saved note must consider every loaded page');
  assert.equal(state.search.continuations[0].results[0].content,'full 2');
  context.api=originalApi;
}
context.URLSearchParams=URLSearchParams;context.scope=()=>({});context.selectionChanged=()=>{};state.page=0;
const library=source.slice(source.indexOf('async function loadLibrary()'),source.indexOf('\nasync function openMemory('));vm.runInContext('let libraryRevision=0;'+library+'\nglobalThis.library=loadLibrary;',context);
const queries=[];context.api=url=>new Promise(resolve=>queries.push({url,resolve}));element('libraryOwner').value='role-a';const listA=context.library();element('libraryOwner').value='role-b';const listB=context.library();queries[1].resolve({nodes:[],total:0});await listB;queries[0].resolve({nodes:[],total:0});await listA;assert.match(element('librarySummary').textContent,/Role B/);assert.equal(new URL('http://fixture/'+queries[1].url).searchParams.get('ownerRoleId'),'role-b');assert.equal(new URL('http://fixture/'+queries[1].url).searchParams.get('domains'),null,'Browser sends the selected owner; only the server resolves its namespace');
const downloaded=source.slice(source.indexOf("on('downloadRoleMemory',"),source.indexOf('\nlet memoryOwnerSyncPending='));
context.on=(_id,fn)=>{context.download=fn;};context.memoryMcpUrl=null;context.memoryConnected=true;context.Blob=Blob;context.URL={createObjectURL:blob=>{exported=blob;return 'blob:fixture';},revokeObjectURL(){}};context.setTimeout=()=>0;context.updateRoleConnection=()=>{};context.refreshMeta=async()=>{};context.document.createElement=()=>({click(){}});
context.api=async()=>{apiCalls++;return {roleId:'role-a',memoryMcpUrl:'https://memory.example/prefix/memory/mcp',configuration:{mime:'application/json',filename:'fixture.json',text:JSON.stringify({mcp:{mindpond_office:{url:'https://memory.example/prefix/mcp'},mindpond_memory:{url:'https://memory.example/prefix/memory/mcp'}}})}};};element('roleConnectionRole').value='role-a';vm.runInContext(downloaded,context);
await assert.rejects(context.download(),/服务地址/);assert.equal(apiCalls,0);
context.memoryMcpUrl='https://memory.example/prefix/memory/mcp';context.memoryRoles[0].hasMemoryCredential=true;
await assert.rejects(context.download(),/确认替换/);assert.equal(apiCalls,0);
context.memoryRoles[0].hasMemoryCredential=false;await context.download();const config=JSON.parse(await exported.text());assert.deepEqual(Object.keys(config),['mcp'],'OpenCode rejects extra top-level roleId');assert.equal(config.mcp.mindpond_office.url,'https://memory.example/prefix/mcp');assert.equal(config.mcp.mindpond_memory.url,'https://memory.example/prefix/memory/mcp');assert.equal(apiCalls,1);
const modelButtons=[];context.Option=function(label,value){this.label=label;this.value=value;};context.button=label=>{const b={label};modelButtons.push(b);return b;};
context.api=async()=>({localInference:{enabled:false,reason:'text_mode'},activeProfile:'fixture',preferredProfile:'fixture',profiles:[{id:'legacy',label:'Base'},{id:'fixture',label:'Model',spaceKey:'fixture-space',coverage:{complete:false,indexed:0,required:1},error:'text_mode'}],rerankers:[{id:'rank',label:'Rank'}]});element('searchReranker').value='rank';
vm.runInContext(source.slice(source.indexOf('async function refreshRetrieval()'),source.indexOf("\non('refreshRetrieval'")),context);await context.refreshRetrieval();
assert.match(element('retrievalStatus').textContent,/当前使用文本检索/);assert(!modelButtons.some(b=>b.label.includes('构建下一批')));assert(modelButtons.find(b=>b.label==='启用模型').disabled);assert.equal(element('searchReranker').value,'');assert(element('searchReranker').children.find(o=>o.value==='rank').disabled);
modelButtons.length=0;context.api=async()=>({localInference:{enabled:true},activeProfile:'legacy',preferredProfile:'legacy',profiles:[{id:'fixture',label:'Model',spaceKey:'fixture-space',coverage:{complete:false,indexed:0,required:1},error:'model_or_device_unavailable'}],rerankers:[]});await context.refreshRetrieval();assert(modelButtons.some(b=>b.label.includes('构建下一批')),'An installed runtime may retry a failed model/device build after recovery');
console.log('PASS real memory page handlers: controls present, stale searches suppressed, scope changes cancel old results, no guessed endpoints or silent credential rotation, valid dual-MCP export');

// Exercise the real owner projection and delayed responses, including a deleted
// role in another tab. Labels never stand in for identity.
context.updateRoleConnection=()=>{};context.selectionChanged=()=>{};
vm.runInContext(source.slice(source.indexOf('let memoryOwnersRevision='),source.indexOf('async function refreshMeta()')),context);
for(const id of ['libraryOwner','searchOwner','assignmentRole','roleConnectionRole'])element(id).replaceChildren=function(...children){this.children=children;this.value=children[0]?.value??'';};
for(const id of ['libraryOwner','searchOwner']){
  const select=element(id);
  let selected='';
  Object.defineProperties(select,{
    value:{get:()=>selected,set:v=>{selected=select.children.some(o=>o.value===v)?v:'';}},
    selectedOptions:{get:()=>select.children.filter(o=>o.value===selected)}
  });
  select.add=option=>select.children.push(option);
}
const duplicateCatalog={roles:[{id:'same-id',name:'张三',state:'active',memoryCount:1},{id:'same-id',name:'张三',state:'active',memoryCount:1},{id:'different-id',name:'张三',state:'active',memoryCount:0}],offices:[]};
context.applyMemoryOwners(duplicateCatalog);
assert.equal(element('libraryOwner').children.length,4,'all, human-only, two distinct IDs, never three repeated names');
assert.equal(element('libraryOwner').children[1].value,'user');
assert.notEqual(element('libraryOwner').children[2].label,element('libraryOwner').children[3].label);
for(let i=0;i<3;i++)context.applyMemoryOwners(duplicateCatalog);
assert.equal(element('searchOwner').children.length,3,'repeated refreshes replace choices');
element('libraryOwner').value='same-id';element('searchOwner').value='same-id';element('assignmentRole').value='same-id';
context.applyMemoryOwners({roles:[duplicateCatalog.roles[2]],offices:[]});
for(const id of ['libraryOwner','searchOwner']){
  assert.equal(element(id).value,'same-id');
  assert(element(id).selectedOptions[0].disabled,'missing owner is explicit, not all');
}
context.api=()=>{throw Error('unavailable scope must not reach the API');};
await context.library();
await assert.rejects(context.invoke(),/归属/);
assert.equal(element('nextPage').disabled,true);
assert.equal(element('prevPage').disabled,true);
assert.equal(element('assignmentRole').value,'');assert(element('confirmAssignment').disabled);assert.equal(state.search,null);
assert.match(element('librarySummary').textContent,/筛选已失效/);
const ownerRequests=[];context.api=()=>new Promise(resolve=>ownerRequests.push(resolve));
const stale=context.refreshMemoryOwners(),fresh=context.refreshMemoryOwners();
ownerRequests[1]({roles:[duplicateCatalog.roles[0]],offices:[]});await fresh;
ownerRequests[0](duplicateCatalog);await stale;
assert.equal(context.memoryRoles.length,1,'a late owner response must not restore removed roles');
assert.equal(element('libraryOwner').children.length,3);
context.document.querySelector=()=>null;
const lateBackground=context.refreshMemoryOwners(true);
context.document.querySelector=()=>({open:true});ownerRequests[2](duplicateCatalog);await lateBackground;
assert.equal(context.memoryRoles.length,1,'a dialog opened during a background request must retain its current choices');
element('libraryOwner').value='same-id';let finishOldLibrary;context.api=()=>new Promise(resolve=>{finishOldLibrary=resolve;});
const obsoleteLibrary=context.library();context.applyMemoryOwners({roles:[duplicateCatalog.roles[2]],offices:[]});
finishOldLibrary({nodes:[],total:0});await obsoleteLibrary;
assert.match(element('librarySummary').textContent,/筛选已失效/,'an old list response must not repopulate a deleted owner scope');
const ownerSync=source.slice(source.indexOf('let memoryOwnerSyncPending='),source.indexOf("window.addEventListener('focus',syncMemoryOwners)"));
vm.runInContext(ownerSync,context);context.memoryConnected=true;context.document.hidden=false;context.document.querySelector=()=>null;let ownerSyncCalls=0;
context.refreshMemoryOwners=async()=>{ownerSyncCalls++;};await context.syncMemoryOwners();assert.equal(ownerSyncCalls,1);
context.document.querySelector=()=>({open:true});await context.syncMemoryOwners();assert.equal(ownerSyncCalls,1,'open forms must retain their current inputs');
context.document.querySelector=()=>null;context.document.hidden=true;await context.syncMemoryOwners();assert.equal(ownerSyncCalls,1,'hidden tabs do not poll');
console.log('PASS owner catalog: same-ID duplicates removed, same-name identities distinct, refreshed lists replace stale selections, delayed responses fenced, forms/hidden tabs preserved');

// Organization lists and detail reads must not paint a previous owner's page.
context.document.hidden=false;
vm.runInContext(source.slice(source.indexOf('const tabState ='),source.indexOf('async function api(url'))+'globalThis.tab=tabState;',context);
assert.equal(context.tab.read('draft'),null);
context.tab.write('draft','retry');
assert.equal(context.tab.read('draft'),'retry','retry keys also survive when browser storage is disabled');
context.tab.write('draft',null);
assert.equal(context.tab.read('draft'),null);
context.sessionStorage={getItem(){return null;},setItem(){},removeItem(){}};
context.ownerSelection=value=>value==='user'?{kind:'user',id:'default'}:{kind:value.split(':')[0],id:value.split(':').slice(1).join(':')};
context.types=()=>{};context.options=()=>{};
context.organizationGuide={reset(){}};
vm.runInContext(source.slice(source.indexOf('const requestEventPages='),source.indexOf('async function nextOrganizationBatch()')),context);
const organizationRequests=[];context.api=url=>new Promise(resolve=>organizationRequests.push({url,resolve}));
element('orgOwner').value='agent:role-a';const orgA=context.loadOrganizationRequests();
element('orgOwner').value='office:room';const orgB=context.loadOrganizationRequests();
organizationRequests[1].resolve({requests:[]});await orgB;
const currentRows=element('requestList').children;organizationRequests[0].resolve({requests:[{requestId:'obsolete',spaceId:'wrong',memoryType:'fact',status:'queued',total:2}]});await orgA;
assert.equal(element('requestList').children,currentRows,'late request list must not overwrite the selected owner');
element('orgOwner').value='agent:role-a';const detail=context.inspectOrganizationRequest('obsolete');
context.invalidateOrganizationOwner();element('orgOwner').value='office:room';
organizationRequests[2].resolve({requestId:'obsolete'});await detail;assert.equal(state.request,null);
assert.equal(organizationRequests.length,3,'an invalidated detail must not fetch or paint its events');
state.request={requestId:'removed-owner'};element('orgOwner').value='agent:same-id';
context.applyMemoryOwners({roles:[],offices:[]});assert.equal(state.request,null,'owner deletion in a different tab clears organization detail');assert.equal(element('orgOwner').value,'user');
vm.runInContext(source.slice(source.indexOf('function lockOrganizationScope('),source.indexOf("on('seeAssist'")),context);
vm.runInContext(source.slice(source.indexOf('async function claim('),source.indexOf('function displayOrganizationTask(')),context);
let emptyClaims=0;
context.organizationGuide={empty(){emptyClaims++;}};
context.scope=()=>({spaceId:'fixture',memoryType:'fact'});context.notice=()=>{};let completeClaim;
context.api=()=>new Promise(resolve=>completeClaim=resolve);const claiming=context.claim();assert(state.claiming);for(const id of ['orgOwner','orgSpace','orgType','reviewMode','claim','startRequest'])assert(element(id).disabled);
await assert.rejects(context.claim(),/当前领取/);completeClaim({job:null});await claiming;assert(!state.claiming);assert(!element('orgOwner').disabled);
assert.equal(emptyClaims,1,'show guidance when the server issued no lease');
console.log('PASS organization owner changes/deletion fence delayed lists and details; pending claims cannot overlap or change owner');

{
  const select={value:'',add(){},replaceChildren(){}};
  const fields={opKind:{value:'associate'},orgRelation:select,orgWeight:{value:'0.7'},orgReason:{value:'updated'},orgContext:{value:'v2'},profileTarget:{value:''}};
  const task={job:{members:['a','b','c'].map(id=>({membership:{id}}))}};
  const local=vm.createContext({$:id=>fields[id],state:{task},chosen:()=>['a','c']});
  vm.runInContext(source.slice(source.indexOf('const relationLabels ='),source.indexOf('function relationLabel(')),local);
  vm.runInContext(source.slice(source.indexOf('function sourceRelation('),source.indexOf('async function showProfile(')),local);
  select.value='updates:reverse';
  const op=local.humanPlan().operations[0];
  assert.equal(op.relation,'updates');
  assert.equal(op.membershipIds.join(','),'c,a');
  assert.equal(local.sourceRelation(task,op.membershipIds,op.relation),'来源 3 更新了 来源 1');
  console.log('PASS organization relation direction agrees with the preview and the proposal.');
}

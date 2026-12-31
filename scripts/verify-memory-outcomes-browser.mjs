/** Disposable test of human feedback, scoped handoff and task attribution.
 * Run after building with node --import tsx scripts/verify-memory-outcomes-browser.mjs. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.ts';
import {roleRuntimeId} from '../src/core/roles.ts';
import {toolJson} from './helpers/tool-json.ts';
import {testRole,approveRole} from './helpers/role-fixture.ts';
import {testWeb} from './helpers/web-fixture.ts';
import {verifyOrganizationRole} from './helpers/verify-organization-guide.mjs';
import {verifyFirstUse} from './helpers/verify-first-use.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.MINDPOND_PLAYWRIGHT_PATH||'playwright');
const config={MINDPOND_EMBEDDING_MODE:'text',EMBEDDING_ZH_ENABLED:'false',MINDPOND_SEMANTIC_BUILD:'off'};
Object.assign(process.env,config);
delete process.env.MINDPOND_USAGE_CONTEXT;
const apiKey=randomUUID(),operatorKey=randomUUID(),shots=process.env.MINDPOND_CHECK_SCREENSHOTS;
const errors=[],fixture=await testRole();
const {graph,db,host,admin,roleId}=fixture;
const dbPath=(await db.get('PRAGMA database_list')).file;
const role='role:'+roleId,query='离线构建发布清单',reason='依照清单找到了离线镜像，省去了逐个检查仓库的步骤。';
const app=createOwnerMemoryServer(graph),client=new Client({name:'purpose-fixture',version:'1'});
const call=async(name,args={})=>toolJson(await client.callTool({
  name,arguments:args,_meta:{'ai.opencode/sessionID':'demo'}
}),'ok');
const review=(action,args={})=>graph.knowledgeReview.manage({action,...args},admin);
const usage=(action,args={})=>graph.manageUsage({action,...args},admin);
const target=c=>({binding:c.binding,epoch:c.epoch});

async function seed(){
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([app.server.connect(a),client.connect(b)]);
  await graph.roles.observeChat(host);
  const other={...host,nativeChatId:'curation-02',runtimeId:roleRuntimeId('human','host','opencode','curation-02')};
  const request=await graph.roles.application({action:'submit',name:'资料整理员',introduction:'核对来源',reason:'仅处理指定资料',key:'second'},other);
  const alt=await approveRole(graph,request,admin);
  await graph.roles.observeChat(other);
  const access=await graph.curation.status();
  const first=access.choices.find(c=>c.roleId===roleId),second=access.choices.find(c=>c.roleId===alt.roleId);
  assert(first&&second);
  const grant=await graph.curation.configure(access.revision,target(first));
  // Enough real materials to cross a page boundary.
  for(let i=0;i<21;i++)
    await call('memory_save',{idempotencyKey:'extra-'+i,content:'现场校准记录 '+i+'。示波器探头应按量程选择，记录读数。'});
  await graph.taskRecording.configure({mode:'deep',expectedRevision:0},admin);
  const goal='核对构建机是否可以离线交付',title='核对构建机是否可以离线交付';
  const {uid,taskId}=await graph.roleContinuity.assign({roleId,human:true},{goal,key:'inspect'});
  const source={kind:'role',roleId,taskId,officeId:null};
  await graph.taskRegistry.configure({source,uid,expectedRevision:0,expectedSourceRevision:1,classification:{},
    parentUid:null,acceptance:{mode:'human',template:'review',version:'1'}},admin);
  await graph.roleContinuity.claim({roleId},{uid,expectedRevision:1});
  await call('memory_save',{idempotencyKey:'unknown',content:'离线构建发布清单中的下载记录应定期核对。'});
  const memory=await call('memory_save',{idempotencyKey:'example',
    sourceRefs:[{uri:'doc:build/offline',revision:'2.1',effectiveFrom:'2026-01-10',context:'交付规则'}],
    content:'离线构建发布清单。内网构建机优先使用离线镜像，先核对依赖版本。联网环境仍需验证上游变更。'});
  const look=async(key,why)=>{
    const read=await call('memory_search',{query,view:'full',...(key==='again'?{asOf:'2026-06-01'}:{}),situation:[
      {key:'environment',value:'受限网络'},{key:'constraint',value:'保留回滚包'}]});
    await call('memory_use_report',{recallId:read.recallId,reportId:key,task:goal,outcome:'completed',
      observations:[{memoryId:memory.id,disposition:'used',reason:why,context:'构建机只能访问内网，镜像清单已签名。'}]});
    return read.recallId;
  };
  const previous=await look('initial','依照清单找到了离线镜像。'),receipt=await look('again',reason);
  await graph.roleContinuity.updateTask({roleId},{reason:'submit',key:'deliver',
    task:{id:taskId,expectedRevision:2,title,status:'done',progress:'已检查清单'}});
  await graph.taskRegistry.assess({source,decision:{uid,version:1,expectedSourceRevision:3,expectedReviewRevision:0,
    verdict:'accept',key:'checked',note:'材料完整'}},admin);
  const detail=await usage('detail',{itemId:receipt}),version=detail.impacts.find(i=>i.id===memory.id).version;
  const mark={recallId:receipt,memoryId:memory.id,version,purpose:'knowledge',value:'helped'};
  await usage('impact',{...mark,recallId:previous,expected:0});
  await usage('impact',{...mark,recallId:previous,purpose:'rule',expected:1});
  const listing=await review('sources',{space:role});
  assert(listing.nextOffset);
  const asset=listing.sources.find(m=>m.id==='memory:'+memory.id);assert(asset);
  const pin={id:asset.id,fingerprint:asset.fingerprint};
  const reports=await review('reports',{space:role,pin});
  const job=await review('assign',{space:role,pins:[{...pin,includeReports:reports.fingerprint}],
    revision:grant.revision,target:target(first)});
  const curate=args=>call('memory_action',{tool:'memory_curator',arguments:args});
  const packet=await curate({action:'field_next'});
  assert.equal(packet.jobId,job.jobId);
  const cite=(supports,quote)=>({id:asset.id,supports,quote});
  const skill={kind:'skill',title:'离线打包前的版本核对',topic:'technique',condition:'仅在内网构建机使用',
    content:'先确认离线镜像可读，再按清单逐项检查版本。',limits:'联网环境仍需验证上游变更。',check:'比较锁文件与签名清单。',
    benefit:'减少逐个定位依赖的时间，尚无计时对照。',
    citations:[cite('condition','内网构建机'),cite('content','依照清单找到了离线镜像'),cite('limits','联网环境仍需验证上游变更。')]};
  const knowledge={kind:'knowledge',topic:'technique',title:'离线镜像与依赖清单的关系',condition:'有可核验的签名清单',
    content:'镜像提供离线依赖，清单记录应使用的版本。',limits:'清单过期时先更新，不能据此判断当前版本。',
    citations:[cite('content','先核对依赖版本')]};
  await curate({action:'field_propose',jobId:job.jobId,drafts:[skill,knowledge]});
  return {first,second,mark,asset};
}

let web,browser;
try{
  const seedData=await seed();
  console.log('PASS synthetic roles, two receipts, one delivery and mixed draft packet');
  web=await testWeb(dbPath,{...config,MEMORY_API_KEY:apiKey,MEMORY_OPERATOR_KEY:operatorKey,
    MINDPOND_LOG_DIR:join(dirname(dbPath),'logs')});
  const attempt=headers=>fetch(web.base+'/api/memory/usage',{method:'POST',
    headers:{'content-type':'application/json','x-api-key':apiKey,...headers},
    body:JSON.stringify({action:'impact',...seedData.mark,expected:0})});
  assert.equal((await attempt({})).status,403);
  assert.equal((await attempt({'x-operator-key':operatorKey,origin:'https://example.invalid'})).status,403);
  assert.equal((await usage('detail',{itemId:seedData.mark.recallId})).impacts.find(i=>i.id===seedData.mark.memoryId).revision,0);
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,headless:true});
  if(shots)await mkdir(shots,{recursive:true});
  for(const [width,height] of [[1440,970],[390,844],[320,700]]){
    const ctx=await browser.newContext({locale:'zh-CN',viewport:{width,height},isMobile:width<600,hasTouch:width<600,reducedMotion:'reduce'});
    const page=await ctx.newPage();page.setDefaultTimeout(8000);
    ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
    page.on('pageerror',e=>errors.push(e.message));
    ctx.on('request',r=>{if([apiKey,operatorKey,seedData.mark.recallId,seedData.mark.memoryId,encodeURIComponent(query)].some(s=>r.url().includes(s)))errors.push('private value in URL');});
    try{
      await exercise(page,width,seedData);
      console.log('PASS '+width+' px');
    }catch(e){
      if(shots)await page.screenshot({path:join(shots,'failure.png')});
      if(errors.length)console.error(errors);
      throw e;
    }finally{await ctx.close();}
  }
  assert.deepEqual(errors,[]);
  await checkAttribution(seedData.mark);
  await checkSearchEnvironment();
  await verifyOrganizationRole({browser,web,apiKey,operatorKey,graph,call,first:seedData.first});
  await verifyFirstUse({browser,dir:dirname(dbPath),config,apiKey,operatorKey});
}finally{
  await browser?.close();await web?.stop();
  await client.close();await app.server.close();await fixture[Symbol.asyncDispose]();
}

async function checkSearchEnvironment(){
  const cue='空港绿色信号',key='环境接续复核';
  const situation=[{key:'environment',value:'内网构建机'},{key:'env.packages',value:'离线镜像'}];
  const {id}=await call('memory_save',{idempotencyKey:key,content:'打包前同步内部依赖，核实清单版本并验证构建结果。'});
  const {updatedAt}=await call('memory_get',{nodeId:id});
  const [{id:membershipId}]=await graph.getMemberships(id,{activeOnly:true});
  await graph.manageEpisodes({action:'record',key,conditions:situation,cues:[cue],reason:'限定设备和依赖来源',
    members:[{nodeId:id,updatedAt,membershipId}]},admin);
  const save=await call('memory_search',{query:'准备本次交付',situation,env:'remember'});
  assert.equal(save.environment,'remembered');
  const lookup={query:cue,situation:[{key:'purpose',value:'核对打包前的注意事项'}]};
  const hit=await call('memory_search',lookup);
  assert.equal(hit.assumed?.environment,situation[0].value);
  const context=await browser.newContext({locale:'zh-CN',viewport:{width:1366,height:768},reducedMotion:'reduce'});
  try{
    const page=await context.newPage();page.setDefaultTimeout(7500);
    const el=s=>page.locator(s).first();
    await page.goto(web.base+'/');
    await el('#apiKey').fill(apiKey);await el('#operatorKey').fill(operatorKey);
    await el('#operatorKey').press('Enter');
    await el('#memoryConnectionSettings[data-connected=true]').waitFor({state:'attached'});
    await page.evaluate(()=>show('usage'));
    await el('#usageRows .usage-record').waitFor();
    await el('#usageSearch').fill(cue);await el('#usageSearch').press('Enter');
    await el('#usageRows .usage-record:only-child button').click();
    const section=el('#usageDetail .usage-context [aria-label="沿用的环境"]');
    const stop=section.getByRole('button',{name:'停止沿用这组环境'});
    await stop.waitFor();
    assert((await section.innerText()).includes('离线镜像'));
    assert(!(await section.innerText()).includes('注意事项'));
    assert.equal(await section.evaluate(n=>n.scrollWidth>n.clientWidth+2),false);
    const inspect=async()=>graph.manageEpisodes({action:'receipt',recallId:hit.recallId},admin);
    assert((await inspect()).inherited.current);
    if(shots)await page.screenshot({path:join(shots,'stateful-1366.png'),animations:'disabled'});
    await stop.click();await el('#memoryConfirm [value=cancel]').click();
    assert((await inspect()).inherited.current);
    await stop.click();await el('#memoryConfirm [value=confirm]').click();
    await section.getByText('这组假设已停用',{exact:false}).waitFor();
    assert(!(await inspect()).inherited.current);
    assert.deepEqual((await call('memory_search',lookup)).results,[]);
    console.log('PASS desktop — environment assumptions, cancellation, current snapshot only and subsequent recall');
    await el('[data-close="usageDialog"]').click();
    await el('#openEpisodes').click();
    const box=el('#episodeDialog'),button=name=>box.getByRole('button',{name,exact:true}).first();
    await button('环境字段').click();
    await box.getByPlaceholder('名称、别名或触发线索').fill('env.packages');
    await button('查找').click();
    await button('核对原文与字段').click();
    const field=box.locator('.episode-field[data-key="env.packages"]');
    await field.getByText('当时的条件　env.packages = 离线镜像').waitFor();
    await field.getByLabel('这个条件描述谁').fill('构建机');
    await field.getByLabel('属性名称').fill('依赖来源');
    await field.getByLabel('别名（选填）').fill('env.依赖来源');
    await field.getByLabel('最长沿用时间（分钟）').fill('120');
    const alias={query:cue,situation:[situation[0],{key:'env.依赖来源',value:situation[1].value}]};
    const read=()=>call('memory_search',alias);
    const evidence=box.locator('.field-origin blockquote');
    assert.match(await evidence.innerText(),/打包前同步内部依赖/);
    const inView=async target=>target.evaluate(n=>{
      const box=n.getBoundingClientRect(),area=document.getElementById('episodeBody').getBoundingClientRect();
      return box.top>=area.top&&box.bottom<=area.bottom;
    });
    assert(await inView(evidence)&&await inView(button('核准字段')),'Read the evidence and approve without scrolling');
    if(shots)await page.screenshot({path:join(shots,'fields-review.png'),animations:'disabled'});
    assert.deepEqual((await read()).results,[]);
    await button('核准字段').click();
    await el('#memoryConfirm [value=cancel]').click();
    assert.deepEqual((await read()).results,[]);
    await button('核准字段').click();
    await el('#memoryConfirm [value=confirm]').click();
    await field.locator('summary .badge:text-is("已启用")').waitFor();
    const after=await read();
    assert.equal(after.results[0].id,id);
    assert.deepEqual(after.interpreted,{'env.依赖来源':'env.packages'});
    assert.equal(await box.evaluate(n=>n.scrollWidth>n.clientWidth+2),false);
    const alternate={key:'env.packages',value:'上游仓库'};
    const second=await call('memory_save',{idempotencyKey:'second-field',content:'从上游仓库下载时，检查发行签名。'});
    const item=await call('memory_get',{nodeId:second.id});
    const [placement]=await graph.getMemberships(second.id,{activeOnly:true});
    await graph.manageEpisodes({action:'record',key:'second',conditions:[situation[0],alternate],cues:[cue],
      reason:'同一设备，改用上游仓库需要额外检查。',members:[{nodeId:second.id,updatedAt:item.updatedAt,membershipId:placement.id}]},admin);
    const action=(tool,args)=>call('memory_action',{tool,arguments:args});
    for(const fact of [situation[1],alternate]){
      const goal='核实'+fact.value+'的依赖';
      const t=await action('memory_task_create',{key:goal,goal,start:true});
      const attempt=key=>call('memory_search',{query:cue,situation:[situation[0],{key,value:fact.value}]});
      assert.deepEqual((await attempt('env.软件源')).verifyEnvironment,[fact.key]);
      assert.equal((await attempt(fact.key)).results.length,1);
      await action('memory_continuity_task',{key:'end-'+goal,reason:'verified',
        task:{id:t.taskId,title:goal,expectedRevision:t.revision,status:'done',progress:'核实依赖'}});
    }
    await button('环境字段').click();
    await box.getByPlaceholder('名称、别名或触发线索').fill('env.依赖来源');
    await button('查找').click();
    await box.getByText('构建机 · 依赖来源',{exact:true}).waitFor();
    if(shots)await page.screenshot({path:join(shots,'fields-list.png'),animations:'disabled'});
    await button('核对原文与字段').click();
    const repairs=box.getByRole('region',{name:'换名重查记录'});
    await repairs.getByText('env.软件源 是否指同一属性？').waitFor();
    assert.equal(await repairs.getByRole('button',{name:'首次查询'}).count(),2);
    assert.equal(await field.getByLabel('别名（选填）').inputValue(),'env.依赖来源');
    if(shots)await page.screenshot({path:join(shots,'fields-repair.png'),animations:'disabled'});
    await button('填入别名供核对').click();
    assert.equal(await field.getByLabel('别名（选填）').inputValue(),'env.依赖来源, env.软件源');
    assert.deepEqual((await call('memory_search',{query:cue,situation:[situation[0],{key:'env.软件源',value:'离线镜像'}]})).results,[]);
    await button('撤销字段').click();await el('#memoryConfirm [value=confirm]').click();
    await field.locator('summary .badge:text-is("已撤销")').waitFor();
    assert.deepEqual((await read()).results,[]);
    assert.equal((await call('memory_search',{query:cue,situation})).results[0].id,id);
    console.log('PASS desktop — vocabulary, exact original, cancel, approve, search by alias, revoke and role MCP');
  }catch(e){
    if(shots&&context.pages().length)await context.pages()[0].screenshot({path:join(shots,'fields-failure.png')});
    throw e;
  }finally{await context.close();}
}

async function checkAttribution(mark){
  const activity=async()=>(await graph.knowledge.run({action:'activity'},admin)).records;
  const forThisUse=r=>r.id===mark.memoryId&&r.recallId===mark.recallId&&r.stage==='used';
  assert((await activity()).find(forThisUse)?.impacts.environment==='problem');
  const {seq,focus}=await db.get(`SELECT x.seq,x.focus FROM memory_usage_context x
    JOIN memory_usage_items c USING(seq) WHERE c.recall_id=?`,mark.recallId);
  for(const key of ['uid','runId']){
    await db.run('UPDATE memory_usage_context SET focus=? WHERE seq=?',[JSON.stringify({...JSON.parse(focus),[key]:randomUUID()}),seq]);
    const items=await activity();
    assert(!items.some(e=>e.recallId===mark.recallId||e.reason===reason||e.impacts?.environment));
    assert(items.some(e=>e.impacts?.rule==='helped'),'the unrelated receipt must stay visible');
  }
  await db.run('UPDATE memory_usage_context SET focus=? WHERE seq=?',[focus,seq]);
  assert((await activity()).some(forThisUse));
  await graph.taskRecording.configure({mode:'basic',expectedRevision:1},admin);
  assert.deepEqual(await activity(),[]);
  await graph.taskRecording.configure({mode:'deep',expectedRevision:2},admin);
  assert.deepEqual(await activity(),[],'an old execution cannot re-enter a new recording window');
  assert((await usage('detail',{itemId:mark.recallId})).impacts.some(i=>i.marks.environment==='problem'));
  assert.deepEqual(await db.all('PRAGMA foreign_key_check'),[]);
  console.log('PASS mismatched task or execution suppressed, recording changes isolate earlier activity, local marks preserved');
}

async function exercise(page,width,{first,second,mark,asset}){
  const el=s=>page.locator(s).first(),click=s=>el(s).click(),visible=s=>el(s).waitFor({state:'visible'});
  const snap=async(name,s)=>{
    const overflow=await el(s).evaluate(root=>[document.documentElement,root,...root.querySelectorAll('.row,.review-fact,.usage-purpose,.mp-effect-task,.review-outline')]
      .filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>[n.id||n.className||n.tagName,n.scrollWidth-n.clientWidth]));
    assert.deepEqual(overflow,[],name+' overflow at '+width);
    if(shots){
      // Let a tall panel fit for documentation only. Interactions and
      // overflow assertions always use the original device viewport.
      const display=page.viewportSize(),height=Math.ceil((await el(s).boundingBox()).height);
      try{
        if(height+220>display.height)await page.setViewportSize({width,height:height+300});
        await el(s).evaluate(e=>e.scrollIntoView({block:'center'}));
        await el(s).screenshot({path:join(shots,name+'-'+width+'.png'),animations:'disabled'});
      }finally{if(page.viewportSize().height!==display.height)await page.setViewportSize(display);}
    }
  };
  const get=async()=> (await usage('detail',{itemId:mark.recallId})).impacts.find(i=>i.id===mark.memoryId);
  for(const k of Object.keys((await get()).marks))
    await usage('impact',{...mark,purpose:k,value:'clear',expected:(await get()).revision});
  await page.goto(web.base+'/');
  await visible('#memoryAccess #memoryAuthIssue');await el('#apiKey').fill(apiKey);
  await el('#operatorKey').fill(operatorKey);await el('#operatorKey').press('Enter');
  await visible('#memoryConnectionSettings[data-connected=true]');
  await page.evaluate(()=>show('usage'));
  await visible('#usageRows .usage-record');
  await el('#usageSearch').fill('省去了逐个');await el('#usageSearch').press('Enter');
  await visible('#usageRows .usage-record:only-child');
  assert.equal(await el('#usageRows .usage-read-fields').count(),0);
  await click('#usageCompareReads');
  await visible('#usageRows .usage-record:only-child .usage-read-fields:has-text("同版全文再次返回 2 条")');
  await visible('#usageRows .usage-read-fields:has-text("1 条补充了信息")');
  await snap('feedback','#usageInbox');
  await click('#usageCompareReads');
  await visible('#usageRows .usage-record:only-child');
  assert.equal(await el('#usageRows .usage-read-fields').count(),0);
  await click('#usageRows button');await visible('#usageVerdict');
  await visible('#usageDetail .usage-delivery:has-text("通过")');
  await visible('#usageDetail .usage-read-comparison:has-text("同版全文再次返回")');
  await visible('#usageDetail .usage-read-comparison:has-text("指定日期与有效期的对照")');
  await snap('receipt','#usageDialog');
  await click('#usageDetail .usage-read-comparison button:text-is("逐条核对")');
  await visible('#usageDetail details[open] .usage-sample .usage-read-fields:has-text("同版全文再次返回")');
  await visible('#usageDetail details[open] .usage-sample .usage-read-fields:has-text("指定日期与有效期的对照")');
  await visible('#usageDetail details[open] > summary:focus');
  if(width===1440)await snap('reading','#usageDialog');
  if(width===1440){
    const context=el('#usageDetail .usage-context'),before=await context.boundingBox();
    const decisions=await el('#usageDetail .usage-work').boundingBox();
    assert(before.x+before.width<decisions.x,'task and decisions share the desktop view');
    await click('#usageDialog button:text-is("前往评价")');
    await visible('#usageVerdict:focus');
    assert.equal((await context.boundingBox()).y,before.y,'rating must leave the original task in view');
    const heading=await el('#usageRateHeading').boundingBox();
    const submit=await el('#usageDetail button:text-is("记录评价")').boundingBox();
    assert(heading.y>=decisions.y-1&&submit.y+submit.height<=decisions.y+decisions.height+1,
      'the heading, rating and submit action are visible together');
    await snap('rating','#usageDialog');
  }
  await click('#usageDialog button:text-is("查看逐条作用")');
  await visible('#usageDialog .usage-sample .usage-observation summary:focus');
  const editor='.usage-decision .usage-observation',note='保留未提交的判断';
  await el('#usageVerdict').selectOption('incomplete');await el('#usageDetail textarea').last().fill(note);
  await click(editor+' summary');
  const knowledge=editor+' [aria-label="知识复用 · 有帮助"]';
  const env=editor+' [aria-label="适应环境 · 有偏差"]';
  if(width===1440){
    let resume;
    const gate=new Promise(resolve=>resume=resolve);
    const path='**/api/memory/usage';
    await page.route(path,async route=>{
      if(route.request().postDataJSON()?.action==='impact')await gate;
      await route.continue();
    });
    try{
      await click(knowledge);await visible(editor+' [role=status]:has-text("正在保存")');
      assert(await el(env).isDisabled());
      assert(await el('[data-close="usageDialog"]').isDisabled());
    }finally{resume();}
    await visible(knowledge+'[aria-pressed=true]');await page.unroute(path);
  }else await click(knowledge);
  await visible(knowledge+'[aria-pressed=true]');
  await click(env);await visible(env+'[aria-pressed=true]');
  assert.deepEqual((await get()).marks,{knowledge:'helped',environment:'problem'});
  await snap('mark',editor);
  await click(env);await visible(env+'[aria-pressed=false]');
  if(width===1440){
    await usage('impact',{...mark,purpose:'history',expected:(await get()).revision});
    await click(env);await visible(editor+' button:text-is("重新核对")');
    await click(editor+' button:text-is("重新核对")');
    await visible(editor+' [aria-label="历史接续 · 有帮助"][aria-pressed=true]');
    assert.deepEqual((await get()).marks,{knowledge:'helped',history:'helped'});
  }
  await click(env);await visible(env+'[aria-pressed=true]');
  assert.equal(await el('#usageVerdict').inputValue(),'incomplete');
  assert.equal(await el('#usageDetail textarea').inputValue(),note);
  assert.equal((await usage('detail',{itemId:mark.recallId})).state,'new');
  await click('[data-close="usageDialog"]');
  await visible('#usageRows .usage-flag:has-text("有偏差")');
  await el('#usageFilter').selectOption('annotated');await visible('#usageRows .usage-record:only-child');
  await click('#usageClear');await visible('#usageRows .usage-record:nth-child(2)');
  assert.equal(await page.locator('#usageRows .usage-record').count(),2);
  await el('#usagePurpose').selectOption('environment');
  await visible('#usageRows .usage-record:only-child:has-text("适应环境")');
  await click('#usageLearning>summary');
  await visible('.usage-impact-history button:text-is("知识复用")');
  await snap('history','.usage-impact-periods');
  await click('.usage-impact-history button:text-is("知识复用")');
  await visible('#usageRows .usage-record:nth-child(2)');
  assert.equal(await el('#usagePurpose').inputValue(),'knowledge');
  assert.equal(await el('.usage-impact-history tbody tr:has-text("知识复用") td:last-child').innerText(),'1 / 0');
  await click('#usageLearning>summary');
  await page.evaluate(()=>show('review'));
  await visible('.review-outline:nth-of-type(3):has-text("知识")');
  await snap('drafts','#reviewList');
  await click('.review-outline:has-text("知识") button');
  await visible('.review-draft:focus:has-text("清单过期")');
  await visible('.review-draft .review-fact.main .review-flag:text-is("仅有自报")');
  await visible('.review-draft .review-flag:text-is("未标依据")');
  await snap('draft','.review-draft');
  await el('#reviewDecisionNote').fill('已有审核意见');
  await click('.review-draft .review-warning button');await click('.review-draft .review-warning button');
  const reviewNote=await el('#reviewDecisionNote').inputValue();
  assert.equal(reviewNote.split('第 1 篇').length,2);
  assert(reviewNote.startsWith('已有审核意见')&&reviewNote.includes('仅有自报'));
  await click('#reviewDetail button:text-is("关闭")');await visible('#reviewRows .badge:text-is("备注未提交")');
  await click('.review-outline:has-text("知识") button');await visible('.review-draft:focus:has-text("清单过期")');
  assert.equal(await el('#reviewDecisionNote').inputValue(),reviewNote);
  await click('#reviewDetail button:text-is("关闭")');
  await click('#reviewRefresh');await visible('#reviewRows:has-text("备注未提交")');
  await click('.review-outline:has-text("技能") button');await visible('#reviewDecisionNote');
  assert.equal(await el('#reviewDecisionNote').inputValue(),reviewNote);
  if(width===1440){
    const long='核'.repeat(797);
    await el('#reviewDecisionNote').fill(long);
    await click('#reviewDetail button:text-is("请说明例外和风险")');
    assert.equal(await el('#reviewDecisionNote').inputValue(),long);
    await el('#reviewDecisionNote').fill(reviewNote);
  }
  await click('.review-draft .review-fact.main button');
  await visible('.review-quote:focus:has-text("依照清单")');
  assert.equal(await el('.review-draft').locator('.review-quote').count(),3);
  assert.equal(await el('.review-draft').locator('summary:text-is("查看来源全文")').count(),1);
  await click('#reviewApprove');await visible('#memoryConfirm[open]:has-text("全部 2 篇")');
  await click('#memoryConfirm [value=cancel]');
  await click('#reviewDetail button:text-is("关闭")');
  await click('#reviewMaterials');await visible('#reviewCurator');
  await el('#reviewScope').selectOption(role);await visible('#reviewPager button:text-is("下一页")');
  await el('#reviewCurator').selectOption(second.binding);
  await visible('#reviewHint p:has-text("本批接收方"):has-text("curation-02")');
  const assetRow='.review-source:has-text("先核对依赖版本")';
  await visible(assetRow+':has-text("1 个任务有对应交付")');
  await snap('review-basis',assetRow);
  await click(assetRow+' button:text-is("查看使用说明")');
  await el(assetRow+' label:has-text("在预览中加入") input').check();
  await el(assetRow+' label:has-text("我已检查隐私") input').check();
  await visible('#reviewHint:has-text("含 1 组情境")');
  if(width===390){
    await el('#reviewCurator').selectOption('');
    await visible('#reviewHint:has-text("未附使用说明")');
    await el(assetRow+' label:has-text("我已检查隐私") input').click();
    await visible('#reviewHint p:has-text("请先指定本批整理聊天")');
    assert(!(await el(assetRow+' label:has-text("我已检查隐私") input').isChecked()));
    await el('#reviewCurator').selectOption(second.binding);
    await el(assetRow+' label:has-text("我已检查隐私") input').check();
    await visible('#reviewHint:has-text("含 1 组情境")');
  }
  await click('#reviewPager button:text-is("下一页")');await visible('#reviewPager button:text-is("上一页")');
  await click('#reviewRefresh');await visible('#reviewPager button:text-is("上一页")');
  assert.equal(await el('#reviewCurator').inputValue(),second.binding);
  await click('#reviewMaterials');await visible('#reviewPager button:text-is("上一页")');
  assert.equal(await el('#reviewCurator').inputValue(),second.binding);
  await click('#reviewHistory');await visible('#reviewHistory[aria-pressed=true]');
  await click('#reviewMaterials');await visible('#reviewHint:has-text("含 1 组情境")');
  assert.equal(await el('#reviewCurator').inputValue(),second.binding);
  await el('#reviewScope').selectOption('role:'+second.roleId);await visible('#memoryConfirm[open]:has-text("切换记忆归属")');
  await click('#memoryConfirm [value=cancel]');
  assert.equal(await el('#reviewScope').inputValue(),role);
  await click('#reviewPager button:text-is("下一页")');await visible('#reviewPager button:text-is("上一页")');
  await click('#reviewAssign');await visible('#memoryConfirm[open]:has-text("资料整理员"):has-text("使用情境")');
  await click('#memoryConfirm [value=cancel]');
  await snap('handoff','#reviewHint');
  await el('#reviewCurator').selectOption(first.binding);
  await visible('#reviewHint:has-text("未附使用说明")');
  await click('#reviewPager button:text-is("上一页")');await visible('#reviewPager button:text-is("下一页")');
  assert(await el(assetRow+' input').isChecked());
  await el('#reviewCurator').selectOption(second.binding);
  await checkDestination(page,width,second,asset);
  await checkActivity(page,snap,width);
}

async function checkDestination(page,width,second,asset){
  if(width===320){
    // Epoch rotation invalidates the selection, even when a default exists.
    await fixture.db.run('UPDATE role_bindings SET epoch=epoch+1 WHERE id=?',[second.binding]);
    await page.locator('#reviewRefresh').click();
    await page.locator('#reviewHint .review-warning').waitFor();
    assert.equal(await page.locator('#reviewCurator').inputValue(),'');
    assert(await page.locator('#reviewAssign').isDisabled());
    const status=await graph.curation.status();
    await assert.rejects(review('assign',{space:role,pins:[{id:asset.id,fingerprint:asset.fingerprint}],
      revision:status.revision,target:target(second)}),/scope_denied/);
  }else{
    await page.locator('#reviewAssign').click();
    await page.locator('#memoryConfirm [value=confirm]').click();
    await page.locator('#reviewHint button:text-is("撤回任务")').waitFor();
    const live=(await review('list')).jobs[0];
    assert.equal(live.binding,second.binding);
    const packet=await graph.knowledgeReview.curator(second.roleId,second.binding+':'+second.epoch,{action:'field_next'},async()=>{});
    assert.equal(packet.sources.length,1);
    assert.equal(packet.sources[0].id,asset.id);
    assert(!JSON.stringify(packet).includes(reason));
    await page.locator('#reviewHint button:text-is("撤回任务")').click();
    await page.locator('#memoryConfirm [value=confirm]').click();
    await page.locator('#reviewAssign').waitFor();
    assert.equal((await review('list')).jobs[0].state,'cancelled');
  }
}

async function checkActivity(page,snap,width){
  await page.goto(web.base+'/collaboration#officeInsights');
  await page.locator('#officeLogin [name=operatorKey]').fill(operatorKey);
  await page.locator('#officeLogin summary').click();
  await page.locator('#officeLogin [name=apiKey]').fill(apiKey);
  await page.locator('#officeLogin button[type=submit]').click();
  await page.locator('#insightPanes button:text-is("记忆复盘")').click();
  const review=page.locator('#insightContent');
  await review.locator('.mp-effect-observations').waitFor();
  const summary=await review.locator('.mp-effect-observations').textContent();
  assert.match(summary,/1 个任务有标记/);
  assert.match(summary,/知识复用 · 有帮助 1 \/ 有偏差 0/);
  assert.match(summary,/适应环境 · 有帮助 0 \/ 有偏差 1/);
  await review.locator('.mp-effect-context').first().waitFor();
  const closeToast=page.locator('#officeNotice button:visible');
  if(await closeToast.count())await closeToast.first().click();
  await snap('insights','#insightContent');
  await snap('task','#insightContent .mp-effect-task');
  await review.getByRole('button',{name:'查看任务详情'}).click();
  const task=page.locator('.mp-task-view[open]');
  await task.getByText('首次验收',{exact:true}).waitFor();
  await task.getByText('最终验收',{exact:true}).waitFor();
  // This fixture has no metering receipts. A successful delivery must
  // never turn that absence into either zero spend or estimated savings.
  assert.equal(await task.locator('.mp-task-cards>div:has-text("本任务已知 Token") strong').innerText(),'未知');
  await task.getByRole('button',{name:'关闭',exact:true}).click();
  await task.waitFor({state:'detached'});
  const allCalls=review.locator('.mp-effect-item[data-impact=used]');
  await allCalls.locator('summary:has-text("其余 1 次检索")').click();
  await allCalls.locator('.mp-effect-call:has-text("规则约定")').waitFor();
  assert.equal(await allCalls.locator('.mp-effect-call').count(),2);
  await review.locator('[aria-label="筛选记忆影响"]').selectOption('problem');
  const panel=review.locator('.mp-effect-observations');
  assert.equal(await panel.locator('button').count(),1);
  await panel.getByRole('button',{name:'适应环境 · 有偏差 1'}).click();
  assert.equal(await review.locator('.mp-effect-call').count(),1);
  assert((await review.locator('.mp-effect-call').innerText()).includes(reason));
  await review.locator('[aria-label="筛选本次作用"]').selectOption('knowledge');
  await review.locator('[aria-label="筛选记忆影响"]').selectOption('problem');
  await review.getByText('没有匹配的记录',{exact:false}).waitFor();
  await review.locator('[aria-label="筛选记忆影响"]').selectOption('helped');
  await review.locator('.mp-effect-observations').waitFor();
  await review.locator('[aria-label="筛选本次作用"]').selectOption('rule');
  assert.equal(await review.locator('.mp-effect-call').count(),1);
  assert(!(await review.locator('.mp-effect-call').innerText()).includes(reason));
  const queryBox=review.locator('input[type=search]');
  await queryBox.fill('省去了逐个');await review.getByText('没有匹配的记录',{exact:false}).waitFor();
  await queryBox.fill('');
  if(width===1440){
    const ready=page.waitForEvent('popup');
    await review.getByRole('button',{name:'查看这次检索'}).click();
    const child=await ready;child.setDefaultTimeout(9000);
    try{
      await child.locator('#memoryAccess #memoryAuthIssue').waitFor();
      assert.equal(await child.locator('#operatorKey').inputValue(),'');
      await child.locator('#apiKey').fill(apiKey);await child.locator('#operatorKey').fill(operatorKey);
      await child.locator('#operatorKey').press('Enter');
      await child.locator('#usageDialog[open] .usage-decision .usage-observation summary:has-text("规则约定")').waitFor();
      assert((await child.locator('#usageDialog .usage-decision').first().innerText()).includes('复盘所选'));
      assert(!(await child.locator('#usageDialog').innerText()).includes(reason));
    }finally{await child.close();}
  }
  await review.locator('[aria-label="筛选本次作用"]').selectOption('');
  await review.locator('[aria-label="筛选记忆影响"]').selectOption('unknown');
  await review.locator('.mp-effect-item summary:text-is("核对用途与版本")').first().click();
  const seen=review.getByRole('button',{name:'我已查阅这次记录'});
  if(await seen.count()){
    await seen.first().click();
    await review.getByText('已查阅，Agent 选择仍未知').first().waitFor();
  }
  assert.equal(await review.locator('.mp-effect-mark').count(),0);
  if(width===1440)await checkKnowledgeTargets(page);
}

// Exercise the real view with controlled response order. Never issue an
// irreversible clone operation, even on this disposable database.
async function checkKnowledgeTargets(page){
  await page.evaluate(async()=>{
    const root=document.createElement('div');
    document.body.append(root);
    const previous=window.confirm,requests=[],prompts=[];
    const check=(ok,msg)=>{if(!ok)throw Error(msg);};
    const button=text=>[...root.querySelectorAll('button')].find(b=>b.textContent===text);
    const select=name=>root.querySelector('[aria-label="'+name+'"]');
    const spaces=[{space:'role:1',title:'私有资料'},{space:'shared:2',title:'共享手册'}];
    const clones=[{roleId:'a',name:'分身甲'},{roleId:'b',name:'分身乙'}];
    const records=spaces.map(({space,title},i)=>({id:String(i),space,title,kind:'skill',version:1,body:'正文'}));
    let delay;
    const api=async(_path,query)=>{
      const {action,space,roleId}=query;
      if(action==='spaces')return {spaces,grants:[],clones};
      if(action==='list')return {assets:records.filter(r=>r.space===space)};
      if(action==='get')return {...records.find(r=>r.space===space),links:records.filter(r=>r.space!==space)};
      if(action==='preview'){
        if(delay&&roleId==='a')await delay;
        return {offers:[{title:'授权 '+roleId,id:'item',version:1}],fingerprint:'fp-'+roleId,outcomes:[]};
      }
      requests.push(query);
      return records.find(r=>r.space===space);
    };
    try{
      window.confirm=message=>{prompts.push(message);return true;};
      await window.MindPondKnowledge.mount(root,api);
      await button('查看与编辑').onclick();
      await button('共享手册').onclick();
      check(select('知识归属').value==='shared:2'&&select('授权对象'),'cross-space grant target');
      await button('编辑新版本').onclick();
      check(root.querySelector('article').textContent.includes('共享手册'),'publication target');
      await button('确认发布').onclick();
      check(requests.length===1&&requests[0].space==='shared:2'&&requests[0].id==='1','outgoing destination');
      await button('私有资料').onclick();
      check(select('知识归属').value==='role:1'&&!select('授权对象'),'remove old grants on return');
      const picker=select('派遣分身');
      await button('预览并核对').onclick();
      const old=['同步授权','下次记录任务时同步','转为本体'].map(button);
      picker.value='b';await picker.onchange();
      for(const b of old)await b.onclick();
      check(requests.length===1&&!prompts.length,'stale clone controls');
      let finish;
      delay=new Promise(resolve=>{finish=resolve;});
      picker.value='a';const pending=picker.onchange();
      picker.value='b';await picker.onchange();
      finish();await pending;
      check(root.textContent.includes('授权 b')&&!root.textContent.includes('授权 a'),'late clone response');
      await button('同步授权').onclick();
      check(prompts.length===1&&prompts[0].includes('分身乙')&&requests.length===2&&
        requests[1].roleId==='b'&&requests[1].fingerprint==='fp-b','current clone and preview fingerprint');
    }finally{window.confirm=previous;root.remove();}
  });
  console.log('PASS knowledge destinations, clone selection, detached controls and late preview responses');
}

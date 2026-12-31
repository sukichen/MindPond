/** Two real clients of one temporary database. No human or production roles. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.ts';
import {toolJson} from './helpers/tool-json.ts';
import {testRole} from './helpers/role-fixture.ts';
import {testWeb} from './helpers/web-fixture.ts';

const {chromium}=createRequire(import.meta.url)(process.env.MINDPOND_PLAYWRIGHT_PATH||'playwright');
const config={MINDPOND_EMBEDDING_MODE:'text',EMBEDDING_ZH_ENABLED:'false',MINDPOND_SEMANTIC_BUILD:'off'};
Object.assign(process.env,config);
delete process.env.MINDPOND_USAGE_CONTEXT;
const apiKey=randomUUID(),operatorKey=randomUUID(),shots=process.env.MINDPOND_CHECK_SCREENSHOTS;
const fixture=await testRole(),{graph,host,admin,roleId,db}=fixture;
const app=createOwnerMemoryServer(graph),client=new Client({name:'review-ui',version:'1'});
const call=async(name,args={})=>toolJson(await client.callTool({name,arguments:args,_meta:{'ai.opencode/sessionID':'demo'}}),'ok');
const book=args=>call('memory_action',{tool:'memory_knowledge',arguments:args});
const profile=()=>book({action:'profile'});
const intro='发布核对员，维护版本清单，发布决定由负责人确认。';
const draft={identity:'发布核对员',duties:'核对版本与离线依赖，交付风险清单',boundary:'只提建议，由负责人决定发布',
  basis:'过去两次交接均要求核对离线依赖。本月的分工表已将此项列为固定职责。'};
const submit=async p=>book({action:'propose_profile',base:(await profile()).base,profile:p});
let web,browser;
try{
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([app.server.connect(a),client.connect(b)]);
  await graph.roles.observeChat(host);
  await graph.roles.configure({roleId,name:'青禾',introduction:intro,state:'active',expectedRevision:1,workingGuidance:'internal only'},admin);
  await graph.offices.configureProject({id:'bridge',title:'轻舟客户端',members:['host'],enabled:true,expectedRevision:0},admin);
  await graph.roles.configureOffice({id:'room',title:'产品组',projectId:'bridge',state:'active',expectedRevision:0,
    seats:[{roleId,id:'test',label:'核对员',role:'member'}]},admin);
  await graph.knowledge.run({action:'grant',space:'project:bridge',roleId,level:'contribute',expectedRevision:0},admin);
  const save=(kind,space,title,body)=>book({action:'save',kind,space,title,body,expectedRevision:0});
  await save('case','project:bridge','周三的离线交付记录','两台测试机都通过了首次启动检查。');
  await save('skill','project:bridge','离线包的首次启动检查','只在交付离线包时使用。断网后在新目录启动，核对依赖清单和启动日志。');
  await save('rule','office:room','紧急修订也要保留上一版安装包','适用于已发给客户的桌面版本。内部预览版无需留存。');
  await submit(draft);
  const memory=await call('memory_save',{idempotencyKey:'handover',content:'原有流程要求离线包交付前到北楼领取签收单。'});
  for(let n=0;n<4;n++){
    const {recallId}=await call('memory_search',{query:'离线包交付前到哪里领取签收单',view:'full',
      situation:[{key:'environment',value:'客户现场无外网'},{key:'purpose',value:'交付前核实签收流程'}]});
    await call('memory_use_report',{reportId:'field-'+n,task:'交付前核实签收流程',outcome:'completed',recallId,
      observations:[{memoryId:memory.id,disposition:'rejected',actionCheck:{action:'线下领取',prerequisites:'unmet'},reason:'签收已转到线上，旧的领取步骤不再适用。',
        context:'交付清单已改版，负责人确认使用电子签收。',...(n?{issue:'outdated'}:{})}]});
  }
  const path=(await db.get('PRAGMA database_list')).file;
  web=await testWeb(path,{...config,MEMORY_API_KEY:apiKey,MEMORY_OPERATOR_KEY:operatorKey,MINDPOND_LOG_DIR:join(dirname(path),'logs')});
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,headless:true});
  const context=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:948},reducedMotion:'reduce'});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(8000);
  const el=s=>page.locator(s).first(),click=s=>el(s).click(),visible=s=>el(s).waitFor();
  const shot=async name=>{
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'unexpected horizontal scrolling');
    if(!shots)return;
    await mkdir(shots,{recursive:true});
    await page.screenshot({path:join(shots,name+'.png'),animations:'disabled'});
  };
  await page.goto(web.base+'/#review');
  await el('#apiKey').fill(apiKey);await el('#operatorKey').fill(operatorKey);await el('#operatorKey').press('Enter');
  await visible('#reviewPriority');
  const count=()=>page.locator('#reviewRows .review-row').count();
  assert.equal(await count(),4);
  assert(!await el('#reviewList').innerText().then(t=>t.includes(draft.basis)));
  await shot('priorities');
  await click('#reviewPriority');
  await visible('#reviewPriority[aria-pressed=true]');
  assert.equal(await count(),3);
  await click('#reviewRows button:text-is("核对职责")');
  await visible('.review-profile');
  assert((await el('#reviewDetail').innerText()).includes(draft.basis));
  assert((await el('.review-version').innerText()).includes(intro));
  assert(!(await el('#reviewDetail').innerText()).includes('internal only'));
  assert(!(await el('.review-version.proposed').innerText()).includes(draft.basis));
  await shot('profile');
  await click('#reviewApprove');await click('#memoryConfirm [value=cancel]');
  assert.equal((await profile()).introduction,intro);
  await click('#reviewDetail button:has-text("维持原样")');
  assert.match(await el('#reviewDecisionNote').inputValue(),/无需重提/);
  assert.equal((await profile()).last.state,'pending');
  await el('#reviewDecisionNote').fill('请说明清单里需要写明的风险。');
  await click('#reviewDetail button:text-is("退回草案")');await click('#memoryConfirm [value=confirm]');
  await visible('#reviewPriority');
  assert.equal((await profile()).last.reply,'请说明清单里需要写明的风险。');
  await submit(draft);
  await click('#reviewRefresh');await click('#reviewRows button:text-is("核对职责")');
  await visible('#reviewDetail .review-warning:has-text("原样重提")');
  await click('#reviewDetail button:text-is("沿用上次回复")');
  assert.equal(await el('#reviewDecisionNote').inputValue(),'请说明清单里需要写明的风险。');
  assert.equal((await profile()).last.state,'pending');
  await shot('unchanged');
  await click('#reviewApprove');await visible('#memoryConfirm:has-text("与上次退回稿完全相同")');
  await click('#memoryConfirm [value=cancel]');
  assert.equal((await profile()).introduction,intro);
  await click('#reviewDetail button:text-is("关闭")');await visible('#reviewPriority');
  const newer={...draft,duties:'核对版本和离线依赖，提交缺包与回滚风险清单',basis:draft.basis+' <img src=x>'};
  await submit(newer);
  await click('#reviewRefresh');
  await click('#reviewRows button:text-is("核对职责")');await visible('.review-profile');
  await visible('#reviewDetail strong:has-text("文字变动在职责与产出、依据")');
  await shot('revised');
  await click('#reviewDetail summary:has-text("对照上次退回的字段")');
  await visible('#reviewDetail details[open]:has-text("原职责与产出")');
  assert.equal(await el('#reviewDecisionNote').inputValue(),'');
  assert.equal(await page.locator('#reviewDetail img').count(),0);
  await click('#reviewApprove');await click('#memoryConfirm [value=confirm]');
  await visible('#reviewPriority');
  assert.equal((await profile()).introduction,[newer.identity,newer.duties,newer.boundary].join(' · '));
  await click('#reviewHistory');await visible('#reviewRows .review-row:has-text("已退回")');
  assert.equal(await count(),3);
  await page.evaluate(()=>show('usage'));
  await click('#usageQueue [data-filter=focus]');await visible('#usageRows .usage-flag:has-text("同版 3 次检索")');
  assert.equal(await page.locator('#usageRows .usage-record').count(),1);
  await shot('focus');
  await click('#usageRows .usage-record button');
  await visible('#usageDetail .usage-tag:has-text("条件不符")');
  await visible('#usageDetail .usage-decision:has-text("核对操作 · 线下领取")');
  await visible('#usageDetail .usage-decision:has-text("优先核对")');
  await shot('receipt');
  await click('[data-close=usageDialog]');
  await el('#usageFilter').selectOption('recent');
  await visible('#usageRows .usage-record:nth-child(4)');
  assert.equal(await page.locator('#usageRows .usage-record').count(),4);
  assert.deepEqual(errors,[]);
  console.log('PASS PC operator view, exact priority filter, separated evidence, decline & revise, confirm, contact text, grouped concerns and complete ledger');
}finally{
  await browser?.close();await web?.stop();await client.close();await app.server.close();await fixture[Symbol.asyncDispose]();
}

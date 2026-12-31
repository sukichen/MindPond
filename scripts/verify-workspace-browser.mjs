/**
 * Optional development check. Run after npm run build. Playwright may be
 * installed outside this project (MINDPOND_PLAYWRIGHT_PATH). No browser or
 * test dependency is required by the service or included in offline releases.
 * This test never connects to an existing instance.
 */
import assert from 'node:assert/strict';
import {verifyOrganizationWorkspace} from './helpers/verify-organization-workspace.mjs';
import {verifyOrganizationGuide} from './helpers/verify-organization-guide.mjs';
import {verifyKnowledgeWorkspace} from './helpers/verify-knowledge-workspace.mjs';
import {verifyFeedbackWorkspace} from './helpers/verify-feedback-workspace.mjs';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import http from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const {chromium}=createRequire(import.meta.url)(process.env.MINDPOND_PLAYWRIGHT_PATH || 'playwright');
const root=process.env.MINDPOND_VERIFY_DIR || fileURLToPath(new URL('../',import.meta.url));
const dir=await mkdtemp(path.join(tmpdir(),'mindpond-views-'));
const host='127.0.0.1',mount='/mindpond/',apiKey=randomUUID(),operatorKey=randomUUID();
const child=spawn(process.execPath,['dist/server.js'],{
  cwd:root,stdio:['ignore','pipe','pipe'],
  env:{PATH:process.env.PATH,HOME:dir,MEMORY_HOST:host,MEMORY_PORT:'0',
    MEMORY_DB_PATH:path.join(dir,'empty.db'),MINDPOND_LOG_DIR:path.join(dir,'logs'),
    MINDPOND_EMBEDDING_MODE:'text',EMBEDDING_ZH_ENABLED:'false',
    MEMORY_API_KEY:apiKey,MEMORY_OPERATOR_KEY:operatorKey}
});
let browser,proxy,base,roomUrl,roomId;
const issues=[];
const officeTitle='检索与知识维护 · 移动端协作工作组';
const note='## 交接检查\n\n**蓝莓计划** 在不同屏幕验证。'+'长记忆内容。'.repeat(190)+'\n\n正文末尾验收标记';
const title='更新后的蓝莓计划';
const waitForServer=()=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('Test server did not start')),25000);
  let stdout='';
  child.stdout.on('data',chunk=>{
    stdout+=chunk;
    const found=stdout.match(/listening on 127\.0\.0\.1:(\d+)/);
    if(found){clearTimeout(timer);resolve(Number(found[1]));}
  });
  child.stderr.pipe(process.stderr);
  child.on('error',err=>{clearTimeout(timer);reject(err);});
  child.once('exit',code=>{clearTimeout(timer);reject(Error('Test server exited '+code));});
});
function prefixedService(port){
  return http.createServer((req,res)=>{
    if(!req.url.startsWith(mount)){res.writeHead(404);res.end();return;}
    const upstream=http.request({host,port,method:req.method,headers:req.headers,path:req.url.slice(mount.length-1)},reply=>{
      res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
    });
    res.on('close',()=>upstream.destroy());
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
    req.pipe(upstream);
  });
}
async function makeClient(width,height,touch){
  const context=await browser.newContext({viewport:{width,height},locale:'zh-CN',isMobile:touch,hasTouch:touch,reducedMotion:'reduce'});
  const page=await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror',error=>issues.push(String(error)));
  page.on('response',r=>{
    if(r.status()>=400&&(!r.url().includes('/api/')||![401,403,409].includes(r.status())))issues.push([r.status(),new URL(r.url()).pathname]);
  });
  page.on('request',r=>{
    if(r.url().includes(apiKey)||r.url().includes(operatorKey))issues.push('login material exposed in URL');
  });
  const el=s=>page.locator(s).first();
  const click=s=>touch?el(s).tap():el(s).click();
  const visible=s=>el(s).waitFor({state:'visible'});
  const hidden=s=>el(s).waitFor({state:'hidden'});
  const jump=async id=>{
    const dest='[data-page-id="'+id+'"]';
    if(!await el('.mp-rail '+dest).isVisible())await click('.mp-dock button');
    await click('.mp-rail '+dest);
    await visible('body[data-page="'+id+'"]');
  };
  async function guide(chapter){
    const selector='.mp-rail [data-page-id=guide]',original=page.url();
    if(!await el(selector).isVisible())await click('.mp-dock button');
    const [help]=await Promise.all([context.waitForEvent('page',{timeout:9000}),click(selector)]);
    try{
      await help.locator('#'+chapter+' h1').waitFor({timeout:9000});
      const url=help.url();
      assert.equal(url,base+'collaboration/guide#'+chapter,'help preserves the installation prefix and carries only a fixed chapter');
      assert(await help.evaluate(()=>!window.opener&&!document.referrer));
      assert.equal(page.url(),original,'reading instructions must not replace the workspace');
      return url;
    }finally{await help.close();}
  }
  async function fit(label){
    const problems=await page.evaluate(()=>{
      const result=[];
      for(const n of document.querySelectorAll('html,.mp-rail,.mp-bar,.mp-dock,main,dialog[open],dialog[open] .modalbody')){
        const b=n.getBoundingClientRect();
        if(!b.width||!b.height)continue;
        if(n.scrollWidth>n.clientWidth+2||b.left< -1||b.right>innerWidth+1||b.top< -1||b.bottom>innerHeight+1)
          result.push([n.id||n.className||n.tagName,n.scrollWidth,n.clientWidth,Math.round(b.right),Math.round(b.bottom)]);
      }
      return result;
    });
    assert.deepEqual(problems,[],label+' at '+page.viewportSize().width+'px');
  }
  async function connect(url=roomUrl){
    await page.goto(url);
    await visible('#memoryAccess #memoryAuthIssue');
    await el('#apiKey').fill(apiKey);
    await el('#operatorKey').fill('invalid');
    await el('#operatorKey').press('Enter');
    await visible('#memoryAuthIssue:not(.prompt)');
    assert.match(await el('#memoryAuthIssue').textContent(),/管理密钥/);
    await el('#operatorKey').fill(operatorKey);
    await el('#operatorKey').press('Enter');
    await visible('#memoryConnectionSettings[data-connected=true]');
  }
  async function office(create){
    await page.goto(base+'collaboration#officeRooms');
    await visible('#officeLogin');
    await click('#officeLogin button[type=submit]');
    await visible('#officeAuthIssue');
    await el('#officeLogin [name=operatorKey]').fill(operatorKey);
    await click('#officeLogin summary');
    await el('#officeLogin [name=apiKey]').fill(apiKey);
    await click('#officeLogin button[type=submit]');
    await hidden('#officeLogin');
    if(create){
      await click('#officeEmptyCreate');
      await el('#officeRoomForm [name=title]').fill(officeTitle);
      await click('#officeRoomForm button[type=submit]');
    }
    await visible('#officeTitle');
    assert.equal(await el('#officeTitle').innerText(),officeTitle);
    assert((await context.cookies(base+'api/office-admin')).some(c=>c.httpOnly&&c.path===mount+'api/office-admin'));
    const next=new URL(await el('#officeMemoryLink').getAttribute('href'),page.url());
    assert.equal(next.pathname,mount);
    roomUrl=next.href;roomId=next.searchParams.get('office');
    assert(roomId);
    await fit('room');
    await click('#officeToggleRoomList');await visible('#officeRoomPicker');
    await click('#officePickerClose');await hidden('#officeRoomPicker');
    await click('#officeSceneList');
    await visible('#officeSceneList[aria-pressed=true]');
    await click('#officeSceneList');
    await click('#officeTaskDashboardTab');await visible('#officeTaskDashboard');
    await click('#officeGuidedTaskTab');await visible('#officeGuidedTasks');
    assert.match(await el('.mp-rail [data-page-id=guide]').getAttribute('href'),/#tasks$/);
    if(touch){
      await click('#officeToggleRoomList');await click('#officeCreateButton');
      await el('#officeRoomForm [name=title]').fill('另一个办公室');
      await click('#officeRoomForm button[type=submit]');
      await visible('#officeTitle:text-is("另一个办公室")');
      await click('#officeToggleRoomList');
      await click('.office-room-choice[aria-pressed=false]');
      await visible('#officeTitle:text-is("'+officeTitle+'")');
    }
    await click('#officeTabMessages');await visible('#officeMessagePanel');
    const chapter=await guide('messages');
    assert(await el('#officeMessagePanel').isVisible(),'help leaves the current discussion open');
    await page.goto(chapter);await jump('officeRooms');await visible('#officeTitle');
    assert.equal(await el('#officeTitle').innerText(),officeTitle,'return to the same office');
    assert(await el('#officeMessagePanel').isVisible(),'return to the same room panel');
    await page.reload();await visible('#officeMessagePanel');
    assert.equal(await el('#officeTitle').innerText(),officeTitle);
    for(const id of ['officeCharacters','officeProjects','officeAgents','officeOperations','officeInsights','officeSetup']){
      await jump(id);await visible('#'+id);await fit(id);
    }
    // An isolated pending connection. Preview only, never issue credentials.
    const issued=[];
    page.on('request',r=>{if(r.url().endsWith('/office-admin/credential'))issued.push(r.method());});
    if(create){
      await el('#officeEndpoint [name=mcpUrl]').fill('https://office.example/mcp');
      const saved=page.waitForResponse(r=>r.url().endsWith('/office-admin/settings')&&r.ok());
      await click('#officeEndpoint button[type=submit]');await saved;
    }
    await jump('officeAgents');
    if(create){
      await click('#officeAddAgent > summary');
      await el('#officeAgentForm [name=name]').fill('开发用 Codex');
      await click('#officeAgentForm button[type=submit]');
    }
    const agentCard=label=>'#officeAgentList .office-agent:has(> h3:text-is("'+label+'"))';
    const card=agentCard('开发用 Codex'),selector=card+' [data-catalog]';
    await click(card+' > details > summary');
    await visible(selector);
    assert.equal(await el(selector).inputValue(),'default');
    await el(selector).selectOption('lean');
    await visible(card+' [data-catalog-hint=lean]');
    await fit('lean catalog selection');
    if(process.env.MINDPOND_CHECK_SCREENSHOTS){
      const folder=process.env.MINDPOND_CHECK_SCREENSHOTS;
      await mkdir(folder,{recursive:true});
      await el(selector).evaluate(n=>n.scrollIntoView({block:'center'}));
      await page.screenshot({path:path.join(folder,'catalog-'+width+'.png')});
    }
    const field='#officeConnectionConfig textarea';
    await click(card+' button:has-text("复制配置模板")');await visible(field);
    assert.equal((await el(field).inputValue()).match(/"X-MindPond-Catalog" = "lean"/g)?.length,2);
    await click('#officeConnectionConfigClose');await hidden(field);
    await click(card+' summary:has-text("Codex 非交互用法")');
    await click(card+' button:has-text("预览逐工具审批配置")');await visible(field);
    const preset=await el(field).inputValue();
    assert(preset.includes('"X-MindPond-Catalog" = "compact"')&&!preset.includes('memory_action'));
    assert(preset.includes('"X-MindPond-Catalog" = "lean"')&&preset.includes('office_context'));
    await click('#officeConnectionConfigClose');await hidden(field);
    await el(selector).selectOption('default');
    await visible(card+' [data-catalog-hint=default]');
    if(create){
      await click('#officeAddAgent > summary');
      await el('#officeAgentForm [name=name]').fill('开发用 OpenCode');
      await el('#officeAgentForm [name=host]').selectOption('opencode');
      await click('#officeAgentForm button[type=submit]');
    }
    const open=agentCard('开发用 OpenCode');
    await click(open+' > details > summary');
    const plugin=open+' button:has-text("下载正文去重插件")';
    await visible(plugin);
    if(create){
      const received=page.waitForEvent('download');
      await click(plugin);
      const download=await received;
      assert.match(download.suggestedFilename(),/^mindpond-context-[\w-]+\.js$/);
      const source=await readFile(await download.path(),'utf8');
      assert(source.includes('experimental.chat.messages.transform'));
      assert.doesNotMatch(source,/Authorization|tokenEnv|office\.example|fetch\s*\(/i);
    }
    await fit('optional OpenCode plugin');
    assert.deepEqual(issued,[]);
    await jump('officeSetup');
    console.log('PASS catalog preview and restricted Codex permissions without credential issuance',width);
    await click('#officeLogout');await visible('#officeLogin');
    assert(!await page.evaluate(()=>Object.keys(sessionStorage).some(k=>k.startsWith('mindpond:room:'))));
    await page.reload();await visible('#officeLogin');
  }
  async function openEdit(){
    await click('.library-entry');
    await visible('#readingPane');
    await click('[data-editor-tab=edit]');
    await visible('#memoryContent');
  }
  return {page,el,click,visible,hidden,jump,guide,fit,connect,office,openEdit};
}
try{
  const port=await waitForServer();
  proxy=prefixedService(port);
  proxy.listen(0,host);
  await once(proxy,'listening');
  base='http://'+host+':'+proxy.address().port+mount;
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  const desktop=await makeClient(1440,900,false),phone=await makeClient(390,844,true);
  await desktop.office(true);await phone.office(false);
  console.log('PASS prefixed login, dual credentials, room creation, room and panel restoration, logout');
  const {page,el,click,visible,hidden,connect}=desktop;
  await connect(base+'?office=no-longer-exists');
  await visible('#libraryResults .empty');
  assert.match(await el('#librarySummary').textContent(),/失效/);
  await el('#libraryOwner').selectOption('');
  await visible('#libraryResults .empty');
  assert.equal(new URL(page.url()).hash,'#library');
  const submit='#memoryForm [type=submit]';
  await click('#newMemory');await visible('#memoryContent');
  assert.equal(await el('#memoryNewOwner').inputValue(),'user');
  await el('#memoryContent').fill('独立的个人日记，周五记得浇花。');
  await click(submit);await hidden('#memoryDialog');await visible('.library-entry');
  await connect();await visible('#libraryResults .empty');
  assert.equal(await el('#libraryOwner').inputValue(),'office:'+roomId);
  await click('#newMemory');await visible('#memoryContent');
  assert.equal(await el('#memoryNewOwner').inputValue(),'office:'+roomId);
  await el('#memoryContent').fill(note);
  await page.keyboard.press('Escape');
  await click('#memoryConfirm [value=cancel]');
  assert.equal(await el('#memoryContent').inputValue(),note);
  await click(submit);await hidden('#memoryDialog');await visible('.library-entry');
  await phone.connect();await phone.visible('.library-entry');
  await desktop.openEdit();await phone.openEdit();
  assert.equal(await el('#memoryContent').inputValue(),note);
  const draft='尚未同步的手机内容';
  await phone.el('#memoryContent').fill(draft);
  await click('#toggleOfficeMemoryPolicy');await visible('#notice:not(.error)');
  await phone.click('#toggleOfficeMemoryPolicy');await phone.visible('#notice.error');
  assert.match(await phone.el('#officeMemoryPolicyStatus').textContent(),/只读/);
  assert.equal(await phone.el('#memoryContent').inputValue(),draft);
  await el('#memoryContent').fill(title+'\n'+note);
  await el('#memoryEditReason').fill('复核多个页面同时编辑');
  await click(submit);await hidden('#memoryDialog');
  await phone.el('#memoryEditReason').fill('发现并发变更');
  await phone.click(submit);
  await phone.visible('#memoryConflict');
  assert.equal(await phone.el('#memoryContent').inputValue(),draft);
  await phone.click('#refreshMemoryEditor');await phone.click('#memoryConfirm [value=confirm]');
  await phone.hidden('#memoryConflict');
  assert.equal(await phone.el('#memoryContent').inputValue(),title+'\n'+note);
  await phone.click('[data-close=memoryDialog]');await phone.hidden('#memoryDialog');
  console.log('PASS owner selection, long text, draft cancellation, permission and content conflicts');
  const usage=new URL('api/memory/usage',base);
  const headers={'content-type':'application/json','x-api-key':apiKey};
  const overview=JSON.stringify({action:'overview'});
  assert.equal((await fetch(usage,{method:'POST',headers,body:overview})).status,403);
  assert.equal((await fetch(usage,{method:'POST',headers:{...headers,'x-operator-key':operatorKey,origin:'https://example.invalid'},body:overview})).status,403);
  for(const client of [desktop,phone]){
    const {page,el,visible,click,hidden,fit,jump}=client;
    await jump('search');await visible('.recent-entry');
    await visible('#stats:text-is("共 2 条记忆")');
    // An out-of-order chart response must not replace the newly selected scope.
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    const scopedStats='**/api/memory/stats?*ownerOfficeId=*';
    const intercepted=page.waitForRequest(scopedStats);
    await page.route(scopedStats,async route=>{await gate;await route.continue();},{times:1});
    await el('#searchOwner').selectOption('office:'+roomId);
    await intercepted;
    await el('#searchOwner').selectOption('');
    const response=page.waitForResponse(scopedStats);
    release();await (await response).finished();
    await visible('#recentMemories .recent-entry:nth-child(2)');
    assert.equal(await el('#stats').textContent(),'共 2 条记忆');
    await el('#searchOwner').selectOption('office:'+roomId);
    await visible('#stats:text-is("共 1 条记忆")');
    await visible('.dimension-row');
    assert.equal(await el('.dimension-row b').textContent(),'1');
    await el('#query').fill('蓝莓计划');await el('#query').press('Enter');
    await visible('#searchResults .card');await click('#searchFeedback button');
    const localNote='private note '+randomUUID()+' <img src="x">';
    await visible('#usageVerdict');
    assert.equal(await el('#usageDetail .usage-query').textContent(),'蓝莓计划');
    await visible('#usageDetail .usage-sample:has-text("蓝莓计划")');
    await el('#usageVerdict').selectOption('incomplete');
    await el('#usageDetail textarea').fill(localNote);
    await click('#usageDetail .primary');
    await visible('#usageChange');
    assert.equal(await el('.usage-history li p:not(.muted)').textContent(),localNote);
    await el('#usageChange').selectOption('guidance');
    await click('#usageDetail .primary');
    await visible('#usageTitle:has-text("待复验")');
    await hidden('#usageCandidate');
    await click('[data-close=usageDialog]');
    const delivered=page.waitForResponse(r=>r.url().endsWith('/api/memory/search')&&r.ok());
    await click('#searchSubmit');await visible('#searchResults .card');
    const received=(await (await delivered).json()).recallId;
    await visible('#searchFeedback [data-recheck]');
    await click('#searchFeedback [data-recheck]');await visible('#usageDetail .usage-chooser details');
    await click('[data-close=usageDialog]');
    await jump('usage');await visible('#usageQueue [data-filter=waiting]');
    await click('#usageQueue [data-filter=waiting]');
    await visible('#usageRows .usage-record:only-child');
    await click('#usageRows button');await visible('#usageCandidate');
    await el('#usageCandidate').selectOption({index:1});await visible('#usageDetail .usage-chooser details');
    await visible('#usageDetail .usage-chooser .usage-query:has-text("蓝莓计划")');
    await visible('#usageDetail .usage-compare:has-text("检索文字相同")');
    assert.deepEqual(await page.locator('#usageDetail .usage-compare tr').filter({hasText:'检索词'}).locator('td').allTextContents(),['蓝莓计划','蓝莓计划']);
    assert(await el('#usageDetail .usage-chooser .primary').isDisabled());
    await fit('follow-up');
    await el('#usageDetail .check input').check();
    await click('#usageDetail .usage-chooser .primary');
    await visible('#usageTitle:has-text("复验有帮助")');
    await click('[data-close=usageDialog]');
    await visible('#usageQueue [data-filter=waiting]:has-text("0")');
    await click('#usageInbox summary');
    await el('#usageId').fill(received);await click('#usageLookup button');
    await visible('#usageTitle:has-text("复验有帮助")');
    assert(!page.url().includes(received));
    await click('[data-close=usageDialog]');await click('#usageInbox summary');
    await el('#usageDays').selectOption('7');await visible('#usageMetrics:has-text("此前 7 天")');
    await fit('usage');await click('#usageExport');await visible('#usagePreview');await fit('usage preview');
    const content=await el('#usageJson').textContent();
    const report=JSON.parse(content);
    assert.equal(report.current.checks.helped,client===desktop?1:2);
    assert.equal(report.current.host.nonempty,0,'manual workbench queries must not count as missing agent feedback');
    assert.equal(report.current.channels.workbench,report.current.recalls);
    for(const privateText of [localNote,'蓝莓计划',roomId,operatorKey,apiKey])assert(!content.includes(privateText));
    const download=page.waitForEvent('download');await click('#usageDownload');
    const file=await download,stream=await file.createReadStream(),chunks=[];
    for await(const chunk of stream)chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(),content);
    await click('[data-close=usagePreview]');
    await click('#usageGap');await visible('#usageOmission');
    await el('#usageOmission').selectOption('not_saved');
    await el('#usageDetail textarea').fill(localNote);
    await click('#usageDetail .primary');await visible('#usageChange');
    await click('[data-close=usageDialog]');await visible('#usageFollowups:has-text("未保存")');
    await click('#usageExport');await visible('#usagePreview');
    const gap=JSON.parse(await el('#usageJson').textContent());
    assert.equal(report.current.recalls,gap.current.recalls);
    assert.equal(gap.current.gaps.not_saved,client===desktop?1:2);
    await click('[data-close=usagePreview]');await jump('search');await click('#resetSearch');
    await visible('.recent-entry');await click('.dimension-row');
    await visible('.library-entry');
    assert.equal(await el('#libraryOwner').inputValue(),'office:'+roomId);
    await click('#libraryFull');await visible('#libraryResults .card');await click('#libraryCompact');
    for(const id of ['organize','auto','dimensions','work','usage','log','search']){
      await jump(id);await fit(id);
    }
    await page.keyboard.press('Control+k');await visible('.mp-palette');
    await el('.mp-palette input').fill('去重');
    assert.equal(await el('.mp-palette a.is-selected').getAttribute('data-page-id'),'organize');
    await el('.mp-palette input').fill('记忆库');await page.keyboard.press('Enter');
    await visible('.library-entry');await click('#openLibraryGraph');
    await el('#signal.live').waitFor({state:'attached'});
    assert.equal(await el('#owner').inputValue(),'office:'+roomId);
    assert.equal(await el('#total').textContent(),'1');
    await click('#graphPanelToggle');await hidden('#graphPanel');await click('#graphPanelToggle');
    await visible('#graphPanel');await fit('graph');
    const separate=await page.context().newPage();
    try{
      await separate.goto(roomUrl);
      await separate.locator('#memoryAccess #memoryAuthIssue').waitFor({timeout:9000});
    }finally{await separate.close();}
    await jump('library');await visible('.library-entry');
    assert.equal(await el('#libraryOwner').inputValue(),'office:'+roomId);
    if(!await el('#memoryAccess').isHidden())throw Error('graph return prompted for a second login');
    await el('#libraryOwner').selectOption('user');
    await visible('#librarySummary:text-is("人类记忆 · 1 条")');
    assert.equal(new URL(page.url()).searchParams.get('owner'),'user');
    assert(!new URL(page.url()).searchParams.has('office'));
    assert.match(await el('.library-entry').innerText(),/浇花/);
    await click('#openLibraryGraph');
    await el('#signal.live').waitFor({state:'attached'});
    assert.equal(await el('#owner').inputValue(),'user');
    assert.equal(await el('#total').textContent(),'1');
    await jump('library');await visible('.library-entry');
    assert.equal(await el('#libraryOwner').inputValue(),'user');
    assert.match(await el('.library-entry').innerText(),/浇花/);
    await jump('organize');
    await el('#orgOwner').selectOption('user');
    await el('#orgSpace option:nth-child(2)').waitFor({state:'attached'});
    assert.equal(await el('#orgSpace').inputValue(),'');
    assert.equal(await el('#orgType').inputValue(),'');
    assert(await el('#orgSpace').isHidden());
    await click('#orgFilters summary');
    await el('#orgSpace').selectOption({index:1});
    await el('#orgType').selectOption({index:1});
    await click('#clearOrgFilters');
    await click('#orgFilters summary');
    await el('#reviewMode').selectOption('incremental');
    await el('#pagedReview').check();
    await click('#claim');await visible('#orgReading');
    assert.equal(await el('#orgPages').textContent(),'');
    await click('#readOrgPage');await visible('#orgPages details');
    assert.match(await el('#orgPages').textContent(),/浇花/);
    await fit('paged material');
    await click('#readOrgPage');await visible('#orgPageStatus:has-text("已确认所有页面")');
    assert(await el('#readOrgPage').isDisabled());
    const ref=await el('#orgSources .plan-ref').textContent();
    assert(ref);
    await click('details:has(> #agentPlan) > summary');
    await el('#agentPlan').fill(JSON.stringify({operations:[{kind:'keep',membershipIds:[ref]}]}));
    await click('#previewAgent');await visible('#planPreview');
    assert.match(await el('#planPreview').textContent(),/来源序号 1/);
    await fit('short ref preview');
    await click('#release');await visible('#memoryConfirm');await click('#memoryConfirm [value=cancel]');
    await visible('#planPreview');assert.match(await el('#agentPlan').inputValue(),/membershipIds/);
    await click('#release');await visible('#memoryConfirm');await click('#memoryConfirm [value=confirm]');
    await hidden('#orgReading');
    await page.reload();
    await visible('#memoryAccess #memoryAuthIssue');
    await page.goto(await client.guide('start'));await click('[data-zoom]:visible');
    await visible('#shotFull');await click('#shotSize');await visible('#shotSize[aria-pressed=true]');
    await click('#shotClose');await hidden('#shotDialog');
    await fit('guide');
    if(client===phone)for(const [width,height] of [[320,640],[667,375],[768,1024],[390,844]]){
      await page.setViewportSize({width,height});await fit('resized guide');
    }
  }
  const sessionId='release-'+randomUUID(),query='蓝莓计划 · 发布前还要核对哪些条件？ <img src="x">';
  for(const term of ['蓝莓计划 · 检查上次交接',query]){
    const res=await fetch(new URL('api/memory/search',base),{method:'POST',headers:{...headers,'x-operator-key':operatorKey},
      body:JSON.stringify({query:term,sessionId,workbench:true})});
    assert(res.ok);
  }
  for(const {page,el,connect,click,visible,hidden,fit} of [desktop,phone]){
    await connect(base+'#usage');await visible('#usageFilter');
    await el('#usageSearch').fill(sessionId);await click('#usageFind button[type=submit]');
    await visible('#usageRows .usage-record:nth-child(2) .usage-session-id');
    assert.equal(await page.locator('#usageRows .usage-record').count(),2);
    assert.equal(await el('#usageRows .usage-prompt').textContent(),query);
    await click('#usageRows button');await visible('#usageDetail .usage-context');
    assert.equal(await el('#usageDetail .usage-query').textContent(),query);
    assert.equal(await page.locator('#usageDetail img').count(),0);
    // A comparable receipt can also offer 逐条核对 before this control.
    await click('#usageDetail .usage-context button:text-is("查看会话上下文")');
    await visible('#usageDetail .usage-trace:has-text("检查上次交接")');
    await fit('feedback conversation');
    assert(!page.url().includes(sessionId));
    await click('#usageDetail .usage-trace button');
    await visible('#usageDetail .usage-query:has-text("检查上次交接")');
    await click('[data-close=usageDialog]');await hidden('#usageDialog');
    await click('#usageClear');await hidden('#usageClear');
    await page.reload();await visible('#memoryAccess #memoryAuthIssue');
  }
  console.log('PASS feedback context, session search, neighbouring recalls, literal HTML and working links');
  await verifyKnowledgeWorkspace({root,dir,base,headers,operatorKey,roomId,desktop,phone});
  await verifyOrganizationWorkspace({base,headers,operatorKey,makeClient});
  await verifyOrganizationGuide({base,headers,operatorKey,makeClient});
  await verifyFeedbackWorkspace({root,dir,base,makeClient});
  assert.deepEqual(issues,[]);
  console.log('PASS desktop and touch usage feedback, restricted API, real follow-up and reviewed JSON download');
  console.log('PASS desktop and touch search, scoped graph round trips, one-use login, shortcut, guide, viewport bounds and browser errors');
}finally{
  await browser?.close();
  proxy?.close();proxy?.closeAllConnections();
  if(child.exitCode===null && child.signalCode===null){
    const done=once(child,'exit');child.kill();
    const timeout=setTimeout(()=>child.kill('SIGKILL'),5000);
    await done.finally(()=>clearTimeout(timeout));
  }
  await rm(dir,{recursive:true,force:true});
}


/** First-run journeys use a fresh store at each width, with no installed host,
 * model, remembered credentials, or demo records in the application. */
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {testWeb} from './web-fixture.ts';

export async function verifyFirstUse({browser,dir,config,apiKey,operatorKey}){
  for(const width of [1280,320]){
    const web=await testWeb(join(dir,'first-use-'+width+'.db'),{...config,MEMORY_API_KEY:apiKey,MEMORY_OPERATOR_KEY:operatorKey});
    const page=await browser.newPage({viewport:{width,height:width===320?700:900},
      locale:'zh-CN',hasTouch:width===320,isMobile:width===320,reducedMotion:'reduce'});
    const errors=[];
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    try{
      await journey(page,web.base,width,apiKey,operatorKey);
      assert.deepEqual(errors,[]);
      console.log('PASS first-use, editable draft, explicit search, exact receipt, recovery and scoped office write',width);
    }finally{await page.close();await web.stop();}
  }
}

async function journey(page,base,width,apiKey,operatorKey){
  const el=selector=>page.locator(selector).first();
  const click=selector=>width===320?el(selector).tap():el(selector).click();
  const visible=selector=>el(selector).waitFor({state:'visible'});
  const hidden=selector=>el(selector).waitFor({state:'hidden'});
  const view=async id=>{
    const link='.mp-rail [data-page-id="'+id+'"]';
    if(!await el(link).isVisible())await click('.mp-dock button');
    await click(link);await visible('#view-'+id);
  };
  const calls=[];
  page.on('request',req=>{
    if(req.method()==='POST')calls.push(new URL(req.url()).pathname);
  });
  const saves=()=>calls.filter(path=>path==='/api/memory/save').length;
  const searches=()=>calls.filter(path=>path==='/api/memory/search').length;
  const fit=async label=>{
    const overflow=await page.evaluate(()=>[...document.querySelectorAll('html,main,dialog[open],dialog[open] .modalbody,.view:not([hidden]),.office-panel:not([hidden])')]
      .filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2).map(n=>n.id||n.tagName));
    assert.deepEqual(overflow,[],label+' horizontal overflow');
  };
  const connect=async id=>{
    await page.goto(base+'/#'+id);
    await visible('#memoryAuthIssue');
    await el('#apiKey').fill(apiKey);await el('#operatorKey').fill(operatorKey);
    await el('#operatorKey').press('Enter');
    await visible('#memoryConnectionSettings[data-connected=true]');
  };
  const submit='#memoryForm [type=submit]';
  const fail=route=>route.fulfill({status:503,json:{error:'临时不可用'}});
  await page.route('**/api/memory/list?*',fail,{times:1});
  await connect('search');
  await visible('#recentMemories .empty button');
  await hidden('#memoryStart');
  await click('#recentMemories .empty button');
  await visible('#memoryStart');await fit('first note');
  await view('usage');await visible('#usageStart');
  await hidden('#usageQueue');await hidden('#usageFind');await fit('empty feedback');
  const startBox=await el('#usageFirstSearch').boundingBox();
  assert(startBox.y+startBox.height<page.viewportSize().height-55,'first action must clear the mobile dock');
  await click('#usageFirstSearch');await visible('#memoryStart');
  await view('review');await visible('#reviewRows a[href$="#officeRooms"]');
  await click('#reviewRows .empty button');await visible('#orgFirst');
  await hidden('#claim');await click('.org-batch>summary');
  await visible('#listRequests');await hidden('#startRequest');
  await click('.org-batch>summary');await click('#orgFirstExample');
  await click('#exampleMerge');await visible('#exampleEffect:has-text("不适合")');
  await click('#exampleAssociate');await visible('#exampleEffect:has-text("保留两条")');
  await fit('practice');await click('[data-close=policyDialog]');
  assert(!calls.includes('/api/organization/claim'),'the practice must not acquire a lease');
  await view('search');await visible('#memoryStart');
  await click('#startExample');await visible('#exampleDraft');
  const sample=await el('#exampleNote').textContent();
  assert.equal(await el('#memoryContent').inputValue(),sample);
  await page.keyboard.press('Escape');await click('#memoryConfirm [value=confirm]');
  await hidden('#memoryDialog');await click('#startWriting');await visible('#memoryContent');
  assert.equal(await el('#memoryContent').inputValue(),'','a discarded example must not become the next note');
  await hidden('#exampleDraft');await click('[data-close=memoryDialog]');
  await click('#startExample');await visible('#exampleDraft');await fit('new note');
  const custom=width===320;
  if(custom)await el('#memoryContent').fill('星灯周报要附上验收单和核对日期。');
  await click('#memoryOptions>summary');
  await el('#memoryImportance').fill('0');await click('#memoryOptions>summary');
  await click(submit);await visible('#memoryImportance');
  await el('#memoryImportance').fill('5');
  await click('#memoryOptions details:has(> #memorySources)>summary');
  await el('#memorySources').fill('invalid');await click('#memoryOptions>summary');
  await click(submit);await visible('#memorySources');await el('#memorySources').fill('[]');
  await click('#memoryOptions>summary');
  assert.equal(saves(),0);assert.equal(searches(),0);
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/memory/save'));
  await click(submit);const {id}=await (await saved).json();
  await hidden('#memoryDialog');await visible('#memoryPractice');await visible('.recent-entry');
  await hidden('#memoryStart');
  assert.equal(saves(),1);assert.equal(searches(),0,'a write does not imply consent to a search');
  const result=()=>page.waitForResponse(r=>r.url().endsWith('/api/memory/search')).then(r=>r.json());
  if(custom){
    await hidden('#practiceActions button:has-text("示例")');
    await click('#practiceActions button');
    assert.equal(await el('#query').inputValue(),'');
    // Another writer can save a related note before we search.
    const other=await page.request.post(base+'/api/memory/save',{
      headers:{'x-api-key':apiKey,'x-operator-key':operatorKey},
      data:{content:'星灯周报的旧版归档代号是 SUN427。',dimensions:['fact'],memberships:[{spaceId:'memory',memoryType:'fact'}]}
    });
    assert(other.ok());
    const different=result();
    await el('#query').fill('SUN427');await el('#query').press('Enter');
    const alternative=await different;
    assert(alternative.results.length&&!alternative.results.some(hit=>hit.id===id));
    await visible('#practiceHint:has-text("还没有这条")');
    await el('#query').fill('星灯周报');
  }else{
    await el('#query').fill('我自己的搜索');
    await hidden('#practiceActions button:has-text("示例")');
    await el('#query').fill('');
  }
  const response=result();
  if(custom)await el('#query').press('Enter');
  else await click('#practiceActions button:has-text("示例")');
  const found=await response;
  assert(found.results.some(hit=>hit.id===id));
  await visible('#practiceTitle:has-text("找回了")');await fit('verified match');
  await hidden('#copySearch');await hidden('#episodeSupplement select');
  const checkReceipt=async id=>{
    const detail=page.waitForRequest(r=>r.url().endsWith('/api/memory/usage')&&r.postDataJSON().action==='detail');
    await click('#searchFeedback button');
    assert.equal((await detail).postDataJSON().itemId,id);
    await visible('#usageDetail .usage-context');await click('[data-close=usageDialog]');
  };
  await checkReceipt(found.recallId);
  if(custom){
    await click('#searchOptions');await el('#searchLimit').fill('1');
    const first=result();await click('#searchSubmit');
    const one=await first;
    assert(one.nextCursor);
    const more=result();await click('#searchResults button:has-text("加载更多")');
    const two=await more;
    await visible('#searchResults article:has-text("第 2 页")');
    await click('#jumpToFeedback');await fit('multi-page feedback');
    assert.notEqual(one.recallId,two.recallId);
    await checkReceipt(two.recallId);
    await el('#searchFeedback select').selectOption({index:0});
    await checkReceipt(one.recallId);
  }
  await el('#query').fill('unrelated-marker-92587');await click('#searchSubmit');
  await visible('#searchResults .empty button');await hidden('#recallActions');
  assert(!(await el('#practiceTitle').innerText()).includes('找回了'));
  await click('#searchResults .empty button');
  assert(await el('#query').evaluate(n=>document.activeElement===n));
  await page.route('**/api/memory/search',fail,{times:1});
  await click('#searchSubmit');await visible('#searchResults .empty:has-text("搜索未完成")');
  await hidden('#searchFeedback');await hidden('#searchRaw');
  await click('#searchResults .empty button');await visible('#searchResults .empty:has-text("没有匹配")');
  await click('#resetSearch');await hidden('#memoryPractice');
  await view('library');await visible('.library-entry');
  await el('#libraryOwner').selectOption('user');await visible('.library-entry');
  await el('#libraryDimension').selectOption('environment');await visible('#libraryResults .empty button');
  await click('#libraryResults .empty button');await visible('.library-entry');
  assert.equal(await el('#libraryOwner').inputValue(),'user');
  await view('usage');await visible('#usageRows .usage-record');await hidden('#usageStart');
  await click('#usageChanges');await visible('#usageLearning[open]');
  await view('organize');await visible('#claim');await hidden('#orgFirst');
  await click('.org-batch>summary');await visible('#startRequest');await click('.org-batch>summary');

  await page.goto(base+'/collaboration#officeRooms');
  await el('#officeLogin [name=operatorKey]').fill(operatorKey);
  await click('#officeLogin summary');await el('#officeLogin [name=apiKey]').fill(apiKey);
  await click('#officeLogin button[type=submit]');await visible('#officeEmptyCreate');
  await hidden('#officeEmptyChoose');await hidden('#officeToggleRoomList');
  await click('#officeEmptyCreate');await hidden('#officeAddSeat');
  await el('#officeRoomForm [name=title]').fill('发布协作室');
  await click('#officeRoomForm button[type=submit]');await visible('#officeTitle');
  const room=new URL(await el('#officeMemoryLink').getAttribute('href'),base).searchParams.get('office');
  assert(room);await visible('#officeToggleRoomList');await click('#officeInviteMembers');
  await visible('#officeRoleStart');await fit('role setup');
  await click('#officeStartConnect');await visible('#officeAgentForm');
  assert(!calls.some(path=>path.endsWith('/credential')),'opening the connection form cannot issue credentials');
  await connect('organize');
  await view('search');await visible('#recentMemories .recent-entry');
  await el('#searchOwner').selectOption('office:'+room);
  await visible('#recentMemories .empty button:has-text("已整合")');
  await hidden('#memoryStart');
  const history=page.waitForRequest(r=>r.url().includes('/api/memory/list?')&&new URL(r.url()).searchParams.get('activeOnly')==='false');
  await click('#recentMemories .empty button');
  const scope=new URL((await history).url()).searchParams;
  assert.equal(scope.get('ownerOfficeId'),room);
  assert.equal(await el('#libraryOwner').inputValue(),'office:'+room);
  assert.equal(await el('#libraryState').inputValue(),'false');
  await visible('#libraryResults .empty');
  await view('organize');
  await el('#orgOwner').selectOption('office:'+room);await visible('#orgFirst');
  await click('#orgWrite');await visible('#memoryContent');
  assert.equal(await el('#memoryNewOwner').inputValue(),'office:'+room);
  assert.match(await el('#memoryOwnerHint').innerText(),/共享/);
  await el('#memoryContent').fill('发布协作室的工作资料由当班角色交接。');
  await page.route('**/api/memory/stats?*',fail,{times:1});
  const write=page.waitForRequest(r=>r.url().endsWith('/api/memory/save'));
  await click(submit);
  assert.deepEqual((await write).postDataJSON().owner,{kind:'office',id:room});
  await visible('#notice:has-text("无需重复提交")');await hidden('#memoryDialog');
  assert.equal(saves(),2);
  await click('#connect');await visible('#memoryConnectionSettings[data-connected=true]');
  await visible('#claim');await hidden('#orgFirst');
  assert.equal(await el('#orgOwner').inputValue(),'office:'+room);
  assert.equal(saves(),2);
}

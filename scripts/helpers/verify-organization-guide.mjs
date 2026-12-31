import assert from 'node:assert/strict';

// Uses the same disposable service and real organization leases as the rest of
// the workspace suite. The model and role assignment controls must stay idle.
export async function verifyOrganizationGuide({base,headers,operatorKey,makeClient}){
  const path='api/organization/';
  for(const width of [1280,390,320]){
    const folder='部署说明-'+width,first='打包前核实镜像 '+width,second='构建机无法出网 '+width;
    const save=async(content,memoryType)=>{
      const response=await fetch(new URL('api/memory/save',base),{method:'POST',
        headers:{...headers,'x-operator-key':operatorKey},
        body:JSON.stringify({content,dimensions:[memoryType],memberships:[{spaceId:folder,memoryType}]})});
      assert(response.ok);
    };
    await save(first,'practice');
    const {page,el,click,visible,hidden,fit,connect}=await makeClient(width,width===1280?720:850,width<600);
    let writes=0,delegations=0,policies=0;
    const step=async n=>visible('#orgSteps li:nth-child('+n+')[aria-current="step"]');
    const select=async(id,value)=>el('#'+id).selectOption(value);
    const nextResponse=action=>page.waitForResponse(r=>r.url().endsWith(path+action));
    page.on('request',request=>{
      if(request.url().endsWith(path+'commit'))writes++;
      if(request.url().endsWith(path+'policy'))policies++;
      if(request.url().endsWith('api/curation')&&request.method()==='POST')delegations++;
    });
    try{
      await connect(base+'#organize');await step(1);
      await click('#showPolicy');await visible('#policyDialog');
      assert.equal(await page.locator('#policyDialog .policy-steps li').count(),4);
      await click('#policyAssist>summary');
      assert.match(await el('#policyAssist').innerText(),/整库活跃知识/);
      assert.equal(policies,0,'the walkthrough works without querying agent rules');
      await hidden('#copyPolicy');
      await fit('walkthrough');
      await page.route('**/api/organization/policy',route=>route.fulfill({status:403,json:{error:'test'}}),{times:1});
      await click('#agentRules>summary');await visible('#policyStatus');
      await page.waitForFunction(()=>document.querySelector('#policyStatus').textContent.includes('重试'));
      assert(await el('#copyPolicy').isDisabled());
      await click('#agentRules>summary');await hidden('#policyStatus');
      await click('#agentRules>summary');await visible('#copyPolicy:enabled');
      const rules=JSON.parse(await el('#policyText').textContent());
      assert(rules.memory&&rules.organization);assert.equal(policies,2);
      await fit('agent rules');
      await click('[data-close=policyDialog]');await hidden('#policyDialog');
      await click('#showPolicy');await hidden('#copyPolicy');await hidden('#policyText');
      await click('[data-close=policyDialog]');
      await click('#orgShowExamples');await visible('#orgExamples');
      assert.match(await el('#orgExamples').innerText(),/清理旧分类/);
      await fit('first-run examples');
      await click('#orgShowExamples');
      await click('#orgFilters summary');await select('orgSpace',folder);
      await click('#claim');await step(2);
      await visible('#orgBatchTitle');await hidden('#orgChoose');
      assert.match(await el('#orgBatchTitle').innerText(),/人类记忆.*1 条来源/);
      assert.match(await el('#seeAssist').innerText(),/整批 1 条/);
      assert.match(await el('#jobSummary').innerText(),new RegExp(folder));
      assert(await el('#previewPlan').isDisabled());
      const renewal=nextResponse('renew');await click('#renew');assert((await renewal).ok());
      assert.match(await el('#jobSummary').innerText(),new RegExp(folder));
      await click('#seeAssist');await visible('#orgAssistHint');
      assert.match(await el('#orgAssistHint').innerText(),/全部材料/);
      await click('#orgRole>summary');await visible('#curatorPick');
      assert(await el('#curatorFetch').isDisabled());
      await hidden('#curatorCopy');
      assert.match(await el('#orgRole').innerText(),/查阅全部/);
      await click('#orgRole>summary');
      await click('#orgJump');await step(3);
      assert.equal(await el('#opKind').inputValue(),'keep');
      await click('#orgBackToSources');await step(2);
      await click('#orgToPlan');await step(3);
      await el('#orgReason').fill('已核对实际工具版本，离线环境的条件仍适用。');
      await click('#previewPlan');await step(4);await visible('#orgApproval');
      assert.match(await el('#planPreview .org-source-check').innerText(),new RegExp(first));
      assert.match(await el('#planPreview .org-source-check').innerText(),/保留原样/);
      await click('#orgExit');await visible('#memoryConfirm');
      await click('#memoryConfirm [value=cancel]');await hidden('#memoryConfirm');await step(4);
      await click('#orgEditAgain');await step(3);await hidden('#commitPlan');
      assert.equal(await el('#orgReason').inputValue(),'已核对实际工具版本，离线环境的条件仍适用。');
      await el('#orgReason').fill('补充查证版本的依据。');
      await hidden('#orgApproval');await hidden('#commitPlan');await step(3);
      assert.equal(writes,0);
      await click('#previewPlan');await visible('#commitPlan');await click('#commitPlan');
      await visible('#orgResult');await hidden('#orgEditor');
      assert.match(await el('#orgResult').innerText(),/已复查并保留 1 项/);
      assert((await el('#orgResult').innerText()).includes(first));
      assert.equal(await page.locator('#orgSteps .org-done').count(),4);
      assert.equal(writes,1);
      const empty=nextResponse('claim');await click('#claim');assert(!(await (await empty).json()).job);
      await visible('#orgEmpty');await step(1);
      assert.match(await el('#orgEmpty').innerText(),/清除筛选/);
      await click('#clearOrgFilters');await hidden('#orgEmpty');
      await save(second,'environment');
      await click('#orgPick');await visible('#orgPicking');
      assert.match(await el('#orgPickHint').innerText(),/1–24/);
      await click('#orgStopPicking');await step(1);
      await hidden('#orgExamples');await click('#orgPickLink');
      await visible('#orgPicking');await visible('#libraryResults .library-entry');
      assert.match(await el('#orgPickHint').innerText(),/两条/);
      assert.equal(await el('#libraryOwner').inputValue(),'user');
      await click('input[aria-label*="'+first+'"]');
      await visible('#selectionCount:has-text("还差 1 条")');
      assert(await el('#organizeSelection').isDisabled());
      await hidden('#recordEpisode');await hidden('#assignLibrary');
      await click('input[aria-label*="'+second+'"]');
      await visible('#selectionCount:has-text("已选 2 条")');
      assert(await el('#organizeSelection').isEnabled());
      await click('#organizeSelection');await visible('#orgEditor');await step(2);
      await hidden('#orgPicking');
      assert.equal(await el('#opKind').inputValue(),'associate');
      if(width===1280){
        const bodies=await page.locator('#orgSources .source').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().bottom));
        assert.equal(bodies.length,2);
        assert(Math.max(...bodies)<page.viewportSize().height,'both short originals fit in a laptop window');
        await visible('#showPolicy');
        const steps=await el('#orgSteps li:last-child').boundingBox(),guide=await el('#showPolicy').boundingBox();
        assert(steps.x+steps.width<=guide.x,'guide must not overlap progress');
      }
      await select('opKind','consolidate');
      assert.match(await el('#orgNeeds').innerText(),/不同/);
      assert(await el('#previewPlan').isDisabled());
      await select('opKind','associate');
      await el('#orgContext').fill('离线打包');
      await el('#orgReason').fill('离线构建时应同时核对依赖镜像。');
      await click('#previewPlan');await step(4);
      assert.equal(await page.locator('#planPreview .org-source-check').count(),2);
      for(const expected of [first,second,folder])assert((await el('#planPreview').innerText()).includes(expected));
      await fit('guide cross-type review');
      await click('#commitPlan');await visible('#orgResult');
      assert.match(await el('#orgResult').innerText(),/已应用关联方案 1 项/);
      const follow='#orgResult button:has-text("查看本次关联")';
      await click(follow);await visible('#memoryRelations .org-linked');
      for(const expected of [first,second])assert((await el('#memoryRelations .relation').innerText()).includes(expected));
      assert.match(await el('#memoryRelations .relation .evidence-box').innerText(),/应同时核对依赖镜像/);
      await click('[data-close=memoryDialog]');await hidden('#memoryDialog');
      // The same memories may still be linked through different classification entries.
      await page.route('**/api/memory/node/*?scope=operator',async route=>{
        const response=await route.fetch(),node=await response.json();
        node.associations=node.associations.map(a=>({...a,memberBId:'different-entry'}));
        await route.fulfill({response,json:node});
      },{times:1});
      await click(follow);await visible('#memoryRelations .note:has-text("目前不可见")');
      await hidden('#memoryRelations .org-linked');await visible('#memoryRelations .relation');
      await click('[data-close=memoryDialog]');await hidden('#memoryDialog');
      await hidden('#orgExamples');await click('#orgPickCleanup');await hidden('#orgResult');
      assert.equal(await el('#reviewMode').inputValue(),'classification');
      if(!await el('#orgSpace').isVisible())await click('#orgFilters summary');
      await select('orgSpace',folder);
      await el('#pagedReview').check();
      await click('#claim');await step(2);
      await visible('#orgReading');assert(await el('#previewPlan').isDisabled());
      await click('#orgJump');await click('#readOrgPage');await visible('#orgPages details');
      assert(await el('#orgToPlan').isDisabled());
      await click('#readOrgPage');await visible('#orgPageStatus:has-text("已确认所有页面")');
      assert.match(await el('#orgNeeds').innerText(),/勾选/);
      await click('#orgSources .org-choice');
      assert.match(await el('#orgNeeds').innerText(),/选择要迁入/);
      await select('targetSpace','memory');
      await el('#orgReason').fill('同一工具的测试资料');
      assert(await el('#previewPlan').isEnabled());
      await click('#previewPlan');await step(4);
      await click('#orgExit');await visible('#memoryConfirm');
      await click('#memoryConfirm [value=confirm]');await visible('#orgResult');await step(1);
      assert.match(await el('#orgResult').innerText(),/已释放/);
      await fit('guide after release');
      assert.equal(writes,2);
      assert.equal(delegations,0);
      if(width===1280){
        const checks=['打包目录','环境配置','镜像来源','签名状态','提交版本','产物清单'];
        for(const name of checks)await save('分项检查 '+name+'。'+('核对发布任务中该步骤的适用条件。'.repeat(name===checks[0]?56:4)),'practice');
        await el('#pagedReview').uncheck();
        await select('reviewMode','batch');
        await click('#orgPick');await visible('#orgPicking');
        for(const name of checks)await click('input[aria-label*="分项检查 '+name+'"]');
        await click('#organizeSelection');await step(2);await select('opKind','keep');
        const scrollable='#orgSources .source[tabindex="0"]';
        await visible(scrollable);
        assert.equal(await page.locator(scrollable).count(),1,'only a long original needs a keyboard stop');
        await el(scrollable).focus();await page.keyboard.press('PageDown');
        await page.waitForFunction(s=>document.querySelector(s).scrollTop>0,scrollable);
        await el('#orgReason').fill('逐项核对了发布条件。');
        await el('#orgToPlan').evaluate(n=>n.scrollIntoView({block:'end'}));
        const preview=await el('#previewPlan').boundingBox();
        assert(preview.y>0&&preview.y+preview.height<page.viewportSize().height,'preview stays in reach at the last source');
        await click('#previewPlan');await step(4);
        assert.equal(await page.locator('#planPreview .org-source-check').count(),checks.length);
        await click('#orgEditAgain');await visible('#orgReason');
        assert.equal(await el('#orgReason').inputValue(),'逐项核对了发布条件。');
        await click('#orgBackToSources');await step(2);
        await click('#release');await visible('#memoryConfirm');await click('#memoryConfirm [value=confirm]');
        await visible('#orgResult');await step(1);assert.equal(writes,2);
      }
    }finally{await page.context().close();}
    console.log('PASS organization guide, examples, no candidates, library round trip, lease, preview invalidation, link result and paged release '+width);
  }
}

// The two processes share a disposable SQLite database, just as the CLI and
// workbench do. Commands below are sent by the bound synthetic role over MCP.
export async function verifyOrganizationRole({browser,web,apiKey,operatorKey,graph,call,first}){
  const context=await browser.newContext({locale:'zh-CN',viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(6500);
  page.on('pageerror',e=>errors.push(e.message));
  // Inspect the copied handoff entirely in this browser context.
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.testCopy=value;}}}));
  const visible=id=>page.locator('#'+id).waitFor();
  const click=id=>page.locator('#'+id).click();
  const curate=args=>call('memory_action',{tool:'memory_curator',arguments:args});
  try{
    const status=await graph.curation.status();
    await graph.curation.configure(status.revision,null);
    const texts=['实际项目需要内网镜像。','新版本上线后请先核实配置版本。'];
    for(const content of texts){
      const r=await fetch(web.base+'/api/memory/save',{method:'POST',
        headers:{'content-type':'application/json','x-api-key':apiKey,'x-operator-key':operatorKey},
        body:JSON.stringify({content,dimensions:['environment'],memberships:[{spaceId:'独立资料',memoryType:'environment'}]})});
      assert(r.ok);
    }
    await page.goto(web.base+'/#organize');
    await visible('memoryAccess #memoryAuthIssue');await page.fill('#apiKey',apiKey);
    await page.fill('#operatorKey',operatorKey);await page.press('#operatorKey','Enter');
    await visible('memoryConnectionSettings[data-connected=true]');
    await click('orgFilters summary');
    await page.selectOption('#orgSpace','独立资料');
    await page.selectOption('#reviewMode','batch');
    const response=page.waitForResponse(r=>r.url().endsWith('api/organization/claim'));
    await click('claim');const {job}=await (await response).json();
    assert.equal(job.members.length,2);
    await visible('orgEditor');
    await page.locator('.org-choice').last().uncheck();
    assert.match(await page.innerText('#seeAssist'),/整批 2 条/);
    await click('seeAssist');await click('orgRole summary');
    await page.selectOption('#curatorPick',first.binding);
    await click('curatorGrant');await visible('memoryConfirm');
    assert.match(await page.innerText('#memoryConfirm'),/全部知识/);
    await click('memoryConfirm [value=confirm]');await visible('curatorAssign:enabled');
    const another=await page.locator('#curatorPick option').evaluateAll((options,first)=>options.find(o=>o.value&&o.value!==first)?.value,first.binding);
    assert(another);
    await page.selectOption('#curatorPick',another);
    assert(await page.locator('#curatorAssign').isDisabled());
    assert.match(await page.innerText('#curatorHint'),/授权不同/);
    await click('refreshCurator');await click('curatorAssign');
    await visible('curatorCopy');await click('curatorCopy');
    const guide=await page.evaluate(()=>window.testCopy);
    assert(!texts.some(s=>guide.includes(s))&&!guide.includes(job.id));
    const start=JSON.parse(guide.slice(guide.indexOf('{'),guide.lastIndexOf('}')+1));
    assert.deepEqual(start,{tool:'memory_curator',arguments:{action:'next'}});
    assert.equal((await call('memory_action',start)).jobId,job.id);
    const plan={operations:[{kind:'keep',membershipIds:job.members.map(m=>m.membership.id),reason:'复核本批两份原文。'}]};
    assert((await curate({action:'validate',jobId:job.id,plan})).valid);
    assert.equal((await curate({action:'propose',jobId:job.id,plan})).committed,false);
    assert(await page.locator('#curatorFetch').isDisabled());
    await click('refreshCurator');await click('curatorFetch');await visible('orgApproval');
    assert.match(await page.innerText('#orgApprovalHint'),/未勾选/);
    for(const s of texts)assert((await page.innerText('#planPreview')).includes(s));
    assert.equal((await graph.getOrganizationJob(job.id)).status,'leased');
    await click('commitPlan');await visible('orgResult');
    assert.match(await page.innerText('#orgResult'),/已复查并保留 2 项/);
    assert.equal((await graph.getOrganizationJob(job.id)).status,'completed');
    assert.deepEqual(errors,[]);
    console.log('PASS role grant, copied instruction without source text, full-batch MCP handoff, preview and explicit application');
  }finally{await context.close();}
}

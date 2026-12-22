import assert from 'node:assert/strict';

/** Workbench-only manager flow against the browser suite's disposable service. */
export async function verifyOrganizationWorkspace({base,headers,operatorKey,makeClient}){
  const manager={...headers,'x-operator-key':operatorKey};
  const request=async(path,body,keys=manager)=>{
    const res=await fetch(new URL('api/'+path,base),{headers:keys,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    assert(res.ok,path+' '+res.status);
    return res.json();
  };
  const save=(content,spaceId,memoryType)=>request('memory/save',{content,dimensions:[memoryType],memberships:[{spaceId,memoryType}]});
  const scopes=async()=> (await request('memory/spaces?organization=true')).spaces.map(s=>s.spaceId);
  for(const touch of [false,true]){
    const suffix=touch?'手机':'桌面',folder='早期导入-'+suffix,garbage='临时分类-'+suffix;
    const first=await save('签名服务'+suffix+'离线时使用本地缓存。','memory','environment');
    const second=await save('签名步骤'+suffix+'先核对离线缓存的摘要。','memory','practice');
    await save('导入经验'+suffix+'离线前检查缓存索引是否完整。',folder,'lesson');
    await save('无内容的导入测试'+suffix,garbage,'fact');
    const old='重复入口-'+suffix;
    await request('memory/save',{content:'双入口记录'+suffix+'按周复核缓存版本。',dimensions:['work'],
      memberships:['memory',old].map(spaceId=>({spaceId,memoryType:'work'}))});
    const {page,el,click,visible,hidden,fit,jump,connect}=await makeClient(touch?390:1372,touch?844:760,touch);
    try{
      await connect(base+'#library');
      await visible('#libraryResults input[type=checkbox]');
      await click('.library-advanced summary');
      await el('#libraryType').selectOption('environment');
      await click('input[aria-label*="签名服务'+suffix+'"]');
      await el('#libraryType').selectOption('practice');
      await click('input[aria-label*="签名步骤'+suffix+'"]');
      assert.match(await el('#selectionCount').textContent(),/2/);
      await click('#organizeSelection');await visible('#orgEditor');
      assert.equal(await el('#opKind').inputValue(),'associate');
      assert.equal(await page.locator('#orgSources .org-placement').count(),2);
      await el('#orgContext').fill('本地离线发布期间');
      await el('#orgReason').fill('索引失效时需要同时核实缓存和签名步骤。');
      await click('#previewPlan');await visible('#planPreview');
      await fit('cross-type preview');
      await click('#commitPlan');await hidden('#orgEditor');
      const linked=await request('memory/associations?memoryId='+first.id);
      const link=linked.associations.find(a=>[a.memoryA.id,a.memoryB.id].includes(second.id));
      assert(link?.placementA&&link?.placementB);
      await jump('library');
      await click('.library-entry:has-text("签名步骤'+suffix+'")');
      await click('[data-editor-tab="relations"]');
      await click('#memoryRelations summary:has-text("补充关联依据")');
      await el('#memoryRelations .relation label textarea').fill('离线发布前两项都要复核。');
      await el('#memoryRelations input[aria-label^="关联权重"]').fill('0.7');
      const revise=page.waitForResponse(r=>r.url().endsWith('/api/memory/association'));
      await click('#memoryRelations button:has-text("保存依据与权重")');
      const response=await revise;
      assert(response.ok(),'Update a reviewed mixed link');
      const edited=await response.json();
      assert.equal(edited.association.id,link.id);
      assert.equal(edited.association.evidence.length,2);
      assert.equal(edited.association.weight,.7);
      await click('[data-close=memoryDialog]');await hidden('#memoryDialog');
      await jump('organize');
      await el('#reviewMode').selectOption('classification');
      await click('#orgFilters summary');
      await el('#orgSpace').selectOption(folder);
      assert.equal(await el('#orgType').inputValue(),'');
      await click('.org-batch>summary');
      await click('#startRequest');await visible('#requestDetail');
      assert.match(await el('#requestHeading').textContent(),/分类清理/);
      await click('#nextRequestBatch');await visible('#orgEditor');
      assert.equal(await el('#opKind').inputValue(),'reclassify');
      assert(await el('#orgSpace').isDisabled());
      await click('#cancelRequest');await hidden('#orgEditor');
      assert(await el('#orgSpace').isEnabled());
      assert((await scopes()).includes(folder));
      await click('#claim');await visible('#orgEditor');
      assert.equal(await el('#opKind').inputValue(),'reclassify');
      await click('#orgSources .org-choice');
      await el('#targetSpace').selectOption('memory');
      await el('#targetType').selectOption('practice');
      await el('#orgReason').fill('历史导入和现用操作手册为同一用途，保留正文。');
      await click('#previewPlan');await visible('#planPreview');
      assert.match(await el('#planPreview').textContent(),/将清空的分类范围/);
      await fit('migration preview');
      await click('#commitPlan');await visible('#memoryConfirm');
      await click('#memoryConfirm [value=confirm]');await hidden('#orgEditor');
      await el('#orgSpace option[value="'+folder+'"]').waitFor({state:'detached'});
      assert(!(await scopes()).includes(folder));

      await el('#orgSpace').selectOption(garbage);
      await click('#claim');await visible('#orgEditor');
      await el('#opKind').selectOption('discard');
      await click('#orgSources .org-choice');
      await el('#orgReason').fill('已核实为不含知识的空导入测试。');
      const pending=page.waitForResponse(r=>r.url().endsWith('/api/organization/validate'));
      await click('#previewPlan');await visible('#planPreview');
      const {classification,operations}=await (await pending).json();
      const {jobId}= (await pending).request().postDataJSON();
      assert(classification.reviewId);
      const blocked=await fetch(new URL('api/organization/commit',base),{method:'POST',headers,
        body:JSON.stringify({jobId,plan:{operations},reviewedImpact:classification.reviewId})});
      assert.equal(blocked.status,403);
      await click('#commitPlan');await visible('#memoryConfirm');
      await click('#memoryConfirm [value=cancel]');await hidden('#memoryConfirm');
      assert((await scopes()).includes(garbage));
      await click('#commitPlan');await visible('#memoryConfirm');
      await click('#memoryConfirm [value=confirm]');await hidden('#orgEditor');
      await el('#orgSpace option[value="'+garbage+'"]').waitFor({state:'detached'});
      assert(!(await scopes()).includes(garbage));
      await fit('post-cleanup');
      await el('#orgSpace').selectOption(old);
      await click('#claim');await visible('#orgEditor');
      await click('#orgSources .org-choice');
      await el('#targetSpace').selectOption('memory');
      await el('#orgReason').fill('这条记录在通用范围已有相同入口。');
      await click('#previewPlan');await visible('#planPreview');
      assert.match(await el('#planPreview').textContent(),/合并重复入口/);
      await click('#commitPlan');await visible('#memoryConfirm');
      await click('#memoryConfirm [value=confirm]');await hidden('#orgEditor');
      await el('#orgSpace option[value="'+old+'"]').waitFor({state:'detached'});
      await jump('library');
      if(!await el('#libraryState').isVisible())await click('.library-advanced summary');
      const historical=page.locator('#librarySpace option[value="'+old+'"]');
      assert.equal(await historical.count(),0);
      await el('#libraryState').selectOption('false');
      assert.equal(await historical.count(),1);
      await el('#libraryState').selectOption('true');
      assert.equal(await historical.count(),0);
    }finally{await page.context().close();}
  }
  console.log('PASS desktop and touch cross-type selection, link, migration, protected deletion, request cancel and historical filters');
}

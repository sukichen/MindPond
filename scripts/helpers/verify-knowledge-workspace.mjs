/* Temporary workspace only. Send a real MCP-style proposal on its own SQLite
 * connection, then approve it over the management transport. */
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export async function verifyKnowledgeWorkspace({root,dir,base,headers,operatorKey,roomId,desktop,phone}){
  const api=new URL('api/memory/knowledge-review',base);
  const request=(input,extra={})=>fetch(api,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(input)});
  assert.equal((await request({action:'list'})).status,403);
  const auth={'x-operator-key':operatorKey};
  assert.equal((await request({action:'count'},{...auth,origin:'https://example.invalid'})).status,403);
  const module=name=>import(pathToFileURL(path.join(root,'dist/core/'+name+'.js')).href);
  process.env.MINDPOND_EMBEDDING_MODE='text';
  const {GraphMemory}=await module('graph-memory'),{memoryAccess}=await module('memory-access');
  const graph=new GraphMemory(root,{dbPath:path.join(dir,'empty.db')});
  const marker='办公室发布前检查 · <img src=bad alt="unsafe">',space='office:'+roomId;
  const chat={access:memoryAccess(graph,{kind:'user',id:'default'}),guard:async()=>{}};
  const send=(content,key)=>graph.knowledgeReview.office(roomId,{action:'save',input:{content,idempotencyKey:key}},chat);
  try{
    await graph.init();
    await send('工作环境 · 请确认适用的工具版本再运行检查。','approval');
    await send(marker+'\n'+'work-directory/'.repeat(20),'decline');
    assert.equal((await(await request({action:'count'},auth)).json()).count,2);
    for(const client of [desktop,phone]){
      const {el,visible,click,hidden,fit,connect}=client,approve=client===phone;
      await connect(base+'#review');
      await visible('#reviewRows .review-row:first-child');
      await el('#reviewScope').selectOption(space);
      await visible('#reviewRows .review-row:first-child');
      assert.equal(await client.page.locator('#reviewRows .review-row').count(),approve?1:2);
      await fit('review list');
      await click('#reviewRows .review-row:first-child button');
      await visible('#reviewDecisionNote');
      await fit('review decision');
      assert.equal(await el('#reviewDetail img').count(),0);
      if(!approve){
        assert((await el('#reviewDetail').innerText()).includes(marker));
        await el('#reviewDecisionNote').fill('补充适用的工具版本');
        await click('#reviewDetail button:text-is("退回草案")');
      }else await click('#reviewApprove');
      await visible('#memoryConfirm[open]');
      await click('#memoryConfirm [value=confirm]');
      await hidden('#reviewDetail');
      await visible(approve?'#reviewRows .empty':'#reviewRows .review-row:only-child');
      await click('#reviewHistory');
      await visible('#reviewRows .review-row:has-text("已退回")');
      await fit('review history');
      await click('#reviewMaterials');
      await visible('#reviewRows .review-source');
      await click('#reviewRows .review-source:first-child summary');
      const entry=el('#reviewRows .review-source:first-child details');
      if(await entry.evaluate(e=>e.classList.contains('review-complete'))){
        const title=await entry.locator('summary').innerText();
        assert(title.trim()&&(await entry.innerText()).includes(' · 版本 '));
        assert.equal((await entry.innerText()).split(title).length,2,'short source must appear exactly once');
      }else await visible('#reviewRows .review-source:first-child pre');
      await el('#reviewRows .review-source:first-child input').check();
      assert(await el('#reviewAssign').isDisabled(),'without a curator, materials must stay local');
      await fit('review source selection');
      const roles=el('#reviewHint a:text-is("打开角色与申请")');
      assert.equal(await roles.getAttribute('href'),'./collaboration#officeCharacters');
      assert.equal(await roles.getAttribute('rel'),'noopener');
      assert.match(await el('#reviewHint').innerText(),/无需开启完整整理授权/);
      await click('#reviewHint button:text-is("管理完整整理授权")');
      await visible('#curatorPick');
    }
    const {reviews}=await(await request({action:'list',history:true},auth)).json();
    assert.deepEqual(reviews.map(r=>r.state),['approved','rejected']);
    const context=await graph.memoryOwners.ownerContext({kind:'office',id:roomId});
    const originals=(await graph.listNodes({...context,limit:50})).nodes;
    assert(!originals.some(n=>n.content.includes(marker)));
    assert(originals.some(n=>n.content.includes('适用的工具版本')));
    console.log('PASS desktop and touch knowledge review, same-origin operator, escaping, source selection, reject and approve');
  }finally{await graph.close();}
}

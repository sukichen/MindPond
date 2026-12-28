import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

/** Exercise the actual consent boundary against the browser suite's disposable service. */
export async function verifyFeedbackWorkspace({root,dir,base,makeClient}){
  const module=name=>import(pathToFileURL(path.join(root,'dist/core/'+name+'.js')).href);
  const {GraphMemory}=await module('graph-memory'),{roleRuntimeId}=await module('roles');
  const graph=new GraphMemory(root,{dbPath:path.join(dir,'empty.db')});
  const admin={v:1,operator:true,principal:'human',issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
  const chat='reviewer-chat',agentId='reviewer-host';
  const actor={...admin,operator:false,agentId,transport:'http-mcp',runtimeMode:'opencode_metadata',
    runtimeId:roleRuntimeId('human',agentId,'opencode',chat),nativeChatId:chat};
  try{
    await graph.init();
    await graph.offices.configureAgent({id:agentId,principal:'human',name:'测试宿主',host:'opencode',state:'active',expectedRevision:0},admin);
    await graph.roles.observeChat(actor);
    const app=await graph.roles.application({action:'submit',name:'反馈整理员',introduction:'核对使用反馈',reason:'界面测试',key:'review'},actor);
    const role=await graph.roles.review({action:'approve',applicationId:app.applicationId,expectedRevision:1},admin);
    const status=await graph.curation.status(),choice=status.choices.find(c=>c.roleId===role.roleId);
    assert.equal(choice?.chat,chat);
    const {binding,epoch}=choice;
    await graph.curation.configure(status.revision,{binding,epoch});
    const curate=args=>graph.curation.role(role.roleId,binding+':'+epoch,args,async()=>{});
    for(const touch of [false,true]){
      const {connect,click,el,fit,visible,page}=await makeClient(touch?390:1300,touch?844:930,touch);
      const sessionId='curation-review-'+(touch?'touch':'desktop');
      const scene='核对发布窗口 <img src=x>';
      await graph.saveMessage(sessionId,scene,'user','call-'+sessionId);
      await graph.taskBrief('核对本次交接',{sessionId});
      await connect(base+'#usage');await visible('#usageSearch');
      await el('#usageSearch').fill(sessionId);await click('#usageFind button[type=submit]');
      await visible('#usageRows .usage-record:only-child .usage-session-id');
      await click('#usageRows button');
      const panel='#usageDetail .usage-assignment', packet=panel+' .usage-packet';
      const note=el('#usageDetail textarea[placeholder^="选填。简述任务"]');
      const verdict=el('#usageVerdict');
      const draft='尚未提交的用户核对记录';
      await note.fill(draft);
      await verdict.selectOption('neutral');
      await click('#usageDetail summary:has-text("请整理角色")');
      const recipient=el(panel+' select[aria-label="本次复核聊天"]');
      await recipient.locator('option:checked').filter({hasText:chat}).waitFor({state:'attached'});
      assert.equal(await recipient.inputValue(),binding);
      await click(panel+' button:has-text("预览复核材料")');
      const manifest=panel+' .usage-manifest';
      await visible(manifest);
      assert(!(await el(manifest).innerText()).includes(scene));
      await click(manifest+' summary');await visible(packet);
      assert((await el(panel).innerText()).includes(chat));
      assert(!JSON.parse(await el(packet).textContent()).scenes);
      assert.equal((await curate({action:'feedback'})).done,true);
      await click(panel+' input[type=checkbox]');
      await visible(manifest+' .usage-line:has-text("核对发布窗口")');
      await click(manifest+' summary');await visible(packet+':has-text("核对发布窗口")');
      const viewed=JSON.parse(await el(packet).textContent());
      assert(viewed.scenes[0].text.includes(scene));
      assert.equal(await page.locator('#usageDetail img').count(),0);
      await fit('feedback review preview');
      await click(panel+' button:has-text("确认分享")');
      await visible('#usageDetail summary:has-text("已授权")');
      const delivered=await curate({action:'feedback'});
      assert.equal(await note.inputValue(),draft);
      assert.equal(await verdict.inputValue(),'neutral');
      assert.deepEqual(JSON.parse(JSON.stringify(delivered.packet)),viewed);
      if(!touch){
        await visible(panel+' button:has-text("复制本次复核提示")');
        await click(panel+' button:has-text("撤回")');
        await visible('#usageDetail summary:has-text("请整理角色")');
        assert.equal((await curate({action:'feedback'})).done,true);
        assert.equal(await note.inputValue(),draft);
        assert.equal(await verdict.inputValue(),'neutral');
      }else{
        await curate({action:'feedback_review',reviewId:delivered.reviewId,verdict:'uncertain',reason:'需要原任务的验收结果。'});
        await click(panel+' button:has-text("查看复核进度")');
        await visible('#usageDetail .usage-reply:has-text("验收结果")');
        await visible('#usageDetail button:has-text("查看建议")');
        assert.equal(await note.inputValue(),draft);
        assert.equal(await verdict.inputValue(),'neutral');
        await click('[data-close=usageDialog]');await click('#usageRows button');
        await visible('#usageVerdict');
        assert.equal(await note.inputValue(),'');
        assert.equal(await verdict.inputValue(),'');
        await visible('#usageDetail .usage-reply:has-text("验收结果")');
        await visible('#usageTitle:has-text("待评价")');
        await fit('feedback review suggestion');
      }
      await page.context().close();
    }
    console.log('PASS desktop and touch human preview, opt-in scene, exact authorized packet, withdrawal, progress check, unsent notes and independent curator advice');
  }finally{await graph.close();}
}

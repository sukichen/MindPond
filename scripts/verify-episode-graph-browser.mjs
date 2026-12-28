/** Optional, like verify:workspace. All materials and credentials are
 * synthetic. Exercise real receipts, SQLite, operator HTTP and the renderer. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {testWeb} from './helpers/web-fixture.ts';
import {GraphMemory} from '../dist/core/graph-memory.js';

const {chromium}=createRequire(import.meta.url)(process.env.MINDPOND_PLAYWRIGHT_PATH||'playwright');
const temp=await mkdtemp(join(tmpdir(),'episode-graph-')),dbPath=join(temp,'graph.db');
const shots=process.env.MINDPOND_GRAPH_SCREENSHOTS;
const config={MINDPOND_EMBEDDING_MODE:'text',EMBEDDING_ZH_ENABLED:'false',MINDPOND_SEMANTIC_BUILD:'off'};
const apiKey=randomUUID(),operatorKey=randomUUID();
const manager={v:1,principal:'operator',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
Object.assign(process.env,config);
delete process.env.MINDPOND_USAGE_CONTEXT;
async function seed(){
  const graph=new GraphMemory(temp,{dbPath});
  try{
    await graph.init();
    const manage=command=>graph.manageEpisodes(command,manager);
    const {settings}=await manage({action:'status'});
    await manage({action:'configure',expected:settings.revision,enabled:true,hops:2,capture:false,halfLifeDays:0});
    const pin=async(content,memoryType,role,spaceId)=>{
      const dimension=memoryType==='rule'?'work':memoryType;
      const n=await graph.createNode({content,dimension,memberships:[{spaceId,memoryType}]});
      return {nodeId:n.id,updatedAt:n.updatedAt,role};
    };
    const a=await pin('# 一号库巡检记录\n值班员听到门禁提示音连续响了两次。库内温度正常。','fact','trigger','值班');
    const b=await pin('# 夜间到货单\n今晚有两批冷链物资需要交接。','fact','material','值班');
    const c=await pin('# 检查门锁与传感器\n先确认库门已关，再核对传感器读数。','skill','material','操作手册');
    const d=await pin('# 除霜时暂停复位\n如果设备在自动除霜，先核实值班记录并联系维护人员。','rule','exception','安全');
    const e=await pin('# 冷库维护日历\n以当天记录的维护时段为准。','fact','condition','安全');
    const facts=[{key:'purpose',value:'夜间巡检'},{key:'库区',value:'一号库'}];
    const add=(key,kind,cue,reason,members,conditions)=>manage({action:'record',key,kind,cues:[cue],conditions,reason,members});
    const end=await add('exception','exception','设备正在除霜','操作前要核对当天的维护时段。',[e,d],facts);
    const step=await add('guide','skill','检查冷库门禁','交接时先检查库门，排除传感器误报。',[c,{...b,role:'condition'}],facts);
    const start=await add('event','experience','双响蜂鸣','值班员在交接冷链物资时听到了这个提示音。',[a,b]);
    const connect=(x,y,prior,relation,reason)=>manage({action:'link',from:x.id,to:y.id,fromVersion:x.revision,toVersion:y.revision,
      prior,relation,conditions:facts.slice(0,1),reason});
    await connect(step,end,.68,'exception','维护时段有单独的处理规则。');
    const edge=await connect(start,step,.75,'followup','再次听到提示音时，可以先查夜间巡检步骤。');
    const result=await graph.recall({query:'双响蜂鸣',situation:facts,runId:'shift-1',limit:12});
    assert(result.results.some(r=>r.node.id===d.nodeId),'a two-hop path must be recorded');
    await manage({action:'rate',recallId:result.recallId,nodeId:d.nodeId,vote:'helped',confirmed:true});
    // Shared originals can make the graph larger than the delivered set.
    const returned=result.results.map(hit=>hit.node.content);
    return {start,step,end,edge,other:c,recallId:result.recallId,returned};
  }finally{await graph.close();}
}
let web,browser;
const issues=[];
try{
  const seedData=await seed();
  web=await testWeb(dbPath,{...config,MEMORY_API_KEY:apiKey,MEMORY_OPERATOR_KEY:operatorKey});
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,headless:true});
  if(shots)await mkdir(shots,{recursive:true});
  for(const [width,height] of [[1440,950],[390,844],[320,700]]){
    const touch=width<600;
    const ctx=await browser.newContext({locale:'zh-CN',viewport:{width,height},isMobile:touch,hasTouch:touch,reducedMotion:'reduce'});
    const page=await ctx.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror',e=>issues.push(e.message));
    page.on('response',r=>{
      if(r.status()>=400&&![401,403].includes(r.status()))issues.push([new URL(r.url()).pathname,r.status()]);
    });
    page.on('request',r=>{
      for(const hidden of [apiKey,operatorKey,seedData.recallId,seedData.start.id,encodeURIComponent('双响蜂鸣')]){
        if(r.url().includes(hidden))issues.push('private value in URL');
      }
    });
    const el=selector=>page.locator(selector).first();
    const click=s=>touch?el(s).tap():el(s).click();
    const visible=s=>el(s).waitFor({state:'visible'});
    const snap=async key=>{
      const clipped=await page.evaluate(()=>[...document.querySelectorAll('html,main,#episodeInfo,#episodeMap,#episodeLegend,.ep-network,.ep-info')]
        .filter(n=>n.clientWidth&&n.scrollWidth-n.clientWidth>2).map(n=>n.id||n.className||n.tagName));
      assert.deepEqual(clipped,[],key+' at '+width);
      if(shots){
        await page.screenshot({path:join(shots,key+'-'+width+'.png'),animations:'disabled'});
        if(width===1440&&key==='trace')
          await page.screenshot({path:join(shots,'51-episode-graph.jpg'),type:'jpeg',quality:91,animations:'disabled'});
      }
    };
    try{
      await page.goto(web.base+'/graph');
      await visible('#graphAuthIssue');
      await el('#apiKey').fill(apiKey);await el('#operatorKey').fill(operatorKey);
      await click('#connect');await el('#signal.live').waitFor({state:'attached'});
      await visible('#total:text-is("5")');
      await snap('network');
      await click('#episodeView');await visible('.ep-network .ep-arrow');
      assert.equal(await page.locator('.ep-hub').count(),2);
      assert.equal(await page.locator('.ep-source').count(),3,'shared original appears once');
      assert.equal(await page.locator('.ep-thread').count(),4,'shared original retains both paths');
      await snap('relationship');
      await click('.ep-arrow');await visible('.ep-weights:has-text("0.75")');
      assert(!(await el('.ep-weights').innerText()).includes('当前'));
      await click('.ep-source:has-text("巡检记录")');await visible('.ep-original .office-markdown');
      await click('.ep-original button:has-text("在记忆网络中查看")');
      await visible('#inspector .office-markdown:has-text("巡检记录")');
      await click('#inspector button:has-text("查看相关经历")');await visible('.ep-arrow');
      await click('#networkView');
      await click(touch?'#activityToast:has-text("查看记忆活动")':'#openActivity');
      await visible('#graphPanel #activity');
      await click('#activityFeed .feed-item:has-text("除霜时暂停复位")');
      await click('#inspector .trace-entry');await visible('.ep-score');
      assert(await el('#reloadEpisodes').isEnabled());
      assert.equal(await page.locator('.ep-vector').count(),2);
      assert.equal(await page.locator('.ep-source').count(),5);
      await visible('.ep-weights:has-text("0.787")');
      await snap('trace');
      // Fetch a real one-original window to emulate an older receipt
      // outside the latest slice. Only this explicit path can reach back.
      await page.route('**/api/memory/graph?*',async route=>{
        const url=new URL(route.request().url());url.searchParams.set('limit','1');
        await route.fulfill({response:await route.fetch({url:url.href})});
      },{times:1});
      await click('#reloadEpisodes');await visible('.ep-source[data-outside]');
      assert.equal(await page.locator('.ep-source').count(),5);
      await click('.ep-source[data-outside]');
      await visible('.ep-original .office-markdown');
      await click('#reloadEpisodes');await visible('.ep-score');
      await click('.ep-feedback');await visible('#usageDialog[open] #usageDetail .usage-query');
      assert((await el('#usageDetail').innerText()).includes('双响蜂鸣'));
      const item='#usageDetail .episode-path:has-text("除霜时暂停复位")';
      await visible(item);
      assert.equal(await page.locator(item).count(),1);
      const paths=page.locator('#usageDetail .episode-path');
      assert.deepEqual(await paths.locator('strong').allTextContents(),
        seedData.returned.map((_,i)=>'第 '+(i+1)+' 条原件'));
      assert.deepEqual(await paths.locator('.usage-prompt').allTextContents(),seedData.returned);
      await click(item+' button:has-text("在图谱中查看路径")');
      await visible('#graphWorkspace .ep-score');
      await visible('.ep-source.returned:has-text("除霜时暂停复位")');
      assert.equal(await page.locator('.ep-vector').count(),2);
      assert(!page.url().includes(seedData.recallId));
      await click('#episodeInfo button:has-text("全部经历")');await visible('.ep-find');
      await el('.ep-find input').fill('无匹配的线索');await click('.ep-find button');
      await visible('#episodeMap .ep-message');await snap('empty');
      await click('#episodeInfo button:has-text("全部经历")');await visible('.ep-arrow');
      await click('#episodeInfo button:has-text("查看与复核")');
      await visible('#episodeDialog[open] #episodeBody:has-text("双响蜂鸣")');
      await click('#episodeBody button:has-text("在图谱中查看经历")');await visible('.ep-arrow');
      await click('#reloadEpisodes');await visible('.ep-arrow');
      if(!touch){
        // Hold one completed old-scope response until the narrower scope
        // has finished. It must never restore the hidden point or its label.
        let release,ready;
        const held=new Promise(r=>{release=r;}),started=new Promise(r=>{ready=r;});
        await page.route('**/api/memory/episodes',async route=>{
          const response=await route.fetch();
          ready();await held;await route.fulfill({response});
        },{times:1});
        await click('#reloadEpisodes');await started;
        await click('#settings > summary');await el('#space').selectOption('值班');
        await visible('.ep-point-info:has-text("双响蜂鸣")');
        const finished=page.waitForResponse(r=>r.url().endsWith('/api/memory/episodes'));
        release();await (await finished).finished();
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      }else{
        await click('#settings > summary');await el('#space').selectOption('值班');
      }
      await visible('.ep-point-info:has-text("双响蜂鸣")');
      assert.equal(await page.locator('.ep-arrow').count(),0,'filtered originals must suppress the whole related point');
      await page.keyboard.press('Escape');await page.keyboard.press('Escape');
      await visible('#graphStage canvas');
      await click('#episodeView');await visible('.ep-gap');
      await click('.ep-gap button');await visible('#usageOmission');
      assert.equal(await el('#usageOmission').inputValue(),'','the graph never guesses why evidence was missing');
      await click('[data-close=usageDialog]');
      if(width===320){
        const graph=new GraphMemory(temp,{dbPath});
        try{
          await graph.init();
          const act=cmd=>graph.manageEpisodes(cmd,manager);
          for(let i=0;i<26;i++){
            const p=await act({action:'record',key:'alternate-'+i,cues:['另一处门禁'],
              reason:'交接记录 '+i,members:[seedData.other],conditions:[{key:'purpose',value:'夜间巡检'}]});
            await act({action:'link',from:seedData.start.id,to:p.id,fromVersion:seedData.start.revision,toVersion:p.revision,
              prior:.5,relation:'followup',reason:'检查站 '+i});
          }
        }finally{await graph.close();}
        await page.goto(web.base+'/graph');await visible('#graphAuthIssue');
        await el('#apiKey').fill(apiKey);await el('#operatorKey').fill(operatorKey);
        await click('#connect');await visible('#total:text-is("5")');
        await click('#episodeView');await visible('.ep-find');
        await el('.ep-find input').fill('双响蜂鸣');await click('.ep-find button');
        await click('.ep-point-info:has-text("双响蜂鸣") button:has-text("聚焦这段经历")');
        const options=page.locator('.ep-picker select option');
        await visible('.ep-links-page');
        assert.equal(new Set(await options.allTextContents()).size,24);
        await click('.ep-links-page button:has-text("下一页联想")');
        await visible('.ep-links-page:has-text("第 2 页")');
        assert.equal(await options.count(),3);
        await snap('dense');
        await click('.ep-links-page button:has-text("上一页联想")');
        await visible('.ep-links-page:has-text("第 1 页")');
        assert.equal(await options.count(),24);
      }
      assert.deepEqual(issues,[]);
      console.log('PASS experience graph — original, directed relationship, real receipt, review and filtering at',width);
    }catch(e){
      if(shots)await page.screenshot({path:join(shots,'failure-'+width+'.png')}).catch(()=>{});
      console.error(issues);throw e;
    }finally{await ctx.close();}
  }
}finally{
  await browser?.close();await web?.stop();await rm(temp,{recursive:true,force:true});
}

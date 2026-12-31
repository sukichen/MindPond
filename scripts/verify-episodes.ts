/** Regression tests run on disposable real databases. No remote models,
 * user sessions or judged QA labels are involved. */
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import type {Database} from 'sqlite';
import {GraphMemory,type SaveOptions} from '../src/core/graph-memory.js';
import {withRecallOrigin} from '../src/core/usage-context.js';
import {organizationTask} from '../src/core/organization-policy.js';
import {organizationPlanSchema} from '../src/core/host-contract.js';
import {createOwnerMemoryServer} from '../src/role-memory-service.js';
import {MindPond,type EpisodeCommand,type Situation} from '../src/index.js';
import {adjusted,contextRank,tokens} from '../src/core/episodes/model.js';
import {selectSupplement} from '../src/core/conversation-supplement.js';
import {roleRuntimeId} from '../src/core/roles.js';
import {approveRole,type ApprovedRole} from './helpers/role-fixture.js';
import {toolJson} from './helpers/tool-json.js';

process.env.EMBEDDING_ZH_ENABLED='false';
process.env.MINDPOND_EMBEDDING_MODE='text';
process.env.MINDPOND_SEMANTIC_BUILD='off';
delete process.env.MINDPOND_USAGE_CONTEXT;
const admin={v:1 as const,principal:'human',operator:true,issuedAt:0,expiresAt:Number.MAX_SAFE_INTEGER};
const dir=await mkdtemp(join(tmpdir(),'mindpond-episodes-'));
const m={spaceId:'workshop',memoryType:'fact'};
type Pin={nodeId:string;updatedAt:number;membershipId:string};
type Episode={id:string;revision:number};
const bytes=(results:unknown[])=>Buffer.byteLength(JSON.stringify({results}));
const purpose=(value:string):Situation=>[{key:'purpose',value}];
const matches=(ids:string[],wanted:string[])=>assert.deepEqual([...ids].sort(),[...wanted].sort());
const session=<T>(id:string,call:()=>T)=>withRecallOrigin({chat:{source:'codex',id},fence:'tests'},call);

type Options=Pick<NonNullable<ConstructorParameters<typeof GraphMemory>[1]>,'retrieval'|'retrievalDependencies'>;
class Fixture {
  now=Date.now();
  readonly g:GraphMemory;
  constructor(name:string,options:Options={}){
    this.g=new GraphMemory('.',{...options,dbPath:join(dir,name+'.db'),clock:()=>this.now});
  }
  get db(){return (this.g as any).db as Database;}
  manage<T extends EpisodeCommand>(input:T){
    return this.g.manageEpisodes(input,admin);
  }
  async enable(enabled=true,hops=1,capture=false,halfLifeDays=0){
    const {settings}=await this.manage({action:'status'});
    return this.manage({action:'configure',expected:settings.revision,enabled,hops,capture,halfLifeDays});
  }
  async pin(id:string,spaceId?:string):Promise<Pin>{
    const n=await this.g.getNodeById(id,{trackAccess:false});assert(n);
    const mm=(await this.g.getMemberships(id,{activeOnly:true})).find(x=>!spaceId||spaceId===x.spaceId);assert(mm);
    return {nodeId:id,membershipId:mm.id,updatedAt:n.updatedAt};
  }
  async save(content:string,opts:SaveOptions={}){
    const r=await this.g.saveMemory(content,{memberships:[m],...opts});
    return this.pin(r.id,opts.memberships?.[0]?.spaceId??m.spaceId);
  }
  record(key:string,cue:string,members:Pin[],conditions?:Situation){
    return this.manage({action:'record',key,reason:'An explicit reminder.',cues:[cue],members,conditions});
  }
  connect(from:Episode,to:Episode,reason:string,conditions?:Situation){
    return this.manage({action:'link',from:from.id,to:to.id,fromVersion:from.revision,toVersion:to.revision,
      prior:.6,reason,conditions});
  }
  async ids(query:string,more={}){
    return (await this.g.search({query,...more})).map(h=>h.node.id);
  }
}

// Keep the fast pass focused on failure-prone boundaries. The default run
// always includes every fixture, including the independent SDK checks below.
const riskOnly=process.argv.slice(2).includes('--risk');
const fragile=new Set(['defaults','upgrade','legacy','auto-competition','situated-routing','competing-cautions','converging-paths','condition-shortlist','routes','path-cautions','context-and-budget','evidence-revisions',
  'work-and-receipts','session-witnesses','graph-window','shared-budget','semantic-cues','native-mcp']);
async function run(name:string,test:(f:Fixture)=>Promise<void>,options:Options={}){
  if(riskOnly&&!fragile.has(name))return;
  const f=new Fixture(name,options);
  try{
    await f.g.init();
    await test(f);
    assert.deepEqual(await f.db.all('PRAGMA foreign_key_check'),[]);
    assert.equal((await f.db.get('PRAGMA quick_check')).quick_check,'ok');
    console.log('PASS episodes — '+name);
  }finally{await f.g.close();}
}

try{
  assert.equal(contextRank(.5),.5);
  for(let n=1;n<=12;n++){
    assert(contextRank(.5,n)>contextRank(.5,n-1)&&contextRank(.5,n)<1);
    assert.equal(contextRank(0,n),0);
  }
  assert.deepEqual(tokens('ＣＡＦÉ'),tokens('cafe\u0301'));
  assert(tokens('紫色苔藓').has('苔藓'));
  assert(adjusted(.5,[{vote:1,created_at:0}],10,864000000)<adjusted(.5,[{vote:1,created_at:0}],0,864000000));
  assert.equal(adjusted(.5,[],10,0),.5);

  await run('defaults',async f=>{
    const {g}=f;
    const cfg=(await f.manage({action:'status'})).settings;
    assert.deepEqual(cfg,{enabled:true,capture:false,semantic:false,hops:1,halfLifeDays:0,revision:1});
    const a=await f.save('Calibrate the monitor.'),b=await f.save('Read the neutral patch first.');
    await g.upsertAssociation(a.membershipId,b.membershipId,m.spaceId,m.memoryType,.75,
      {context:'月桂色板',reason:'A shared calibration reference.'});
    matches(await f.ids('月桂色板'),[a.nodeId,b.nodeId]);
    assert.deepEqual(await f.ids('月桂色板',{episodes:false}),[]);
    assert.deepEqual(await f.ids('月桂色板',{domains:[]}),[]);
    const on=await f.manage({action:'status'});
    assert.equal(on.counts.active,1);
    assert.equal(on.cueIndex.indexed,0);
    const off=await f.enable(false,2,false,31);
    await g.close();await g.init();
    assert.deepEqual((await f.manage({action:'status'})).settings,off.settings);
    assert.deepEqual(await f.ids('月桂色板'),[]);
    const purge=await f.manage({action:'purge',expected:off.settings.revision,confirmed:true});
    await g.close();await g.init();
    const after=await f.manage({action:'status'});
    assert.deepEqual(after.settings,purge.settings);
    assert.equal(after.counts.total+after.counts.queued,0);
    await f.enable();
    matches(await f.ids('月桂色板'),[a.nodeId,b.nodeId]);
  });

  await run('upgrade',async f=>{
    const {g}=f;
    // Simulate 06 with the untouched default. Every explicit settings save
    // (even when turning it off again) advances revision past 1.
    await f.db.run('UPDATE episode_settings SET enabled=0,revision=1');
    const a=await f.save('Daily observations.'),b=await f.save('Check the calibration chart.');
    await g.upsertAssociation(a.membershipId,b.membershipId,m.spaceId,m.memoryType,.7,
      {context:'窗台风铃',reason:'They describe one observation.'});
    const queued=async()=>Number((await f.db.get('SELECT COUNT(*) n FROM episode_projection_queue')).n);
    assert.equal(await queued(),0);
    await g.close();await g.init();
    assert.equal(await queued(),1,'old associations must be recoverable before any settings visit');
    const screen={action:'graph',view:{kind:'browse'},window:[a,b].map(({nodeId:id,updatedAt})=>({id,updatedAt}))} as const;
    const initial=await f.manage(screen);
    assert.deepEqual(initial.points.map(p=>p.cues),[['窗台风铃']],'opening the graph first also resolves the existing evidence');
    assert.equal(await queued(),0);
    assert.deepEqual((await f.manage(screen)).points,initial.points);
    assert.equal((await f.db.get('SELECT count(*) n FROM memory_recalls')).n,0);
    matches(await f.ids('窗台风铃'),[a.nodeId,b.nodeId]);
    const migrated=await f.manage({action:'status'});
    assert.deepEqual(migrated.settings,{enabled:true,semantic:false,capture:false,hops:1,halfLifeDays:0,revision:2});
    await assert.rejects(f.manage({action:'configure',enabled:false,hops:1,capture:false,halfLifeDays:0,expected:1}));
    await g.close();await g.init();
    assert.equal(await queued(),0,'reopening must not scan or requeue all evidence');
    assert.deepEqual((await f.manage({action:'status'})).settings,migrated.settings);
    // Pre-episode databases have the original evidence but no settings row.
    await f.db.exec('DELETE FROM memory_episodes; DELETE FROM episode_settings;');
    await g.close();await g.init();
    assert.equal(await queued(),1);
    matches(await f.ids('窗台风铃'),[a.nodeId,b.nodeId]);
  });

  await run('legacy',async f=>{
    const {g}=f;
    await f.enable(false);
    const a=await f.save('网关排障手册记录了值班检查流程。');
    const b=await f.save('代理清单要求核对上游地址和监听端口。');
    const c=await f.save('证书清单要求核对签发链与站点名称。');
    const add=(target:Pin,context:string,reason:string)=>g.upsertAssociation(a.membershipId,target.membershipId,
      m.spaceId,m.memoryType,.8,{context,reason});
    await add(b,'切流后','白屏时查了这两份资料。');
    await add(b,'续期后','反复登录时查了这两份资料。');
    const edge=await add(c,'续期后','白屏时查了这两份资料。');
    const query='续期后 白屏';
    const baseline=await g.taskBrief('网关排障手册',{...m,view:'full'});
    assert(baseline.results.length);
    assert.deepEqual(await f.ids(query,m),[]);
    assert.equal((await f.manage({action:'status'})).settings.enabled,false);
    await assert.rejects(g.manageEpisodes({action:'status'},{...admin,operator:false}));
    await assert.rejects(g.manageEpisodes({action:'status'},{...admin,expiresAt:0}));
    await assert.rejects(f.manage({action:'record',key:'x',cues:['cue'],reason:'yes',members:[a]}));
    assert.equal((await f.enable()).counts.active,3);
    const actual=await g.taskBrief('网关排障手册',{...m,view:'full'});
    assert.deepEqual(actual.results,baseline.results);
    assert(actual.supplementAvailable);
    const hit=await g.taskBrief(query,{...m,maxDepth:0});
    matches(hit.results.map(h=>h.id),[a.nodeId,c.nodeId]);
    assert(hit.results.every(h=>h.episodeUse==='reference'));
    const revisit=await g.expandRecall({recallId:hit.recallId,supplement:'episode'});
    assert(!revisit.results.some(r=>r.id===b.nodeId),'a shared original must not rejoin two different occurrences on follow-up');
    assert.deepEqual(await f.ids(query,{...m,episodes:false}),[]);
    assert.deepEqual(await f.ids(query,{...m,domains:[]}),[]);
    assert.deepEqual(await f.ids(query,{...m,tags:['different']}),[]);
    assert.deepEqual(await f.ids(query,{...m,memoryType:'other'}),[]);
    assert.deepEqual(await f.ids(query,{...m,limit:1}),[]);
    await g.close();await g.init();
    matches(await f.ids(query,m),[a.nodeId,c.nodeId]);
    const located=(await f.manage({action:'list',nodeId:c.nodeId})).items[0];
    await f.manage({action:'review',id:located.id,expected:located.revision,decision:'forget'});
    assert.equal((await f.manage({action:'list',nodeId:c.nodeId})).items.length,0);
    await f.enable(false);await f.enable();
    assert.equal((await f.manage({action:'list',nodeId:c.nodeId})).items.length,0,'a forgotten occurrence stays forgotten');
    await g.reviewAssociationEvidence(edge.id,edge.evidence![0].id,'retire','No longer applicable.');
    await g.reviewAssociationEvidence(edge.id,edge.evidence![0].id,'confirm','Independently rechecked the new evidence.');
    matches(await f.ids(query,m),[a.nodeId,c.nodeId]);
    await g.reviewAssociationEvidence(edge.id,edge.evidence![0].id,'retire','Finished.');
    assert(!(await f.ids(query,m)).includes(c.nodeId));
  });

  // Frozen, arbitrary trigger. The task may change without rewriting the
  // originals. A broad route has a higher prior than the context-specific one.
  await run('graph-window',async f=>{
    const a=await f.save('Original procedure.'),b=await f.save('Original exception.',{
      memberships:[{spaceId:'warehouse',memoryType:'rule'},m]});
    const win=[a,b].map(({nodeId:id,updatedAt})=>({id,updatedAt}));
    const show={action:'graph',window:win,view:{kind:'browse'}} as const;
    const source=await f.record('source','早班',[a]);
    const target=await f.manage({action:'record',key:'destination',cues:['关门'],reason:'Keep the gate clear.',
      kind:'exception',conditions:purpose('搬运'),members:[a,{...b,role:'counterexample'}],expiresAt:f.now+1000});
    const link=await f.connect(source,target,'One-way only.',purpose('搬运'));
    const before=await f.db.get('SELECT total_changes() n');
    const displayed=await f.manage(show);
    assert.deepEqual(displayed.roots,[target.id,source.id]);
    assert.deepEqual(displayed.links.map(e=>[e.id,e.src,e.dst,e.prior]),[[link.id,source.id,target.id,.6]]);
    assert.deepEqual(displayed.links[0].conditions,purpose('搬运'));
    assert(!('currentWeight' in displayed.links[0]),'no scenario is assumed when browsing');
    assert.equal(displayed.points[0].members[1].role,'counterexample');
    assert(!JSON.stringify(displayed).includes('Original'));
    assert.deepEqual(await f.db.get('SELECT total_changes() n'),before,'graph is a read, not recall or maintenance');
    await assert.rejects(f.g.manageEpisodes(show,{...admin,operator:false}));
    await assert.rejects(f.manage({...show,window:[...win,win[0]]}));
    await assert.rejects(f.manage({...show,window:Array(2001).fill(win[0])}));
    for(const cut of [{window:win.slice(0,1)},{window:[win[0],{...win[1],updatedAt:b.updatedAt+1}]},
      {memoryType:'fact'},{spaceId:'workshop'}]){
      const partial=await f.manage({...show,...cut});
      assert.deepEqual(partial.roots,[source.id]);
      assert.deepEqual(partial.links,[]);
      assert(!JSON.stringify(partial).includes('关门'),'all pins must be in the graph at the reviewed placement');
    }
    assert.deepEqual((await f.manage({...show,view:{kind:'browse',nodeId:b.nodeId}})).roots,[target.id]);
    assert.equal((await f.manage({...show,view:{kind:'point',id:source.id}})).points.length,2);
    const point={...show,window:win.slice(0,1),view:{kind:'point',id:target.id,locate:'memories'}} as const;
    const located=await f.manage(point);
    assert.deepEqual(located.roots,[target.id]);
    assert.deepEqual(located.located?.map(x=>x.id),[b.nodeId]);
    assert.equal(located.links[0].id,link.id);
    assert.deepEqual((await f.manage({...point,spaceId:'warehouse'})).points,[]);
    assert.deepEqual((await f.manage({...point,memoryType:'fact'})).points,[]);
    assert.deepEqual((await f.manage({...point,window:[{...win[0],updatedAt:a.updatedAt+1}]})).points,[]);
    assert.deepEqual((await f.manage({...point,view:{...point.view,id:source.id}})).links,[],
      'locating a point must not widen neighbors');
    await assert.rejects(f.g.manageEpisodes({...show,view:{kind:'browse',locate:'memories'}} as any,admin));
    f.now+=1001;
    assert.deepEqual((await f.manage(show)).roots,[source.id]);
    assert.equal((await f.manage(point)).located,undefined,'no titles of expired experiences');
    for(let i=0;i<15;i++)await f.record('page-'+i,'shift %_'+i,[a]);
    const page={...show,view:{kind:'browse',query:'%_'} as const};
    const x=await f.manage(page);assert(x.before);
    const y=await f.manage({...page,view:{...page.view,before:x.before}});
    assert.equal(y.before,null);assert.equal(new Set([...x.roots,...y.roots]).size,15);
    const high={...show,view:{kind:'point',id:source.id}} as const;
    const links=[];
    for(let i=0;i<29;i++){
      const other=await f.record('branch-'+i,'same cue',[b],purpose('搬运'));
      links.push((await f.connect(source,other,'branch '+i)).id);
    }
    const first=await f.manage(high);
    assert.equal(first.links.length,24);assert(first.afterLink&&first.limited);
    // All creation times tie. A newer link arriving after page 1 must
    // neither shift the cursor nor duplicate a previously returned row.
    await f.connect(source,await f.record('later','later',[b],purpose('搬运')),'new link');
    const rest=await f.manage({...high,view:{...high.view,afterLink:first.afterLink}});
    assert.equal(rest.afterLink,undefined);assert(!rest.limited);
    assert.equal(rest.links.length,5);
    assert.deepEqual([...first.links,...rest.links].map(l=>l.id).sort(),links.sort());
    await assert.rejects(f.manage({...high,view:{...high.view,afterLink:{at:1,seq:-1}}}));
    await f.enable(false);
    assert.deepEqual(await f.manage(show),{enabled:false,hops:1,roots:[],points:[],links:[],limited:false,before:null});
  });

  await run('situated-routing',async f=>{
    const {g}=f;
    await f.enable(true,2);
    const [a,b,c,d,e]=await Promise.all(['Opening log.','General handbook.','Local checklist.',
      'Temporary exception.','Unrelated original.'].map(t=>f.save(t)));
    const query='银窗轻响';
    const goal=purpose('清点');
    const room={key:'room',value:'A "北" / 3'},limit={key:'constraint',value:'不搬动'};
    const situation=[room,limit,...goal];
    const start=await f.record('ring',query,[a]);
    const general=await f.record('general','普通材料',[b]);
    const local=await f.record('local','本区材料',[c],[room,limit]);
    const extra=await f.manage({action:'record',key:'except',cues:['附记'],members:[{...d,role:'counterexample'}],
      conditions:[room],reason:'Check the exception.'});
    const unrelated=await f.record('other',limit.value,[e]);
    const connect=(from:Episode,to:Episode,prior:number,conditions:Situation)=>f.manage({
      action:'link',from:from.id,to:to.id,fromVersion:from.revision,toVersion:to.revision,conditions,prior,
      reason:'Consult only under the reviewed conditions.'});
    await connect(start,general,.6,goal);
    const route=await connect(start,local,.55,[...goal,room]);
    await connect(local,extra,1,[...goal,limit]);
    await connect(start,unrelated,1,[limit]); // A constraint alone cannot trigger this route.
    const ids=(situation:Situation,options={})=>f.ids(query,{situation,...options});
    assert.deepEqual(await f.ids(query),[a.nodeId]);
    assert.deepEqual(await ids([room,limit]),[a.nodeId]);
    assert.deepEqual(await ids([...goal,limit]),[a.nodeId,b.nodeId]);
    assert.deepEqual(await ids([...goal,room]),[a.nodeId,b.nodeId]);
    assert.deepEqual(await ids([room,{...limit,value:'随意'},...goal]),[a.nodeId,b.nodeId]);
    assert.deepEqual(await ids([room,limit,...purpose('其他')]),[a.nodeId]);
    assert.deepEqual(await ids(situation,{minScore:.29}),[a.nodeId,b.nodeId],'use unboosted scores for admission');
    assert.deepEqual(await ids(situation,{maxDepth:0}),[a.nodeId]);
    const expected=[a.nodeId,c.nodeId,b.nodeId,d.nodeId];
    assert.deepEqual(await ids(situation),expected);
    assert.deepEqual(await ids([...situation,{key:'extra',value:limit.value}]),expected);
    assert.deepEqual(await ids(situation,{episodes:false}),[]);
    assert.deepEqual(await ids(situation,{domains:[]}),[]);
    const inspect=(recallId:string)=>f.manage({action:'receipt',recallId});
    const search={query,situation,hostId:'example',runId:'unit-1'};
    const first=await g.recall({...search,limit:1});
    assert(first.nextCursor);
    const page=await g.recall({...search,limit:1,situation:[...situation].reverse(),cursor:first.nextCursor});
    assert.equal(page.results[0].node.id,c.nodeId);
    await assert.rejects(g.recall({...search,situation:goal,limit:1,cursor:first.nextCursor}),/changed/);
    const more=await g.expandRecall({recallId:first.recallId,supplement:'auto',contextBudgetBytes:512});
    assert.deepEqual(more.results.map(r=>r.id),[c.nodeId],'auto preserves contextual ordering');
    assert(more.recallId);
    const details=await inspect(more.recallId);
    assert.equal(details.paths[0].route.matchedConditions,3);
    assert.equal(details.paths[0].weight,.55,'ranking never writes to the prior');
    assert.equal(details.paths[0].route.strength,.275);
    const via=await g.recall(search);
    const final=(await inspect(via.recallId)).paths.find(p=>p.nodeId===d.nodeId)!;
    assert.equal(final.route.matchedConditions,3,'a key contributes once across all hops');
    assert.equal(final.route.strength,.1375,'the bonus does not compound');
    assert.equal(final.route.role,'counterexample');
    const window=[a,b,c,d,e].map(({nodeId:id,updatedAt})=>({id,updatedAt}));
    const trace=(nodes=window)=>f.manage({action:'graph',window:nodes,view:{kind:'trace',recallId:via.recallId,nodeId:d.nodeId}});
    const graph=await trace();
    assert.deepEqual(graph.roots,[start.id,local.id,extra.id]);
    assert.deepEqual(graph.links.map(l=>l.currentWeight),[.55,1]);
    assert.equal(graph.trace?.strength,.1375);assert.equal(graph.trace?.matchedConditions,3);
    assert.deepEqual((await trace(window.slice(1))).points,[],'do not bridge an absent hop');
    const locate=()=>f.manage({action:'graph',window:[],view:{kind:'trace',recallId:via.recallId,nodeId:d.nodeId,locate:'memories'}});
    const old=await locate();
    assert.deepEqual(old.roots,graph.roots);
    assert.deepEqual(new Set(old.located?.map(n=>n.id)),new Set(graph.points.flatMap(p=>p.members.map(m=>m.nodeId))));
    assert(old.located?.every(n=>n.title.length<=52&&!('content' in n)));
    assert.deepEqual((await f.manage({action:'graph',window,view:{kind:'trace',recallId:via.recallId,nodeId:'constructor'}})).points,[]);
    const feedback=await f.manage({action:'rate',recallId:via.recallId,nodeId:c.nodeId,vote:'harmed',confirmed:true});
    const changed=await trace();
    assert.equal(changed.links[0].prior,.55);assert.equal(changed.links[0].currentWeight,1.1/3);
    assert.equal(changed.trace?.strength,.1375,'a later decision does not rewrite a past route');
    assert.deepEqual((await g.recall(search)).results.map(h=>h.node.id),[a.nodeId,b.nodeId,c.nodeId,d.nodeId]);
    await f.manage({action:'withdraw',voteId:feedback.id});
    assert.deepEqual((await g.recall(search)).results.map(h=>h.node.id),expected);
    await f.manage({action:'reviewLink',id:route.id,expected:route.revision,decision:'retire'});
    assert.deepEqual((await trace()).points,[]);
    assert.equal((await locate()).located,undefined);
    assert.deepEqual(await ids(situation),[a.nodeId,b.nodeId]);
    assert(!(await inspect(more.recallId)).paths[0].valid);
  });

  await run('auto-competition',async f=>{
    const {g}=f,query='Indigo switchboard',situation=purpose('replace');
    const ordinary=await Promise.all(['first','second'].map(t=>f.save(query+' '+t)));
    const first=await g.recall({query,limit:1});
    const start=ordinary.find(m=>m.nodeId===first.results[0].node.id)!;
    const tail=ordinary.find(m=>m.nodeId!==start.nodeId)!;
    const a=await f.record('start','Desk clerk',[start]);
    const note=await f.save('Read the spare parts inventory. '+'余'.repeat(90));
    const stop=await f.save('Stop if the enclosure is hot. '+'警'.repeat(90));
    const b=await f.manage({action:'record',key:'safety',cues:['Hot surfaces'],kind:'rule',conditions:situation,
      reason:'Check both originals.',members:[note,{...stop,role:'exception'}]});
    const route=await f.connect(a,b,'During a replacement only.',situation);
    const open=async(situation?:Situation)=>{
      const page=await g.recall({query,limit:1,situation});
      assert.deepEqual(page.results.map(r=>r.node.id),[start.nodeId],'first read unchanged');
      return page.recallId;
    };
    const read=(recallId:string,supplement:'auto'|'next'|'episode'='auto',contextBudgetBytes=2048)=>
      g.expandRecall({recallId,supplement,contextBudgetBytes});
    assert.deepEqual((await read(await open(situation),'next')).results.map(r=>r.id),[tail.nodeId]);
    assert.deepEqual((await read(await open())).results.map(r=>r.id),[tail.nodeId]);
    assert.deepEqual((await read(await open(purpose('inspect')))).results.map(r=>r.id),[tail.nodeId]);
    assert.deepEqual((await read(await open(situation),'auto',512)).results.map(r=>r.id),[tail.nodeId]);
    const explicit=await read(await open(situation),'episode');
    matches(explicit.results.map(r=>r.id),[note.nodeId,stop.nodeId]);
    const root=await open(situation);
    const more=await read(root);
    assert.deepEqual(more.results,explicit.results,'honor a matching condition over a repeated search cue');
    assert(more.results.every(r=>r.episodeUse==='check_exception'&&r.representation==='full'));
    assert.deepEqual((await read(root)).results.map(r=>r.id),[tail.nodeId],'ordinary result remains available');
    const revoked=await open(situation);
    await f.manage({action:'reviewLink',id:route.id,expected:route.revision,decision:'retire'});
    assert.deepEqual((await read(revoked)).results.map(r=>r.id),[tail.nodeId]);

    // A different ordinary result supplies a *missing* search term. A matched
    // condition by itself must not override that extra evidence.
    const phrase='Almond console workshop';
    const head=await f.save(phrase);
    const rest=await f.save('Almond wren');
    const parent=await f.record('control','old register',[head]);
    await f.connect(parent,b,'During a replacement only.',situation);
    const lookup=async()=>g.recall({query:phrase+' wren',situation,minScore:0,limit:1});
    const partial=await lookup();
    assert.equal(partial.results[0].node.id,head.nodeId);
    assert.deepEqual((await read((await lookup()).recallId,'episode')).results,explicit.results);
    assert.deepEqual((await read(partial.recallId)).results.map(r=>r.id),[rest.nodeId]);
  });

  await run('competing-cautions',async f=>{
    await f.enable(true,2);
    const [a,b,c,d,e]=await Promise.all(['A ledger.','A reminder.','A procedure.','An exception.','A second step.'].map(t=>f.save(t)));
    const q='紫色胸针',goal=purpose('移交'),room={key:'area',value:'北门'},situation=[...goal,room];
    const start=await f.record('start',q,[a]);
    const same=await f.record('same','对照',[b]);
    const short=await f.record('short','卡片',[c]);
    const full=await f.manage({action:'record',key:'full',cues:['须知'],members:[c,{...d,role:'exception'}],reason:'Read together.'});
    const tail=await f.record('tail','后续',[e]);
    const link=(target:Episode,prior:number,conditions:Situation,relation:'recall'|'exception'='recall')=>
      f.manage({action:'link',from:start.id,to:target.id,fromVersion:start.revision,toVersion:target.revision,
        prior,conditions,relation,reason:'Check the notes.'});
    const caution=await link(same,.6,goal,'exception');
    const focused=await link(same,.58,situation);
    await link(full,.6,goal);
    await link(short,.58,situation);
    await f.connect(same,tail,'Read the next step.',goal);
    const first=await f.g.recall({query:q,situation});
    const expect=(id:string)=>first.results.find(h=>h.node.id===id)?.episodeUse;
    for(const member of [b,c,d,e])assert.equal(expect(member.nodeId),'check_exception');
    const view=await f.manage({action:'receipt',recallId:first.recallId});
    assert.deepEqual(view.paths.find(p=>p.nodeId===b.nodeId)!.route.links,[caution.id]);
    const partial=await f.g.taskBrief(q,{situation,limit:1});
    const extra=await f.g.expandRecall({recallId:partial.recallId,supplement:'episode',maxGroups:4});
    matches(extra.results.map(h=>h.id),[b,c,d,e].map(p=>p.nodeId));
    assert(extra.results.every(r=>r.episodeUse==='check_exception'));
    await f.manage({action:'reviewLink',id:caution.id,expected:caution.revision,decision:'retire'});
    const later=await f.g.recall({query:q,situation});
    const update=await f.manage({action:'receipt',recallId:later.recallId});
    assert.deepEqual(update.paths.find(p=>p.nodeId===b.nodeId)!.route.links,[focused.id]);
    assert.equal(later.results.find(h=>h.node.id===b.nodeId)?.episodeUse,'reference');
    assert.equal(later.results.find(h=>h.node.id===e.nodeId)?.episodeUse,'reference');
  });

  await run('converging-paths',async f=>{
    // With equal raw scores, a narrower single hit used to hide the
    // second member of the same original's rule + exception occurrence.
    await f.enable(true,2);
    const [a,b,c,d,e]=await Promise.all(['Ledger.','Footnote.','Source index.','Usual rule.','Except holidays.'].map(t=>f.save(t)));
    const goal=purpose('复核'),situation=[...goal,{key:'unit',value:'二组'}];
    const shared='旧城铜锣';
    await f.record('one',shared,[d],situation);
    await f.manage({action:'record',key:'together',cues:[shared],members:[d,{...e,role:'exception'}],reason:'Keep both.'});
    const same=await f.g.search({query:shared,situation});
    matches(same.map(h=>h.node.id),[d.nodeId,e.nodeId]);
    assert(same.every(h=>h.episodeUse==='check_exception'));
    assert.deepEqual(await f.ids(shared,{situation,limit:1}),[],'a short budget cannot split an exception');

    const query='绒布签条';
    const first=await f.record('start',query,[a]);
    const middle=await f.record('mid','封面',[b]);
    const last=await f.record('end','目录',[c]);
    const general=await f.connect(first,middle,'Same point.',goal);
    const local=await f.manage({action:'link',from:first.id,to:middle.id,fromVersion:first.revision,toVersion:middle.revision,
      reason:'Same point.',conditions:situation,prior:.58});
    const tail=await f.connect(middle,last,'Read the index.',goal);
    // The locally preferred path scores .29 vs .30 and would stop at .087
    // vs .09. Keep both actual routes internally, deliver the original once.
    for(const minScore of [.089,.08]){
      const page=await f.g.recall({query,situation,minScore});
      assert.deepEqual(page.results.map(h=>h.node.id),[a.nodeId,b.nodeId,c.nodeId]);
      const proof=await f.manage({action:'receipt',recallId:page.recallId});
      const path=(id:string)=>proof.paths.find(p=>p.nodeId===id)!.route;
      assert.deepEqual(path(b.nodeId).links,[local.id]);
      assert.deepEqual(path(c.nodeId).links,[minScore>.087?general.id:local.id,tail.id]);
      assert.equal(path(c.nodeId).matchedConditions,minScore>.087?1:2);
      assert(proof.paths.every(p=>p.valid));
    }
    assert.deepEqual(await f.ids(query,{situation,minScore:.091}),[a.nodeId,b.nodeId]);
    const partial=await f.g.taskBrief(query,{situation,minScore:.089,limit:2});
    const extra=await f.g.expandRecall({recallId:partial.recallId,supplement:'episode'});
    assert.deepEqual(extra.results.map(r=>r.id),[c.nodeId]);
    const proof=await f.manage({action:'receipt',recallId:extra.recallId!});
    assert.deepEqual(proof.paths[0].route.links,[general.id,tail.id]);
  });

  await run('condition-shortlist',async f=>{
    await f.enable();
    const a=await f.save('Spare reel.'),b=await f.save('Correct spindle.');
    const q='旋钮四响',goal=purpose('复位'),known={key:'line',value:'east'};
    const source=await f.record('active',q,[a],[known]);
    const target=await f.record('spindle','夹具',[b]);
    await f.connect(source,target,'Reset.',goal);
    // More recent cues and higher-prior links in other environments must
    // not consume the eligible cue and link windows (96 and 512).
    for(let i=0;i<97;i++)await f.record('branch'+i,q,[b],[{...known,value:'elsewhere'+i}]);
    for(let i=0;i<513;i++)await f.manage({action:'link',from:source.id,to:target.id,
      fromVersion:source.revision,toVersion:target.revision,prior:1,reason:'Reset.',
      conditions:[...goal,{...known,value:'elsewhere'+i}]});
    assert.deepEqual(await f.ids(q,{situation:[known,...goal]}),[a.nodeId,b.nodeId]);
    assert.deepEqual(await f.ids(q,{situation:goal}),[]);
  });

  await run('routes',async f=>{
    const {g}=f;
    const a=await f.save('Appendix alpha.'),b=await f.save('Second volume.'),c=await f.save('Third volume.');
    const d=await f.save('Final version.');
    await f.enable(true,2);
    const q='雾港铃声';
    const root=await f.record('night',q,[a]);
    const music=await f.record('notes','沙滩晚会',[b]);
    const log=await f.record('log','值班交接',[c]);
    const check=await f.record('finish','核对单',[d]);
    assert.equal((await f.record('night',q,[a])).id,root.id);
    await assert.rejects(f.record('night','另一件事',[a]));
    await assert.rejects(f.connect(root,root,'loop'));
    const elsewhere=await f.save('A different archive.',{domain:{kind:'personal',id:'other'}});
    await f.record('not-here','沙滩晚会',[elsewhere]);
    const choices=await f.manage({action:'list',linkFrom:root.id,query:'沙滩'});
    assert.deepEqual(choices.items.map(p=>p.id),[music.id]);
    assert((await f.manage({action:'list',linkFrom:root.id})).items.every(p=>p.id!==root.id));
    await f.connect(root,music,'听歌',purpose('听歌'));
    const l1=await f.connect(root,log,'验证');
    await f.connect(log,check,'验证');
    await f.connect(check,root,'验证');
    matches(await f.ids(q,{situation:purpose('听歌')}),[a.nodeId,b.nodeId]);
    matches(await f.ids(q,{situation:purpose('验证'),maxDepth:0}),[a.nodeId]);
    matches(await f.ids(q,{situation:purpose('验证'),maxDepth:1}),[a.nodeId,c.nodeId]);
    const query={query:q,situation:purpose('验证'),hostId:'reader',runId:'task-1'};
    const receipt=await g.recall(query);
    assert.deepEqual(receipt.results.map(h=>h.depth),[0,1,2]);
    const view=async(recallId:string)=>f.manage({action:'receipt',recallId});
    assert.deepEqual((await view(receipt.recallId)).paths.map(p=>p.nodeId),receipt.results.map(h=>h.node.id));
    const last=async(id:string)=>{const p=(await view(id)).paths.find(x=>x.nodeId===d.nodeId);assert(p);return p;};
    assert.equal((await last(receipt.recallId)).weight,.6);
    const assessed=async()=>((await g.manageUsage({action:'list',filter:'connections'},admin)) as {rows:{recallId:string}[]}).rows;
    assert.equal((await assessed()).length,0);
    await g.reportRecallFeedback({recallId:receipt.recallId,hostId:'reader',runId:'task-1',
      decisions:[{memoryId:d.nodeId,disposition:'used',reason:'Checked the final copy'}]});
    assert.equal((await assessed())[0].recallId,receipt.recallId);
    const estimate=(await last(receipt.recallId)).estimate!;
    assert.equal(estimate.positive+estimate.negative,0);
    assert(estimate.helped>.6&&estimate.harmed<.6);
    assert.equal((await last(receipt.recallId)).route.links.length,2);
    const rate={action:'rate' as const,recallId:receipt.recallId,nodeId:d.nodeId,vote:'helped' as const,confirmed:true as const};
    const vote=await f.manage(rate);
    assert.equal((await f.manage(rate)).replayed,true);
    const retry=await g.recall(query);
    await assert.rejects(f.manage({...rate,recallId:retry.recallId}));
    assert.equal((await last(retry.recallId)).weight,estimate.helped);
    assert.equal((await last(retry.recallId)).estimate,undefined,'no second vote on a retry');
    const path=(await view(retry.recallId)).paths.find(x=>x.nodeId===c.nodeId)!;
    assert.equal(path.weight,.6,'credit belongs to the last edge only');
    assert.equal(path.route.links[0],l1.id);
    const other=await g.recall({...query,situation:[...purpose('验证'),{key:'branch',value:'staging'}]});
    assert.equal((await last(other.recallId)).weight,.6,'context isolation');
    assert.equal((await f.manage({action:'withdraw',voteId:vote.id})).withdrawn,1);
    assert.equal((await last(receipt.recallId)).weight,.6);
    await f.manage({...rate,vote:'harmed'});
    assert.equal((await last(receipt.recallId)).weight,estimate.harmed);
    await f.manage({action:'reviewLink',id:l1.id,expected:l1.revision,decision:'retire'});
    assert.equal((await last(receipt.recallId)).valid,false);
    assert.equal((await f.manage({action:'status'})).counts.votes,0,'a revoked first hop invalidates its dependent votes');
    await assert.rejects(f.manage(rate));
    assert.deepEqual(await f.ids(q,{situation:purpose('验证')}),[a.nodeId]);
    assert.deepEqual(await f.ids('核对单',{situation:purpose('其他')}),[d.nodeId]);
  });

  await run('path-cautions',async f=>{
    await f.enable(true,2);
    const situation=purpose('复核');
    const a=await f.save('Start by checking the date.');
    const b=await f.save('Use the regular entrance.');
    const c=await f.save('On holidays the east gate is closed.');
    const d=await f.save('There is a second door behind the house.');
    const first=await f.manage({action:'record',key:'start',kind:'rule',cues:['鹿鸣所'],
      members:[a],reason:'Check the calendar.',conditions:situation});
    const middle=await f.manage({action:'record',key:'middle',kind:'rule',cues:['行程安排'],
      members:[b,{...c,role:'counterexample'}],reason:'Check the holiday exception.',conditions:situation});
    const last=await f.record('alternative','晚霞',[d]);
    await f.connect(first,middle,'Consult the itinerary.',situation);
    await f.connect(middle,last,'Review other entrances.',situation);
    for(const [query,depth] of [['行程安排',1],['鹿鸣所',2]] as const){
      const hits=await f.g.search({query,situation});
      const via=hits.find(h=>h.node.id===d.nodeId);
      assert(via&&via.depth===depth);
      assert.equal(via.episodeUse,'check_exception');
      assert(hits.filter(h=>h.node.id!==a.nodeId).every(h=>h.episodeUse==='check_exception'));
    }
    const firstBatch=await f.g.taskBrief('鹿鸣所',{situation,limit:3});
    assert.equal(firstBatch.results.length,3);
    const more=await f.g.expandRecall({recallId:firstBatch.recallId,supplement:'episode'});
    assert.deepEqual(more.results.map(r=>[r.id,r.episodeUse]),[[d.nodeId,'check_exception']]);
  });

  await run('context-and-budget',async f=>{
    const {g}=f;
    await f.enable(true,1,true);
    const a=await f.save('A tall archive. '+'甲'.repeat(160));
    const b=await f.save('Unusual circumstances. '+'乙'.repeat(160),{memberships:[{...m,memoryType:'notes'}]});
    const other=await f.save('Private.',{domain:{kind:'personal',id:'elsewhere'}});
    const key='铜锣旧闻';
    const create={action:'record' as const,key,cues:[key],reason:'Conditions and counterexample.',
      kind:'rule' as const,members:[a,{...b,role:'counterexample' as const}]};
    await assert.rejects(f.manage(create));
    await assert.rejects(f.record('mixed','wrong',[a,other]));
    await assert.rejects(f.record('secret','authorization: private-material',[a]));
    const situation=purpose('审议');
    await f.manage({...create,conditions:situation});
    assert.deepEqual(await f.ids(key),[]);
    assert.deepEqual(await f.ids(key,{situation,memoryType:'fact'}),[]);
    const first=await g.taskBrief(key,{situation,limit:1,view:'excerpts'});
    assert.equal(first.results.length,0);
    const input={recallId:first.recallId,supplement:'episode' as const,contextBudgetBytes:512};
    await assert.rejects(g.expandRecall(input,{domains:[]}));
    await assert.rejects(session('outside',()=>g.expandRecall(input)));
    const small=await g.expandRecall(input);
    assert.equal(small.results.length,0);
    assert(!small.recallId);
    const required=small.requiredBytes;assert(required&&required>512);
    const opened=await g.expandRecall({...input,contextBudgetBytes:required});
    assert.equal(opened.results.length,2);
    assert(opened.results.every(r=>r.representation==='full'&&r.episodeUse==='check_exception'));
    assert.equal(opened.contextBudget.used,bytes(opened.results));
    assert.equal(opened.contextBudget.used,required);
    assert(opened.recallId);
    assert.equal((await f.manage({action:'receipt',recallId:opened.recallId})).parent,first.recallId);
    assert.equal((await g.expandRecall({...input,contextBudgetBytes:required})).results.length,0);
    const compact=await g.taskBrief(key,{situation,view:'excerpts'});
    assert(compact.results.length===2&&compact.results.every(x=>!x.representation));
    const off=await g.taskBrief(key,{situation,episodes:false});
    assert(!off.supplementAvailable);
    await assert.rejects(g.expandRecall({...input,recallId:off.recallId}));
    process.env.MINDPOND_USAGE_CONTEXT='off';
    try{
      const hidden=await g.taskBrief(key,{situation});
      assert(!hidden.supplementAvailable);
      await assert.rejects(g.expandRecall(input));
      await assert.rejects(f.enable(true,1,true));
    }finally{delete process.env.MINDPOND_USAGE_CONTEXT;}
    const lone=await f.record('solo','羽衣湖畔',[other]);
    assert.deepEqual(await f.ids('羽衣湖畔'),[]);
    assert.deepEqual(await f.ids('羽衣湖畔',{domains:[{kind:'personal',id:'elsewhere'}]}),[other.nodeId]);
    await assert.rejects(f.manage({action:'review',decision:'retire',expected:lone.revision+1,id:lone.id}));
    await g.deleteNode(b.nodeId);
    assert.deepEqual(await f.ids(key,{situation}),[]);
    assert.equal((await f.manage({action:'list',nodeId:a.nodeId})).items.length,0);
    await f.enable(false);
    await assert.rejects(g.expandRecall(input));
    const settings=(await f.manage({action:'status'})).settings;
    const purged=await f.manage({action:'purge',expected:settings.revision,confirmed:true});
    assert.equal(purged.counts.total,0);assert.equal(purged.counts.reads,0);
    assert(await g.getNodeById(a.nodeId,{trackAccess:false}));
  });

  await run('evidence-revisions',async f=>{
    const {g}=f;
    await f.enable();
    const src={uri:'file:///fiction/manual',context:'stable',revision:'v1'};
    const material=await f.save('Carry the blue key.',{sourceRefs:[src]});
    const e=await f.record('stamped','羽毛画笔',[material]);
    await g.observeSource({...src,status:'present',expectedVersion:0});
    assert.deepEqual(await f.ids('羽毛画笔'),[material.nodeId]);
    await g.observeSource({...src,status:'present',revision:'v2',expectedVersion:1});
    assert.deepEqual(await f.ids('羽毛画笔'),[]);
    await g.observeSource({...src,status:'present',expectedVersion:2});
    assert.deepEqual(await f.ids('羽毛画笔'),[],'returning to an old source cannot silently revive votes');
    const stale=await f.manage({action:'detail',id:e.id});
    assert.equal(stale.point.state,'stale');
    const updated=await f.manage({action:'review',decision:'rebind',id:e.id,expected:stale.point.revision,
      members:[material],reason:'Reviewed the reverted revision.'});
    assert.notEqual(updated.id,e.id);
    assert.deepEqual(await f.ids('羽毛画笔'),[material.nodeId]);
    await g.updateNodeContent(material.nodeId,'Use a different key.');
    assert.deepEqual(await f.ids('羽毛画笔'),[]);
    const schedule=await f.save('Internal procedure.',{sourceRefs:[{...src,uri:src.uri+'/b',
      effectiveFrom:'2024-01-01',effectiveUntil:'2025-01-01'}]});
    const situation=purpose('检查');
    await f.manage({action:'record',key:'dated',cues:['流星导航'],kind:'skill',reason:'Approved operating procedure.',
      members:[schedule],conditions:situation});
    assert.deepEqual(await f.ids('流星导航',{situation,asOf:'2024-06-01'}),[schedule.nodeId]);
    assert.deepEqual(await f.ids('流星导航',{situation,asOf:'2025-01-01'}),[]);
    await f.manage({action:'record',key:'expires',cues:['石榴木架'],reason:'Short-term use.',members:[schedule],expiresAt:f.now+1});
    assert.deepEqual(await f.ids('石榴木架'),[schedule.nodeId]);
    f.now+=2;
    assert.deepEqual(await f.ids('石榴木架'),[]);
    const sessionId='private-night';
    const note=await f.save('Only this session.',{sessionId});
    const spot=await f.record('private','隐秘花园',[note]);
    assert.deepEqual(await f.ids('隐秘花园'),[]);
    const initial=await g.recall({query:'隐秘花园',sessionId});
    assert.equal(initial.results[0].node.id,note.nodeId);
    const input={recallId:initial.recallId,supplement:'auto' as const};
    await assert.rejects(g.expandRecall(input,{sessionId:'unrelated'}));
    await g.setSessionState(sessionId,'closed');
    await assert.rejects(g.expandRecall(input,{sessionId}));
    await assert.rejects(f.manage({action:'detail',id:spot.id}));
    assert.deepEqual(await f.ids('隐秘花园',{operatorAll:true}),[]);
    await g.purgeClosedSession(sessionId);
  });

  await run('curation',async f=>{
    const {g}=f;
    await f.enable();
    const a=await f.save('Reserve ledger. Counter A closes early.');
    const b=await f.save('Reserve ledger. Counter B opens late.');
    const c=await f.save('Separate reminder.');
    const job=await g.claimOrganizationJob({membershipIds:[a.membershipId,b.membershipId]});assert(job);
    assert(job.allowEpisodeSuggestions);
    const refs=organizationTask(job).planRefs!;
    const op={kind:'suggest_episode' as const,membershipIds:[refs.find(r=>r.membershipId===a.membershipId)!.ref,b.membershipId],
      use:'experience' as const,cues:['潮汐时刻'],reason:'Two counters were checked in sequence.',
      evidence:[{quote:'Counter A closes early.',role:'trigger' as const},{quote:'Counter B opens late.',role:'exception' as const}]};
    const plan=organizationPlanSchema.parse({operations:[op]});
    await assert.rejects(g.validateOrganizationPlan(job.id,{operations:[{...op,evidence:op.evidence.slice(1)}]}));
    await assert.rejects(g.validateOrganizationPlan(job.id,{operations:[{...op,evidence:[op.evidence[0],
      {...op.evidence[1],quote:'Invented quote.'}]}]}));
    await assert.rejects(g.validateOrganizationPlan(job.id,{operations:[{...op,use:'skill'}]}));
    await assert.rejects(g.validateOrganizationPlan(job.id,{operations:[{...op,membershipIds:[a.membershipId,c.membershipId]}]}));
    const dry=await g.validateOrganizationPlan(job.id,plan);
    assert(dry.valid);
    assert.equal((await f.manage({action:'list'})).items.length,0);
    const receipt=await g.commitOrganizationPlan(job.id,plan);
    assert.deepEqual(await g.commitOrganizationPlan(job.id,plan),receipt);
    const id=receipt.suggestedEpisodeIds![0];
    const data=await f.manage({action:'detail',id});
    assert.equal(data.point.state,'pending');assert.equal(data.members[0].quote,op.evidence[0].quote);
    assert.deepEqual(await f.ids('潮汐时刻'),[]);
    await f.manage({action:'review',decision:'approve',id,expected:data.point.revision});
    matches(await f.ids('潮汐时刻'),[a.nodeId,b.nodeId]);
    const alt=await f.record('second','秋风小路',[b]);
    const related=await f.record('third','另一件提醒',[c]);
    await f.connect(alt,related,'Prior counter issue.');
    const next=await g.claimOrganizationJob({membershipIds:[a.membershipId,b.membershipId]});assert(next);
    assert.equal(next.episodeHints?.length,2);
    const merge={operations:[{kind:'consolidate' as const,membershipIds:[a.membershipId,b.membershipId],
      content:'Reserve ledger. Counter A closes early. Counter B opens late.'}]};
    const changed=await g.commitOrganizationPlan(next.id,merge);
    const pending=(await f.manage({action:'list',state:'pending',nodeId:changed.createdMemoryIds[0]})).items;
    assert.equal(pending.length,2);
    const merged=pending.find(item=>item.cues[0]==='潮汐时刻')!;
    assert.equal((await f.manage({action:'detail',id:merged.id})).members[0].role,'exception');
    assert.deepEqual(await f.ids('潮汐时刻'),[]);
    for(const p of pending)await f.manage({action:'review',id:p.id,expected:p.revision,decision:'approve'});
    assert.deepEqual(await f.ids('潮汐时刻'),changed.createdMemoryIds);
    const link=(await f.manage({action:'detail',id:related.id})).links.find(l=>l.state==='pending');assert(link);
    assert.equal(link.votes,0);assert.equal(link.otherCue,'秋风小路');
    assert.equal((await g.taskBrief('潮汐时刻')).results[0].episodeUse,'check_exception');
    await f.manage({action:'reviewLink',id:link.id,expected:link.revision,decision:'approve'});
    const final=await g.claimOrganizationJob({membershipIds:[(await f.pin(changed.createdMemoryIds[0])).membershipId]});
    assert(final?.episodeHints?.length);
    const old=(await f.manage({action:'detail',id:pending[0].id})).point;
    await f.manage({action:'review',decision:'retire',id:old.id,expected:old.revision});
    await assert.rejects(g.commitOrganizationPlan(final.id,{operations:[]}));
    await g.releaseOrganizationJob(final.id);
  });

  await run('classification',async f=>{
    const {g}=f;
    await f.enable();
    const a=await f.save('Migrate a historical title.'),b=await f.save('Leave the other title in place.');
    await f.record('old-placement','圆窗小屋',[a]);
    const discard=organizationPlanSchema.parse({operations:[{kind:'discard',membershipIds:[a.membershipId],reason:'Check dependencies.'}]});
    const claim=()=>g.claimOrganizationJob({membershipIds:[a.membershipId,b.membershipId]});
    await f.enable(false);
    const off=await claim();assert(off);
    await assert.rejects(g.validateOrganizationPlan(off.id,discard),/经历引用/);
    await g.releaseOrganizationJob(off.id);
    await f.enable();
    const job=await claim();assert(job);
    await assert.rejects(g.validateOrganizationPlan(job.id,discard),/经历引用/);
    const migrate=organizationPlanSchema.parse({operations:[{kind:'reclassify',membershipIds:[a.membershipId],
      targetSpaceId:'memory',targetMemoryType:'practice',reason:'Use a common catalog.'}]});
    const {classification}=await g.validateOrganizationPlan(job.id,migrate);assert(classification?.reviewId);
    await g.commitOrganizationPlan(job.id,migrate,undefined,undefined,{reviewedImpact:classification.reviewId});
    const pending=(await f.manage({action:'list',state:'pending',nodeId:a.nodeId})).items;
    assert.equal(pending.length,1);
    const detail=await f.manage({action:'detail',id:pending[0].id});
    assert.equal(detail.members[0].spaceId,'memory');
    assert.equal(detail.members[0].memoryType,'practice');
    assert.deepEqual(await f.ids('圆窗小屋'),[]);
    await f.manage({action:'review',id:pending[0].id,expected:pending[0].revision,decision:'approve'});
    assert.deepEqual(await f.ids('圆窗小屋'),[a.nodeId]);
  });

  await run('session-witnesses',async f=>{
    const {g}=f;
    await f.enable(true,2,true);
    // Personal originals remain readable. The work cue, however, depends on
    // an explicitly attached logical session and follows its lifecycle.
    const a=await f.save('A checklist for archive exports.');
    const b=await f.save('A separate project description.');
    const sid='local-session-for-evidence';
    const set=(state:'active'|'closed')=>g.setSessionState(sid,state);
    await set('active');
    const situation=purpose('核验归档');
    const result=await g.recall({query:'archive exports',...m,situation,sessionId:sid,runId:'one'});
    assert(result.results.some(x=>x.node.id===a.nodeId));
    const cue='茶色玻璃瓶';
    const report={reportId:'example',task:cue,recallId:result.recallId,outcome:'completed' as const,runId:'one',
      observations:[{memoryId:a.nodeId,disposition:'used' as const,reason:'Protected local records.'}]};
    await g.reportMemoryUse(report);
    const list=async()=> (await f.manage({action:'list',receipt:result.recallId})).items;
    const [candidate]=await list();assert(candidate);
    const detail=()=>f.manage({action:'detail',id:candidate.id});
    const approve=()=>f.manage({action:'review',id:candidate.id,expected:candidate.revision,decision:'approve'});
    const evidence=()=>f.manage({action:'receipt',recallId:result.recallId});
    assert.equal((await evidence()).points.length,1);
    assert.deepEqual((await evidence()).situation,situation);
    await set('closed');
    assert.deepEqual(await list(),[],'pending cues cannot expose the closed session via personal originals');
    assert.deepEqual(await evidence(),{points:[],paths:[]});
    await assert.rejects(detail);await assert.rejects(approve);
    await set('active');
    await approve();
    const target=await f.record('desk','银杏小路',[b]);
    await f.connect((await detail()).point,target,'Check the current list.',situation);
    const other=()=>f.manage({action:'detail',id:target.id});
    assert.equal((await other()).links.length,1);
    const before=await g.recall({query:cue,situation,runId:'two'});
    const window=[a,b].map(({nodeId:id,updatedAt})=>({id,updatedAt}));
    const map=()=>f.manage({action:'graph',view:{kind:'browse'},window});
    const history=()=>f.manage({action:'graph',view:{kind:'trace',recallId:before.recallId,nodeId:a.nodeId},window});
    assert.equal((await map()).links.length,1);assert((await history()).trace);
    assert(before.results.some(x=>x.node.id===a.nodeId));
    assert((await f.manage({action:'receipt',recallId:before.recallId})).paths.length>0);
    await set('closed');
    assert.deepEqual(await list(),[]);await assert.rejects(detail);
    assert.deepEqual((await map()).roots,[target.id]);
    assert(!JSON.stringify(await map()).includes(cue));
    assert.deepEqual((await history()).points,[]);
    assert.equal((await other()).links.length,0);
    assert(!JSON.stringify(await other()).includes(cue));
    assert.deepEqual((await f.manage({action:'receipt',recallId:before.recallId})).paths,[]);
    assert.deepEqual(await f.ids(cue,{situation}),[]);
    assert((await f.ids('archive exports')).includes(a.nodeId));
    assert.deepEqual(await f.ids('银杏小路'),[b.nodeId]);
    await set('active');
    assert((await f.ids(cue,{situation})).includes(a.nodeId));

    // A vote can come from a different task whose first hop depended on
    // this session. The same final link also has an independent witness.
    const c=await f.save('Final handover instructions.');
    const end=await f.record('handover','移交表',[c]);
    const last=await f.connect(target,end,'Check before handover.',situation);
    const follow=async(query:string,runId:string)=>{
      const {recallId}=await g.recall({query,situation,runId});
      const path=async()=>{
        const receipt=await f.manage({action:'receipt',recallId});
        return receipt.paths.find(p=>p.nodeId===c.nodeId);
      };
      return {recallId,path};
    };
    const through=await follow(cue,'through'),direct=await follow('银杏小路','independent');
    assert.equal((await through.path())?.route.links.length,2);
    assert.deepEqual((await direct.path())?.route.links,[last.id]);
    for(const {recallId} of [through,direct])
      await f.manage({action:'rate',recallId,nodeId:c.nodeId,vote:'helped',confirmed:true});
    const checkVotes=async(count:number)=>{
      const {links}=await f.manage({action:'detail',id:end.id});
      assert.equal(links[0].votes,count);
      assert.equal((await direct.path())?.weight,(2*.6+count)/(2+count));
      const hits=await g.search({query:'银杏小路',situation});
      const hit=hits.find(h=>h.node.id===c.nodeId);
      assert(hit);
      return hit.score;
    };
    const combined=await checkVotes(2);
    await set('closed');
    assert.equal(await through.path(),undefined);
    const independent=await checkVotes(1);
    assert(independent<combined,'the suspended vote must not influence live recall');
    await set('active');
    assert.equal(await checkVotes(2),combined);
    await set('closed');
    await g.purgeClosedSession(sid);
    assert.equal(await checkVotes(1),independent);
    assert.deepEqual(await list(),[]);
    assert.deepEqual(await f.ids(cue,{situation}),[]);
    assert.deepEqual((await other()).links.map(l=>l.id),[last.id]);
    assert.deepEqual(await f.ids('银杏小路'),[b.nodeId]);
  });

  await run('work-and-receipts',async f=>{
    const {g}=f;
    await f.enable(true,1,true);
    const a=await f.save('Rivermark library blue.'),
      b=await f.save('Rivermark library amber.'),c=await f.save('Rivermark library violet.');
    const alternate='借阅登记安排',oversize='z'.repeat(257);
    const initial=await g.recall({query:'Rivermark library',queries:[alternate,'Rivermark library',oversize,'line one\nline two'],...m,runId:'compare-1'});
    assert.equal(initial.results.length,3);
    const report={reportId:'independent',recallId:initial.recallId,task:'开馆计划',outcome:'completed' as const,runId:'compare-1',
      observations:[a,b,c].map(p=>({memoryId:p.nodeId,disposition:'used' as const,reason:'Checked the ledger.'})),
      coUses:[{memoryIds:[a.nodeId,b.nodeId] as [string,string],...m,reason:'Checked both floors.',context:'雨天开放'}]};
    await g.reportMemoryUse(report);await g.reportMemoryUse(report);
    const suggestions=(await f.manage({action:'list',receipt:initial.recallId})).items;
    assert.equal(suggestions.length,2);
    const inbox=await g.manageUsage({action:'list',filter:'experiences'},admin) as {rows:{recallId:string}[]};
    assert.deepEqual(inbox.rows.map(row=>row.recallId),[initial.recallId]);
    const pair=suggestions.find(x=>x.cues.includes('雨天开放'))!;
    assert.deepEqual(pair.cues,['雨天开放','开馆计划','Rivermark library',alternate]);
    assert.deepEqual(await f.ids(alternate),[],'alternate queries require review');
    const evidence=await f.manage({action:'detail',id:pair.id});
    matches(evidence.members.map(x=>x.nodeId),[a.nodeId,b.nodeId]);
    assert.deepEqual(await f.ids('雨天开放'),[]);
    await f.manage({action:'review',decision:'approve',id:pair.id,expected:pair.revision});
    matches(await f.ids('雨天开放'),[a.nodeId,b.nodeId]);
    matches(await f.ids(alternate),[a.nodeId,b.nodeId]);
    const reportPoint=(await f.manage({action:'detail',id:pair.id})).point;
    const target=await f.record('lecture','周三讲堂',[c]);
    await f.connect(reportPoint,target,'雨天开放');
    const work=await g.recall({query:'雨天开放',runId:'compare-1'});
    const judgment={action:'rate' as const,recallId:work.recallId,nodeId:c.nodeId,vote:'helped' as const,confirmed:true as const};
    assert(work.results.find(x=>x.node.id===c.nodeId&&x.depth===1));
    await assert.rejects(f.manage(judgment),/own work evidence/);
    const repeat=await g.recall({query:'雨天开放',runId:'compare-2'});
    await f.manage({...judgment,recallId:repeat.recallId});
    const link=(await f.manage({action:'detail',id:target.id})).links[0];
    assert.equal(link.votes,1);
    const reset=await f.manage({action:'resetWeights',id:link.id,expected:link.revision,confirmed:true});
    assert.equal(reset.withdrawn,1);
    await assert.rejects(f.manage({...judgment,recallId:repeat.recallId}));
    const test=await session('narrow',()=>g.recall({query:'Rivermark library',...m,limit:1}));
    const next={recallId:test.recallId,supplement:'next' as const};
    const additional=await session('narrow',()=>Promise.all([g.expandRecall(next),g.expandRecall(next)]));
    const distinct=new Set([...additional.flatMap(x=>x.results.map(h=>h.id)),test.results[0].node.id]);
    assert.equal(distinct.size,3,'concurrent expansion deduplicates actual delivery');
    assert.equal((await session('narrow',()=>g.expandRecall(next))).results.length,0);
    const brief=await g.taskBrief('Rivermark library',{...m,limit:1});
    await assert.rejects(g.expandRecall({recallId:brief.recallId,supplement:'source',contextBudgetBytes:1}));
  });

  await run('shared-budget',async f=>{
    const {g}=f;
    await f.enable(true,2);
    const cue='水钟响了',situation=purpose('换班');
    for(const key of ['one','two']){
      const a=await f.save(key+' Check gauges. '+'核'.repeat(60));
      const b=await f.save(key+' Exception. '+'停'.repeat(60));
      await f.manage({action:'record',key,cues:[cue],reason:'Review limits together.',kind:'rule',
        conditions:situation,members:[a,{...b,role:'exception'}]});
    }
    const search=async()=>{
      const res=await g.taskBrief(cue,{limit:1,situation});
      assert(!res.results.length);
      return {recallId:res.recallId,supplement:'episode' as const,contextBudgetBytes:4096,maxGroups:8};
    };
    const input=await search();
    for(const maxGroups of [-1,0,NaN,1.5,9,null,'2'])
      await assert.rejects(g.expandRecall({...input,maxGroups:maxGroups as number}),/1 to 8/);
    await assert.rejects(session('private',()=>g.expandRecall(input)));
    await assert.rejects(g.expandRecall(input,{domains:[]}));
    const both=await g.expandRecall(input);
    assert.equal(both.results.length,4);
    const all=both.results.map(r=>r.id);
    assert.equal(new Set(all).size,4);
    assert(both.results.every(r=>r.representation==='full'&&r.episodeUse==='check_exception'));
    assert(both.recallId);
    assert(!('groups' in both));
    const evidence=await f.manage({action:'receipt',recallId:both.recallId});
    assert.equal(evidence.parent,input.recallId);
    assert.equal(evidence.method,'batch');
    assert.deepEqual(evidence.groups,[{method:'episode',nodeIds:all.slice(0,2)},{method:'episode',nodeIds:all.slice(2)}]);
    assert.equal(evidence.paths.filter(p=>p.valid&&p.full).length,4);
    assert.equal((await g.expandRecall(input)).results.length,0);
    const exact=bytes(both.results);
    assert.equal(both.contextBudget.used,exact);
    assert.deepEqual((await g.expandRecall({...await search(),contextBudgetBytes:exact})).results,both.results);
    const small={...await search(),contextBudgetBytes:exact-1};
    const left=await g.expandRecall(small);
    assert.equal(left.results.length,2);
    assert.equal(left.contextBudget.used,bytes(left.results));
    assert.deepEqual(left.results,(await g.expandRecall({...await search(),maxGroups:1})).results);
    const right=await g.expandRecall(small);
    assert.deepEqual([...left.results,...right.results],both.results);
    assert.equal((await g.expandRecall(small)).results.length,0);
    const ordinary=await Promise.all(['red','green','amber','blue'].map(x=>f.save('Ironwood orchard '+x)));
    const primary=await g.recall({query:'Ironwood orchard',limit:1});
    const args={recallId:primary.recallId,supplement:'next' as const,maxGroups:2};
    const pages=await Promise.all([g.expandRecall(args),g.expandRecall(args)]);
    assert.deepEqual(pages.map(p=>p.results.length).sort(),[1,2]);
    matches([...pages.flatMap(p=>p.results.map(r=>r.id)),primary.results[0].node.id],ordinary.map(o=>o.nodeId));
    const more=pages.find(p=>p.results.length===2)!;
    const log=await f.manage({action:'receipt',recallId:more.recallId!});
    assert.deepEqual(log.groups,more.results.map(x=>({method:'next',nodeIds:[x.id]})));
  });

  // Synthetic directions exercise the normal profile worker interface.
  // The search never sees this mapping, and no model install is required.
  const calls:string[]=[];
  let fail=false,hold=false,begin!:()=>void,unblock!:()=>void;
  const pending=new Promise<void>(r=>begin=r),release=new Promise<void>(r=>unblock=r);
  const query='安静读书的去处',cue='Reading room',alternate='Fresh air',localCue='Quiet room';
  const profile={id:'local-test',model:'fixture/encoder',label:'Local fixture',dimensions:3,pooling:'mean' as const};
  await run('semantic-cues',async f=>{
    const {g}=f;
    const [a,b,c,d]=await Promise.all(['First original.','Second document.','Last item.','Separate item.'].map(text=>f.save(text)));
    const hidden=await f.save('Foreign source.',{domain:{kind:'personal',id:'elsewhere'}});
    await g.buildRetrievalProfile(profile.id,32);
    await g.buildRetrievalProfile('different',32);
    await g.activateRetrievalProfile(profile.id);
    await f.enable();
    const root=await f.manage({action:'record',key:'library',cues:[alternate,cue],reason:'Local test.',members:[a,b],conditions:purpose('休息')});
    await f.record('tickets','violet',[c]);
    await f.record('audit','green',[d]);
    await f.record('outside',cue,[hidden]);
    const common={situation:purpose('休息'),retrievalProfile:profile.id};
    matches(await f.ids(query,common),[]);
    const previous=(await f.manage({action:'status'})).settings;
    assert(!previous.semantic);
    await assert.rejects(f.manage({action:'indexCues',expected:previous.revision}));
    const enabled=await f.manage({action:'configure',expected:previous.revision,enabled:true,capture:false,
      hops:1,halfLifeDays:0,semantic:true});
    assert.equal(enabled.cueIndex.remaining,4);
    const build={action:'indexCues' as const,expected:enabled.settings.revision};
    await assert.rejects(g.manageEpisodes(build,{...admin,operator:false}));
    calls.length=0;
    assert.equal((await f.manage({...build,limit:1})).completed,1);
    assert.deepEqual(calls,['anchor:'+alternate,'anchor:'+cue]);
    assert.equal((await f.manage(build)).completed,3);
    assert.equal((await f.manage(build)).completed,0);
    assert.equal((await f.manage({action:'status'})).cueIndex.indexed,4);
    matches(await f.ids(query,common),[a.nodeId,b.nodeId]);
    assert(calls.includes('query:'+query));
    assert(!calls.some(c=>c.includes('休息')),'do not append structured conditions to encoder inputs');
    matches(await f.ids(query,{...common,limit:1}),[]);
    matches(await f.ids(query,{...common,domains:[]}),[]);
    matches(await f.ids(query,{...common,memoryType:'wrong'}),[]);
    matches(await f.ids(query,{...common,situation:purpose('其他')}),[]);
    matches(await f.ids(query,{...common,retrievalProfile:'different'}),[]);
    const first=await g.recall({query,...common});
    assert((await f.manage({action:'receipt',recallId:first.recallId})).paths.every(p=>p.route.semantic));
    const native=await g.recall({query:'Separate',...common,limit:1});
    assert.equal(native.results[0].node.id,d.nodeId);
    const sup=await g.expandRecall({recallId:native.recallId,supplement:'episode'});
    matches(sup.results.map(x=>x.id),[a.nodeId,b.nodeId]);
    const small=await g.recall({query,...common,limit:1});
    const more=await g.expandRecall({recallId:small.recallId,supplement:'episode'});
    matches(more.results.map(x=>x.id),[a.nodeId,b.nodeId]);
    fail=true;
    matches(await f.ids(query,common),[]);
    matches(await f.ids('violet',common),[c.nodeId]);
    fail=false;
    // The narrower reviewed occurrence has a slightly weaker raw cosine.
    // Only its eligible ordering changes. Neither the user facts nor a
    // weighted score should enter the encoder or raw cosine admission test.
    const zone={key:'area',value:'园区东侧'};
    const specific=[...common.situation,zone];
    const local=await f.record('quiet',localCue,[c],specific);
    assert.equal((await f.manage(build)).completed,1);
    assert.deepEqual(await f.ids(query,{...common,situation:specific}),[c.nodeId,a.nodeId,b.nodeId]);
    matches(await f.ids(query,{...common,situation:specific,minScore:.98}),[a.nodeId,b.nodeId]);
    matches(await f.ids(query,common),[a.nodeId,b.nodeId]);
    assert(!calls.some(t=>t.includes(zone.value)||t.includes('休息')));
    await f.manage({action:'review',decision:'retire',id:local.id,expected:local.revision});
    await f.manage({action:'review',decision:'retire',id:root.id,expected:root.revision});
    assert.equal((await f.manage({action:'status'})).cueIndex.indexed,3);
    matches(await f.ids(query,common),[]);
    const race=await f.record('new','race',[b]);
    hold=true;
    const writing=f.manage(build);
    await pending;
    try{
      const busy=await f.manage(build);
      assert(busy.busy);
      await f.manage({action:'review',decision:'forget',id:race.id,expected:race.revision});
    }finally{unblock();}
    assert.equal((await writing).skipped,1,'a forgotten cue cannot be republished after encoding');
    await f.enable(false);
    assert.equal((await f.db.get('SELECT count(*) n FROM episode_cue_vectors')).n,0);
  },{
    retrieval:{profiles:[{profile},{profile:{...profile,id:'different',model:'fixture/another'}}]},
    retrievalDependencies:{artifactDigest:async p=>'cpu-'+p.id,encoder:()=>({
      async encode(text,role){
        calls.push(role+':'+text);
        if(hold&&text==='race'){hold=false;begin();await release;}
        if(fail)throw Error('local inference unavailable');
        const vector=text===localCue?[.95,Math.sqrt(1-.95**2),0]
          :text===cue||text===query||text==='Separate'?[1,0,0]:text==='green'?[0,0,1]:[0,1,0];
        return {vectors:[vector],device:'cpu'};
      },async close(){},status(){return {actualDevice:'cpu'};}
    })}
  });

  // Restart with a host-supplied profile and no legacy model. The builder
  // has to resume on its own even if the body index has no work scheduled.
  const customProfile:Options={
    retrieval:{profiles:[{profile}]},
    retrievalDependencies:{artifactDigest:async()=> 'local-only',encoder:()=>({
      async encode(_text,role){return {vectors:[role==='document'?[0,1,0]:[1,0,0]],device:'cpu'};},
      async close(){},status(){return {actualDevice:'cpu'};}
    })}
  };
  if(!riskOnly){
    const warm=new Fixture('custom-background',customProfile);
    await warm.g.init();
    try{
      const pin=await warm.save('Example original.');
      await warm.g.buildRetrievalProfile(profile.id,32);
      await warm.g.activateRetrievalProfile(profile.id);
      const {settings}=await warm.enable();
      await warm.manage({action:'configure',expected:settings.revision,enabled:true,capture:false,semantic:true,hops:0,halfLifeDays:0});
      await warm.record('local','Accessible on restart',[pin]);
      const state=await warm.manage({action:'status'});
      assert.equal(state.cueIndex.remaining,1);
      assert.equal(state.cueIndex.background,false);
    }finally{await warm.g.close();}
    delete process.env.MINDPOND_SEMANTIC_BUILD;
    try{
      await run('custom-background',async f=>{
        const deadline=Date.now()+15000;
        let state=await f.manage({action:'status'});
        while(state.cueIndex.remaining&&Date.now()<deadline){
          await new Promise(resolve=>setTimeout(resolve,100));
          state=await f.manage({action:'status'});
        }
        assert(state.cueIndex.background);
        assert.equal(state.cueIndex.indexed,1);
        assert.equal((await f.ids('雪天的痕迹')).length,1);
      },customProfile);
    }finally{process.env.MINDPOND_SEMANTIC_BUILD='off';}
  }

  await run('office-review',async f=>{
    const {g}=f;
    const server=createOwnerMemoryServer(g);
    const client=new Client({name:'office-review',version:'1'});
    try{
      await g.offices.configureAgent({id:'host',principal:'human',name:'Test Codex',host:'codex',state:'active',expectedRevision:0},admin);
      const roles:ApprovedRole[]=[];
      for(const chat of ['worker','other','outside']){
        const actor={...admin,operator:false,agentId:'host',transport:'http-mcp' as const,runtimeId:roleRuntimeId('human','host','codex',chat)};
        const app=await g.roles.application({action:'submit',name:chat,introduction:'Fictional role',reason:'Office review',key:'apply'},actor);
        roles.push(await approveRole(g,app,admin));
      }
      const seats=roles.slice(0,2).map((r,i)=>({id:'seat-'+i,roleId:r.roleId,label:'Member '+i,role:'member'}));
      const office={id:'room',title:'Shared library',state:'active' as const};
      await g.roles.configureOffice({...office,expectedRevision:0,seats},admin);
      const domain=await g.memoryOwners.domain({kind:'office',id:'room'});
      const a=await f.save('Workshop doors open at sunrise.',{domain}),b=await f.save('Library passes are reserved at the counter.',{domain});
      const query='潮湿松针';
      await g.upsertAssociation(a.membershipId,b.membershipId,m.spaceId,m.memoryType,.8,{context:query,reason:'We checked both documents.'});
      await f.enable();
      const [u,v]=InMemoryTransport.createLinkedPair();
      await Promise.all([server.server.connect(u),client.connect(v)]);
      const raw=(chat:string,name:string,args:Record<string,unknown>)=>client.callTool({name,arguments:args,_meta:{threadId:chat}});
      const search=async(chat:string,args:Record<string,unknown>)=>toolJson(await raw(chat,'memory_search',args),'ok');
      const pending=await f.manage({action:'list',nodeId:a.nodeId,state:'pending'});
      assert.equal(pending.items.length,1);
      assert.equal((await search('worker',{query,officeId:'room'})).results.length,0);
      const point=pending.items[0];
      await f.manage({action:'review',decision:'approve',id:point.id,expected:point.revision});
      const read=await search('worker',{query,officeId:'room'});
      matches(read.results.map((x:{id:string})=>x.id),[a.nodeId,b.nodeId]);
      assert.equal((await search('outside',{query})).results.length,0);
      const first=await search('worker',{query:'Workshop',officeId:'room',limit:1});
      assert.equal(first.results[0].id,a.nodeId);
      const follow={recallId:first.recallId,supplement:'episode'};
      assert((await raw('other','memory_expand',follow)).isError);
      const continued=toolJson(await raw('worker','memory_expand',follow),'ok');
      assert.equal(continued.results[0].id,b.nodeId);
      const again=await search('worker',{query:'Workshop',officeId:'room',limit:1});
      await g.roles.configureOffice({...office,expectedRevision:1,seats:[seats[1]]},admin);
      assert((await raw('worker','memory_expand',{...follow,recallId:again.recallId})).isError);
      assert.equal((await search('worker',{query})).results.length,0);
      assert.equal((await search('other',{query,officeId:'room'})).results.length,2);
    }finally{await client.close();await server.close();}
  });

  await run('native-mcp',async f=>{
    const {g}=f;
    const server=createOwnerMemoryServer(g);
    const client=new Client({name:'episode-receipts',version:'1'});
    try{
      const [u,v]=InMemoryTransport.createLinkedPair();
      await Promise.all([server.server.connect(u),client.connect(v)]);
      const raw=(name:string,args:Record<string,unknown>,chat='worker')=>
        client.callTool({name,arguments:args,_meta:{threadId:chat}});
      const call=async(name:string,args:Record<string,unknown>,chat?:string)=>toolJson(await raw(name,args,chat),'ok');
      const tools=(await client.listTools()).tools;
      assert(!tools.some(t=>t.name==='memory_episodes'));
      const intro=client.getInstructions()!;
      assert(intro.includes('memory_brief')&&intro.includes('memory_search')&&intro.includes('situation'));
      assert(Buffer.byteLength(intro)<2048);
      for(const [name,key] of [['memory_brief','task'],['memory_search','query']]){
        const t=tools.find(t=>t.name===name)!;
        assert(t.description?.includes(key)&&t.description.includes('what to find'));
        const help=(t.inputSchema.properties!.situation as {description:string}).description;
        assert(help.includes('purpose')&&help.includes('environment')&&help.includes('constraint'));
        assert(help.includes('1-3')&&help.includes('Exact'),'keep the short optional input guidance discoverable');
        assert(Buffer.byteLength(t.description+help)<280,'search hints should stay small');
        assert.deepEqual(t.inputSchema.required,[key]);
      }
      const walk=(s:unknown)=>{
        if(!s||typeof s!=='object')return;
        if('items' in s)assert(!Array.isArray(s.items));
        assert(!('prefixItems' in s));
        for(const v of Object.values(s))walk(v);
      };
      for(const tool of tools)walk(tool.inputSchema);
      const save=(key:string,content:string)=>call('memory_save',{content,idempotencyKey:key});
      const src=await call('memory_save',{idempotencyKey:'plant',content:'Hyacinth grows in the orchard.',tags:['growing']});
      const dest=await save('trail','Check the western gate.');
      await f.enable(true,1,true);
      const complete=await call('memory_brief',{task:'Hyacinth'});
      assert.equal(complete.results[0].content,'Hyacinth grows in the orchard.');
      assert.equal(complete.canSupplement,true);
      assert.equal(complete.expansionHint,undefined,'a receipt alone is not evidence of another original');
      const bodyOnly=await call('memory_expand',{recallId:complete.recallId,supplement:'source'});
      assert.match(bodyOnly.textStatus,/sourceRefs/);
      assert(!bodyOnly.recallId);
      const explicit=await call('memory_expand',{recallId:complete.recallId,supplement:'episode'});
      assert(!explicit.textStatus);
      assert.deepEqual(explicit.results,[],'a deliberate inquiry is still available');
      const suppressed=await call('memory_brief',{task:'Hyacinth',episodes:false});
      assert(!suppressed.canSupplement&&!suppressed.expansionHint);
      const unrelated=await call('memory_brief',{task:'Hyacinth',situation:purpose('核实')});
      assert(!unrelated.expansionHint&&unrelated.canSupplement,'a situation by itself does not imply a link');
      await f.record('flower','紫色香味',[await f.pin(src.id),await f.pin(dest.id)]);
      const none=await call('memory_search',{query:'absenttoken',tags:['absenttag']});
      assert(!none.results.length&&!none.expansionHint,'do not prompt for more with no matches or omissions');
      const omittedGroup=await call('memory_search',{query:'紫色香味',limit:1});
      assert(!omittedGroup.results.length);
      assert.match(omittedGroup.expansionHint,/supplement/,'retain a route to an omitted atomic group');
      assert.match(omittedGroup.contextBudget.retry,/limit/);
      const page=await call('memory_search',{query:'Hyacinth',limit:1});
      assert.equal(page.results[0].id,src.id);
      assert(page.expansionHint.includes('supplement'));
      assert(!JSON.stringify(page).includes(dest.id)&&!JSON.stringify(page).includes('western gate'));
      const filtered=await call('memory_search',{query:'Hyacinth',tags:['growing']});
      assert.equal(filtered.results[0].id,src.id);
      assert(filtered.canSupplement&&!filtered.expansionHint,'an excluded peer must not change the cue');
      assert.deepEqual((await call('memory_expand',{recallId:filtered.recallId,supplement:'episode'})).results,[]);
      const strict=await call('memory_search',{query:'Hyacinth',minScore:.51});
      assert(!strict.expansionHint,'shared membership alone cannot clear a higher score floor');
      const late=await call('memory_expand',{recallId:complete.recallId,supplement:'episode'});
      assert.equal(late.results[0].id,dest.id,'a missing hint or an empty read cannot freeze a receipt');
      const situation=[...purpose('核实原件'),{key:'stage',value:'演练'},{key:'constraint',value:'只读'}];
      const contextual=await call('memory_search',{query:'Hyacinth',situation,limit:1});
      const body=({recallId,expansionHint,...rest}:Record<string,unknown>)=>rest;
      assert.deepEqual(body(contextual),body(page),'ordinary hits should not echo context or extra fields');
      assert.match(page.expansionHint,/supplement:"auto"/);
      assert.match(contextual.expansionHint,/supplement:"episode"/);
      assert(Buffer.byteLength(contextual.expansionHint)<=Buffer.byteLength(page.expansionHint));
      assert(!situation.some(f=>contextual.expansionHint.includes(f.value)));
      const optedOut=await call('memory_search',{query:'Hyacinth',situation,limit:1,episodes:false});
      assert(!optedOut.expansionHint?.includes('supplement'),'no unavailable supplement for an opted out search');
      const brief=await call('memory_brief',{task:'Hyacinth',situation,limit:1});
      assert.match(brief.expansionHint,/supplement:"episode"/);
      const viaHint=await call('memory_expand',{recallId:brief.recallId,supplement:'episode'});
      assert.equal(viaHint.results[0].id,dest.id);
      const task={recallId:page.recallId,supplement:'episode'};
      assert((await raw('memory_expand',task,'another')).isError);
      const extra=await call('memory_expand',task);
      assert.equal(extra.results[0].id,dest.id);
      assert.equal(extra.via,'same episode as a prior original');
      assert.equal(extra.contextBudget.used,bytes(extra.results));
      assert(!('path' in extra.results[0])&&!('score' in extra.results[0])&&!('routes' in extra.results[0]));
      assert((await raw('memory_expand',{...task,nodeId:src.id})).isError);
      assert((await raw('memory_expand',{...task,operatorAll:true})).isError);
      assert((await raw('memory_expand',{nodeId:src.id,maxGroups:1})).isError);
      assert((await raw('memory_expand',{...task,maxGroups:9})).isError);
      for(const x of ['plum','apricot','pear'])await call('memory_save',{idempotencyKey:'tree-'+x,content:'Orchard catalogue '+x},'nursery');
      const tiny=await call('memory_search',{query:'Orchard catalogue',limit:1},'batch');
      const group=await call('memory_expand',{recallId:tiny.recallId,supplement:'auto',maxGroups:2},'batch');
      assert.equal(group.results.length,2);
      assert.equal(group.contextBudget.used,bytes(group.results));
      assert(!('groups' in group));
      assert.equal((await f.manage({action:'receipt',recallId:group.recallId})).groups?.length,2);
      assert((await raw('memory_search',{query:'紫色香味',situation:[...purpose('x'),...purpose('x')]})).isError);
      const initial=await call('memory_brief',{task:'紫色香味',situation:purpose('识别')});
      matches(initial.results.map((e:{id:string})=>e.id),[src.id,dest.id]);
      assert(!initial.results.some((e:any)=>e.depth!==undefined||e.links||e.points));
      const opened=await call('memory_get',{nodeId:src.id});
      assert(opened.recallId);
      const proof=await f.manage({action:'receipt',recallId:opened.recallId});
      assert.equal(proof.parent,initial.recallId);
      assert.deepEqual(proof.situation,purpose('识别'));
      const passive=await call('memory_search',{query:'Hyacinth',limit:1,situation:purpose('另一用途')});
      assert.equal(passive.results[0].id,src.id);
      const note=await save('lesson','The afternoon visit requires an appointment.');
      const list=async(id:string)=>(await f.manage({action:'list',state:'pending',nodeId:id})).items;
      const pending=await list(note.id);assert.equal(pending.length,1);
      assert.deepEqual((await f.manage({action:'detail',id:pending[0].id})).witnesses,[opened.recallId]);
      assert.deepEqual(pending[0].conditions,purpose('识别'));
      assert(pending[0].cues.includes('紫色香味'));
      await call('memory_get',{nodeId:dest.id});
      await save('lesson','The afternoon visit requires an appointment.');
      assert.equal((await list(note.id)).length,1);
      assert.equal((await list(dest.id)).length,0,'later reads cannot alter a replayed save');
      const compare=await call('memory_brief',{task:'紫色香味',situation:purpose('并排查阅')},'parallel');
      const receipts=[];
      for(const s of [src,dest]){
        const read=await call('memory_get',{nodeId:s.id},'parallel');
        assert.equal((await f.manage({action:'receipt',recallId:read.recallId})).parent,compare.recallId);
        receipts.push(read.recallId);
      }
      const fresh=await call('memory_save',{idempotencyKey:'lesson2',content:'Pack water before leaving.'},'parallel');
      const independent=await list(fresh.id);
      assert.equal(independent.length,2);
      matches(independent.map(p=>p.recallId!),receipts);
      for(const p of independent)assert.equal((await f.manage({action:'detail',id:p.id})).members.length,2);
      const node=await save('source-bell','The clock is by the window.');
      const local=await save('local-book','Use the book beside the clock.');
      const start=await f.record('chime','挂钟三响',[await f.pin(node.id)]);
      const goal=await f.record('book','钟旁手册',[await f.pin(local.id)],[situation[1]]);
      await f.connect(start,goal,'Inspect the signed copy.',[situation[0],situation[2]]);
      for(const [tool,key] of [['memory_brief','task'],['memory_search','query']]){
        const initial=await call(tool,{[key]:'挂钟三响',situation,limit:1});
        assert.deepEqual(initial.results.map((r:any)=>r.id),[node.id]);
        const request={recallId:initial.recallId,supplement:'episode'};
        assert((await raw('memory_expand',{...request,situation})).isError,'a continuation cannot change its context');
        const read=await call('memory_expand',request);
        assert.deepEqual(read.results.map((r:any)=>r.id),[local.id]);
        for(const obj of [initial,read])for(const word of ['situation','matchedConditions','只读','核实原件','演练','route','strength'])
          assert(!JSON.stringify(obj).includes(word),'do not leak routing facts or paths into compact MCP results');
        const receipt=await f.manage({action:'receipt',recallId:read.recallId});
        assert.equal(receipt.paths[0].route.matchedConditions,3);
        assert.equal(receipt.parent,initial.recallId);
      }
      const noTrack=await call('memory_search',{query:'Hyacinth',episodes:false},'opt-out');
      assert(!noTrack.supplementAvailable);
      assert(!(await call('memory_get',{nodeId:src.id},'opt-out')).recallId,'do not attach a trail to a suppressed search');
      const trigger=await save('signal','Heliotrope sign.');
      const target=await save('arrival','Enter the rear lobby.');
      const room=purpose('delivery');
      const passage=await f.record('hall','blue lever',[await f.pin(trigger.id),await f.pin(target.id)],room);
      const sign=(situation:Situation)=>call('memory_search',{query:'Heliotrope',situation},'entrance');
      const offRoute=await sign(purpose('onsite'));
      assert(offRoute.results.length===1&&offRoute.canSupplement&&!offRoute.expansionHint);
      const onRoute=await sign(room);
      assert.match(onRoute.expansionHint,/Shared episode/);
      await f.manage({action:'review',decision:'retire',id:passage.id,expected:passage.revision});
      assert(!(await sign(room)).expansionHint,'retired occurrences no longer suggest a link');
      assert(!(await call('memory_expand',{recallId:onRoute.recallId,supplement:'episode'},'entrance')).results.length,
        'follow-up rechecks the current occurrence');
      const text='Hydropower records indicate different rules. '+'Names of upstream branches. '.repeat(80).trim();
      const memoryType=(await g.getDimensionPolicy()).defaultDimension;
      const long=await call('memory_save',{content:text,idempotencyKey:'long',anchors:[{
        text:'Hydropower',basis:'different rules',summary:'Different rules.',spaceId:'memory',memoryType}]},'new');
      const small=await call('memory_search',{query:'Hydropower',limit:1},'new');
      assert.equal(small.results[0].representation,'summary');
      await call('memory_use_report',{reportId:'summary',recallId:small.recallId,task:'Check procedures',
        outcome:'completed',observations:[{memoryId:long.id,disposition:'used',reason:'Saw only a summary.'}]},'new');
      assert.equal((await list(long.id)).length,0);
      const tail=await call('memory_expand',{recallId:small.recallId,supplement:'source',contextBudgetBytes:512},'new');
      assert.deepEqual(tail.results[0].evidence,['Names of upstream branches.']);
      assert.equal(tail.contextBudget.used,bytes(tail.results));
      assert(!tail.textStatus,'partial reading cannot report a complete original');
      const batch=await call('memory_expand',{items:[{id:long.id,mode:'full'}],recallId:small.recallId},'new');
      assert.equal(batch.results[0].content,text);assert(batch.recallId);
      assert.equal((await f.manage({action:'receipt',recallId:batch.recallId})).parent,small.recallId);
      const related=await call('memory_expand',{items:[{id:long.id,mode:'related'}]},'new');
      assert(!related.recallId);
      const after=await call('memory_expand',{recallId:small.recallId,supplement:'source'},'new');
      assert.equal(after.results.length,0);
      assert.match(after.textStatus,/Full text/);
    }finally{await client.close();await server.close();}
  });

  const pond=new MindPond({dbPath:join(dir,'sdk.db')});
  try{
    await pond.init();
    const {settings}=await pond.manageEpisodes({action:'status'},admin);
    await pond.manageEpisodes({action:'configure',expected:settings.revision,enabled:true,capture:false,hops:1,halfLifeDays:0},admin);
    const first=await pond.save('Workshop itinerary. Pick up badges at reception.',{memberships:[m]});
    const second=await pond.save('Workshop itinerary. Return borrowed equipment on Thursday.',{memberships:[m]});
    const common={...m,limit:1,contextBudgetBytes:2048};
    const plain=await pond.conversationBrief('Workshop itinerary',common);
    const expanded=await pond.conversationBrief('Workshop itinerary',{...common,supplement:{strategy:'next'}});
    assert.deepEqual(expanded.results,plain.results);assert.equal(expanded.results.length,1);
    const sup=expanded.supplement;assert(sup&&sup.recallId);
    matches([expanded.results[0].id,sup.results[0].id],[first.id,second.id]);
    assert.equal(sup.contextBudget.used,bytes(sup.results));
    assert.equal((await pond.manageEpisodes({action:'receipt',recallId:sup.recallId},admin)).parent,expanded.recallId);
    const count=async()=>(await pond.manageEpisodes({action:'status'},admin)).counts.reads;
    const before=await count();
    const privateRead=await session('x'.repeat(270),()=>pond.conversationBrief('Workshop itinerary',
      {...common,supplement:{strategy:'next'}}));
    assert.equal(privateRead.supplement?.results.length,1);
    assert.equal(await count(),before,'suppressed chat must not leave either receipt');
    const one=await pond.brief('Workshop itinerary',common);
    const extra=await pond.expandRecall({recallId:one.recallId,supplement:'next'});
    assert.notEqual(extra.results[0].id,one.results[0].id);
    const parts=[{source:0,turn:1},{source:0,turn:2},{source:0,turn:2},{source:1,turn:1}];
    const choose=(limit:number)=>selectSupplement({contextBudgetBytes:limit},parts,[1,3,4,2],[0,1],new Set([0]),[50,50],[50,250,250,150]);
    assert.deepEqual(choose(512)?.indices,[3],'no partial remaining turn');
    assert.deepEqual(choose(600)?.indices,[1,2]);
    console.log('PASS episodes — public SDK, whole turns, separate budgets and receipts');
  }finally{await pond.close();}
}finally{await rm(dir,{recursive:true,force:true});}

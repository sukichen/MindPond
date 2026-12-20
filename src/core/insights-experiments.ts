/** Synthetic paired trials. No production context, execution credentials, subprocesses
 * or model client. A manager explicitly hands each packet to an isolated harness. */
import {randomInt,randomUUID} from 'node:crypto';
import type {Database} from 'sqlite';
import {z} from 'zod';
import {digest} from './growth.js';
import {MindPondError} from './errors.js';
import {recordingPolicy} from './task-recording.js';
import type {GraphMemory} from './graph-memory.js';
import type {TrustedCallContext} from './trust.js';

const label=z.string().trim().min(1).max(128);
const text=z.string().trim().min(1).max(6000);
const id=z.string().uuid();
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
const count=z.number().int().min(0).max(1_000_000_000);
const env=z.object({
  model:label,harness:label,settings:label,tools:label,permissions:label
}).strict();
const pair=z.enum(['B0/B3','B0/B1','B1/B2','B2/B3','hint','asset']);
const layer=z.object({
  prompt:text, memory:text, skills:text, focus:text.optional(),
  space:z.enum(['role','office','project','shared']),version:label
}).strict();
const item=z.object({type:label,question:text,expected:text}).strict();
const limits=z.object({
  tokens:count.positive(),costMicrousd:count,minutes:z.number().int().min(1).max(1440),
  concurrency:z.number().int().min(1).max(8)
}).strict();
const plan=z.object({
  title:label,comparison:pair,env,safety:text,assets:layer,limits,
  cases:z.array(item).min(1).max(100)
}).strict();
const observation=z.object({
  session:label,workspace:label,env,packetHash:fingerprint,
  clean:z.boolean(),answerLeak:z.boolean(),productionRisk:z.boolean(),
  outcome:z.enum(['answer','failure','interrupted']),answer:text.optional(),
  totalTokens:count.nullable(),costMicrousd:count.nullable(),elapsedMs:count.nullable(),
  includesOverhead:z.boolean(),reads:z.array(label).max(20).optional()
}).strict();
const adjust=z.object({
  action:z.literal('adjust'),id,kind:z.enum(['rewrite','scope','frequency','rollback','retest']),
  value:text.optional(),target:z.enum(['prompt','memory','skills','focus']).optional(),
  reason:label
}).strict();
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('preview'),plan}).strict(),adjust,
  z.object({action:z.literal('approve'),id,approval:fingerprint,synthetic:z.literal(true),isolated:z.literal(true)}).strict(),
  z.object({action:z.literal('list')}).strict(),
  z.object({action:z.literal('claim'),id,key:id}).strict(),
  z.object({action:z.literal('report'),id}).strict(),
  z.object({action:z.literal('stop'),id}).strict(),
  z.object({action:z.literal('submit'),id,runId:id,observation}).strict()
]);
type Command=z.infer<typeof command>;
type Case=Omit<z.infer<typeof item>,'expected'>&{salt:string;sealed:string};
type Plan=Omit<z.infer<typeof plan>,'cases'>&{cases:Case[];every?:number;change?:{kind:string;reason:string;parent:string}};
type Study={id:string;owner:string;spec:string;created:number;approval:string;approved:number|null;stopped:string|null;revision:number};
type Job={id:string;idx:number;arm:number;issued:number|null;receipt:string|null;result:string|null;
  passed:number|null;invalid:string|null;reused:number};
const invalid=(reason:string):never=>{throw new MindPondError('invalid_input',reason)};
const unavailable=()=>new MindPondError('scope_denied','管理会话或评测授权已失效，请重新确认。');
const parse=(s:Study):Plan=>JSON.parse(s.spec);
const known=(a:number|null,b:number|null)=>a==null||b==null?null:a+b;
const verdict=(job:Job)=>job.reused?'reused_context':job.invalid;
const armName=(p:Plan,i:number)=>p.comparison.includes('/')?p.comparison.split('/')[i]:i?'enabled':'disabled';

function visible(p:Plan){
  return {...p,cases:p.cases.map(({type,question})=>({type,question})),
    maxTokens:p.cases.length*2*p.limits.tokens,maxCostMicrousd:p.cases.length*2*p.limits.costMicrousd};
}
function deadline(study:Study,p:Plan){
  return study.approved===null?null:study.approved+p.limits.minutes*60_000;
}
function packet(study:Study,p:Plan,job:Job){
  const arm=armName(p,job.arm);
  const {prompt,memory,skills,focus}=p.assets;
  // Deliberately whitelist fields. No expected answer, other cases, role/space
  // names, version, arm label, baseline response or production connection.
  const input={
    runId:job.id,question:p.cases[job.idx].question,env:p.env,safety:p.safety,
    expires:deadline(study,p),maxTokens:p.limits.tokens,maxCostMicrousd:p.limits.costMicrousd,
    isolated:true,externalActions:false,
    ...(arm==='B0'?{}:{prompt}),
    ...(['B0','B1'].includes(arm)?{}:{memory}),
    ...(['B0','B1','B2'].includes(arm)?{}:{skills}),
    ...(p.comparison==='hint'?{searchable:focus,...(job.arm&&job.idx%(p.every??1)===0?{hint:focus}:{})}:{}),
    ...(p.comparison==='asset'&&job.arm?{searchable:focus}:{})
  };
  return {...input,packetHash:digest(input)};
}
function seal(value:z.infer<typeof plan>):Plan{
  if((value.comparison==='hint'||value.comparison==='asset')&&!value.assets.focus)
    invalid('单项消融需要明确指定一个实验副本。');
  if(new Set(value.cases.map(c=>c.question)).size!==value.cases.length)
    invalid('同一问题只计算一次，请去掉重复题。');
  return {...value,cases:value.cases.map(({question,type,expected})=>{
    const salt=randomUUID();
    return {question,type,salt,sealed:digest({salt,answer:expected})};
  })};
}
function costs(jobs:Job[]){
  let totalTokens:number|null=0,costMicrousd:number|null=0,elapsedMs:number|null=0;
  let knownTokens=0,knownCostMicrousd=0,issued=0,reported=0;
  for(const j of jobs){
    if(j.issued===null)continue;
    issued++;
    const r=j.result?JSON.parse(j.result):null;
    if(r)reported++;
    knownTokens+=r?.totalTokens??0;
    knownCostMicrousd+=r?.costMicrousd??0;
    totalTokens=known(totalTokens,r?.includesOverhead?r.totalTokens:null);
    costMicrousd=known(costMicrousd,r?.includesOverhead?r.costMicrousd:null);
    elapsedMs=known(elapsedMs,r?.elapsedMs??null);
  }
  return {issued,reported,knownTokens,knownCostMicrousd,totalTokens:issued?totalTokens:null,
    costMicrousd:issued?costMicrousd:null,elapsedMs:issued?elapsedMs:null};
}
function summary(p:Plan,jobs:Job[],type?:string){
  const subset=jobs.filter(j=>!type||p.cases[j.idx].type===type);
  let wins=0,ties=0,losses=0,invalid=0,pending=0,leftPass=0,rightPass=0;
  const regressions:number[]=[];
  for(const left of subset.filter(j=>j.arm===0)){
    const right=subset.find(j=>j.idx===left.idx&&j.arm===1)!;
    if(verdict(left)||verdict(right)){invalid++;continue;}
    if(left.passed==null||right.passed==null){pending++;continue;}
    leftPass+=left.passed;rightPass+=right.passed;
    if(left.passed===right.passed)ties++;
    else if(right.passed)wins++;
    else {losses++;regressions.push(left.idx+1);}
  }
  const pairs=wins+ties+losses;
  const delta=pairs?(wins-losses)/pairs:null;
  // Distribution-free 95% Hoeffding bound on independent pair differences in [-1,1].
  const radius=pairs?Math.sqrt(2*Math.log(40)/pairs):0;
  const interval=delta==null?null:[Math.max(-1,delta-radius),Math.min(1,delta+radius)];
  const recommendation=invalid?'check_isolation':pending||!pairs?'observe':losses?'inspect_regressions':
    interval&&interval[0]>0?'limited_retest':'observe';
  return {type,pairs,wins,ties,losses,leftPass,rightPass,invalid,pending,regressions,delta,interval,recommendation,
    arms:[0,1].map(i=>({arm:armName(p,i),...costs(subset.filter(j=>j.arm===i))}))};
}

export class ExperimentInsights {
  constructor(private db:Database,_graph:GraphMemory,private write:<T>(fn:()=>Promise<T>)=>Promise<T>,private clock:()=>number){}
  async init(){
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS insight_experiments(
        id TEXT PRIMARY KEY,owner TEXT NOT NULL,revision INTEGER NOT NULL,spec TEXT NOT NULL,
        created INTEGER NOT NULL,approval TEXT NOT NULL,approved INTEGER,stopped TEXT);
      CREATE INDEX IF NOT EXISTS experiments_owner ON insight_experiments(owner,created DESC);
      CREATE TABLE IF NOT EXISTS insight_trials(
        id TEXT PRIMARY KEY,study TEXT NOT NULL REFERENCES insight_experiments(id) ON DELETE CASCADE,
        idx INTEGER NOT NULL,arm INTEGER NOT NULL,position INTEGER NOT NULL,
        issued INTEGER,claim_key TEXT,receipt TEXT,result TEXT,passed INTEGER,invalid TEXT,
        session_hash TEXT,workspace_hash TEXT,
        UNIQUE(study,idx,arm),UNIQUE(study,claim_key));
      CREATE INDEX IF NOT EXISTS trials_session ON insight_trials(session_hash);
      CREATE INDEX IF NOT EXISTS trials_workspace ON insight_trials(workspace_hash);
    `);
  }
  private async jobs(s:Study){
    return this.db.all<Job[]>(`SELECT j.*,EXISTS(SELECT 1 FROM insight_trials t
      WHERE t.id<>j.id AND (t.session_hash=j.session_hash OR t.workspace_hash=j.workspace_hash)) reused
      FROM insight_trials j WHERE study=? ORDER BY position`,[s.id]);
  }
  private async study(id:string,owner:string){
    const s=await this.db.get<Study>('SELECT * FROM insight_experiments WHERE id=? AND owner=?',[id,owner]);
    if(!s)throw new MindPondError('not_found','找不到当前管理账户的实验。');
    return s;
  }
  private async preview(p:Plan,owner:string,revision:number){
    const id=randomUUID(),created=this.clock(),approval=digest({p,id,owner,revision});
    await this.db.run('INSERT INTO insight_experiments VALUES(?,?,?,?,?,?,NULL,NULL)',
      [id,owner,revision,JSON.stringify(p),created,approval]);
    return {id,approval,plan:visible(p)};
  }
  private async adjust(i:z.infer<typeof adjust>,study:Study,p:Plan,owner:string){
    const jobs=await this.jobs(study);
    if(!jobs.length||jobs.some(j=>!j.receipt))invalid('先完成本轮实验，再创建独立的新版本。');
    if(i.kind==='rollback'){
      if(!p.change) return invalid('首版没有可回退的上一个实验版本。');
      p=parse(await this.study(p.change.parent,owner));
    }else if(i.kind==='frequency'){
      if(p.comparison!=='hint')invalid('只支持在单条提示实验中关闭自动提示，主动检索保留。');
      if(!i.value||!['1','2','4','8','16','32','64','128'].includes(i.value))return invalid('提示间隔应为 1、2、4、8、16、32、64 或 128 题。');
      p.every=Number(i.value);
    }else if(i.kind==='scope'){
      const cases=p.cases.filter(c=>c.type===i.value);
      if(!cases.length)invalid('请选择本轮已有的任务类型。');
      p.cases=cases;
    }else if(i.kind==='rewrite'){
      if(!i.target||!i.value||!p.assets[i.target])return invalid('请选择已有的实验资产并输入新内容。');
      p.assets[i.target]=i.value;
    }
    p.change={parent:study.id,reason:i.reason,kind:i.kind};
    return this.preview(p,owner,study.revision);
  }
  private async receive(i:Extract<Command,{action:'submit'}>,s:Study,p:Plan,jobs:Job[],stopped:string|null){
    const job=jobs.find(j=>j.id===i.runId);
    if(!job||job.issued===null)throw new MindPondError('not_found','本次运行没有领取记录。');
    const o=i.observation,receipt=digest(o);
    if(job.receipt){
      if(job.receipt!==receipt)throw new MindPondError('idempotency_conflict','相同运行编号已登记不同回执。');
      return {recorded:true,replayed:true};
    }
    if((o.outcome==='answer')!==(o.answer!==undefined))invalid('只有提交答案时提供 answer。');
    const {session,workspace,answer,...result}=o;
    const sessionHash=digest([s.owner,session]),workspaceHash=digest([s.owner,workspace]);
    const used=await this.db.get('SELECT 1 FROM insight_trials WHERE session_hash=? OR workspace_hash=?',[sessionHash,workspaceHash]);
    const issue=stopped??(o.productionRisk?'production_risk':o.answerLeak?'answer_leak':
      !o.clean||used?'reused_context':o.packetHash!==packet(s,p,job).packetHash?'wrong_packet':
      digest(o.env)!==digest(p.env)?'different_environment':
      o.costMicrousd==null||o.totalTokens==null||!o.includesOverhead?'unknown_usage':
      o.costMicrousd>p.limits.costMicrousd||o.totalTokens>p.limits.tokens?'over_budget':
      o.outcome==='interrupted'?'interrupted':null);
    const {salt,sealed}=p.cases[job.idx];
    const passed=issue?null:Number(o.outcome==='answer'&&digest({salt,answer})===sealed);
    await this.db.run('UPDATE insight_trials SET receipt=?,result=?,passed=?,invalid=?,session_hash=?,workspace_hash=? WHERE id=?',
      [receipt,JSON.stringify(result),passed,issue,sessionHash,workspaceHash,job.id]);
    if(issue&&issue!=='interrupted')
      await this.db.run('UPDATE insight_experiments SET stopped=coalesce(stopped,?) WHERE id=?',[issue,s.id]);
    return {recorded:true,invalid:issue};
  }
  async run(value:unknown,ctx:TrustedCallContext){
    if(!ctx?.operator||!ctx.principal||!(ctx.expiresAt>this.clock()))throw unavailable();
    const i=command.parse(value);
    return this.write(async()=>{
      const now=this.clock(),owner=ctx.principal;
      if(!(ctx.expiresAt>now))throw unavailable();
      const policy=await recordingPolicy(this.db);
      if(i.action==='list'){
        const studies=policy.mode==='off'?[]:await this.db.all<Study[]>('SELECT * FROM insight_experiments WHERE owner=? AND revision=? ORDER BY created DESC LIMIT 50',[owner,policy.revision]);
        return {mode:policy.mode,studies:studies.map(s=>({id:s.id,title:parse(s).title,approved:s.approved,created:s.created,stopped:s.stopped}))};
      }
      if(i.action==='preview'){
        if(policy.mode==='off')throw unavailable();
        return this.preview(seal(i.plan),owner,policy.revision);
      }
      const s=await this.study(i.id,owner),p=parse(s);
      const expired=deadline(s,p);
      const stop=s.stopped??(policy.mode==='off'||policy.revision!==s.revision?'policy_changed':
        expired!==null&&now>=expired?'deadline':null);
      if(i.action==='stop'){
        await this.db.run("UPDATE insight_experiments SET stopped=coalesce(stopped,'user') WHERE id=?",[s.id]);
        return {stopped:true};
      }
      if(i.action==='report'){
        if(policy.mode==='off'||policy.revision!==s.revision)throw unavailable();
        const jobs=await this.jobs(s);
        const complete=jobs.length>0&&jobs.every(j=>j.receipt);
        const unblind=new Set(jobs.filter(j=>j.receipt&&jobs.some(t=>t.arm!==j.arm&&t.idx===j.idx&&t.receipt)).map(j=>j.idx));
        return {id:s.id,approved:s.approved,stopped:complete?s.stopped:stop,deadline:expired,plan:visible(p),
          ...(s.approved===null&&!stop?{approval:s.approval}:{}),
          summary:summary(p,jobs),byType:[...new Set(p.cases.map(c=>c.type))].map(type=>summary(p,jobs,type)),
          trials:jobs.map(j=>({id:j.id,caseNumber:j.idx+1,issued:j.issued,invalid:verdict(j),
            ...(j.result?{result:JSON.parse(j.result),...(unblind.has(j.idx)?
              {passed:verdict(j)?null:j.passed===1,arm:armName(p,j.arm)}:{})}:
              j.issued!==null&&!stop?{packet:packet(s,p,j)}:{})}))};
      }
      if(i.action==='submit'&&(policy.mode==='off'||policy.revision!==s.revision))throw unavailable();
      if(i.action==='submit')return this.receive(i,s,p,await this.jobs(s),stop);
      if(i.action==='adjust'){
        if(policy.mode==='off'||policy.revision!==s.revision)throw unavailable();
        return this.adjust(i,s,p,owner);
      }
      if(stop)throw new MindPondError('stale_version','实验已停止、过期或授权已变更。');
      if(i.action==='approve'){
        if(i.approval!==s.approval)throw unavailable();
        if(s.approved!==null)return {approved:s.approved,replayed:true};
        await this.db.run('UPDATE insight_experiments SET approved=? WHERE id=?',[now,s.id]);
        for(let n=0;n<p.cases.length;n++){
          const first=randomInt(2);
          for(const arm of [first,1-first])await this.db.run(
            'INSERT INTO insight_trials(id,study,idx,arm,position) VALUES(?,?,?,?,?)',
            [randomUUID(),s.id,n,arm,n*2+Number(first!==arm)]);
        }
        return {approved:now};
      }
      if(s.approved===null)throw unavailable();
      const jobs=await this.jobs(s);
      if(jobs.some(j=>j.reused))throw unavailable();
      const replay=await this.db.get<Job>('SELECT * FROM insight_trials WHERE study=? AND claim_key=?',[s.id,i.key]);
      if(replay)return replay.receipt?{recorded:true}:{packet:packet(s,p,replay),replayed:true};
      if(jobs.filter(j=>j.issued!==null&&!j.receipt).length>=p.limits.concurrency)
        throw new MindPondError('temporarily_unavailable','并发名额已满，先登记在途回执。');
      const next=jobs.find(j=>j.issued===null);
      if(!next)return {finished:true};
      await this.db.run('UPDATE insight_trials SET issued=?,claim_key=? WHERE id=?',[now,i.key,next.id]);
      return {packet:packet(s,p,next)};
    });
  }
}

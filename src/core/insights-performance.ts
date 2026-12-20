/** B01–B04. Management-only projections, never called on the execution path. */
import type {Database} from 'sqlite';
import {z} from 'zod';
import type {GraphMemory} from './graph-memory.js';
import type {TrustedCallContext} from './trust.js';
import {recordingPolicy} from './task-recording.js';
import {digest,stableJSON} from './growth.js';
import {MindPondError} from './errors.js';
import {productionSamples,setup,type Sample} from './insights-performance-data.js';

const int=z.number().int().nonnegative(),percent=int.max(100);
const choice=z.enum(['quality','cost','autonomy','balanced','custom']);
const presets={quality:[1,0,0],cost:[2,7,1],autonomy:[3,0,7],balanced:[5,3,2]};
const rules=z.object({
  strategy:choice,minSamples:int.min(2).max(500),minCoverage:percent,minPass:percent,
  weights:z.tuple([percent,percent,percent])
}).strict().refine(x=>x.strategy!=='custom'||x.weights.some(Boolean),'请选择至少一个评价维度。');
type Rules=z.infer<typeof rules>;
const defaults:Rules={strategy:'quality',minSamples:5,minCoverage:80,minPass:85,weights:[50,30,20]};
const key=z.string().trim().min(1).max(160);
const scope={days:int.max(3650).default(30),officeId:key.optional(),onlyMembers:z.boolean().optional()};
const request=z.discriminatedUnion('action',[
  z.object({action:z.literal('summary'),...scope,policyRevision:int.optional()}).strict(),
  z.object({action:z.literal('configure'),rules,expectedRevision:int,recordingRevision:int}).strict(),
  z.object({action:z.literal('annotate'),uid:z.string().regex(/^task_[a-f0-9]{32}$/),
    version:int.positive(),expectedRevision:int,recordingRevision:int,key,kind:z.enum([
      'error','corrected','supervision','clarification','authorization','dependency']),
    category:key.max(64),reference:key}).strict(),
  z.object({action:z.literal('pin'),...scope,policyRevision:int,hash:z.string().length(64)}).strict(),
  z.object({action:z.literal('history'),id:z.string().length(64)}).strict()
]);
type Request=z.infer<typeof request>;
const stale=()=>new MindPondError('stale_version','记录、策略或授权发生变化，请刷新统计后再试。');
const ratio=(x:number,total:number)=>total?x/total:null;
function stats(items:(boolean|null)[]){
  const count=items.filter(x=>x!=null).length,passed=items.filter(Boolean).length;
  if(!count)return {count,passed,rate:null,interval:null};
  const z=1.96,p=passed/count,a=z*z/count;
  const center=(p+a/2)/(1+a),half=z*Math.sqrt((p*(1-p)+a/4)/count)/(1+a);
  return {count,passed,rate:p,interval:[Math.max(0,center-half),Math.min(1,center+half)]};
}
function groups<T>(rows:T[],key:(t:T)=>string){
  const map=new Map<string,T[]>();
  for(const row of rows){
    const k=key(row);
    if(!map.has(k))map.set(k,[]);
    map.get(k)!.push(row);
  }
  return [...map.values()];
}
const scenario=(r:Sample)=>digest([r.labels,r.templateHash,r.officeId,r.guided]);
const identity=(r:Sample)=>digest([scenario(r),r.roleId,r.roleRevision,r.host,r.client,r.model,r.mixed]);
const count=(rows:Sample[],predicate:(r:Sample)=>boolean)=>rows.filter(predicate).length;
const sum=(rows:Sample[],value:(r:Sample)=>number)=>rows.reduce((n,r)=>n+value(r),0);
function totals(items:Sample[]){
  const rows=items.filter(r=>r.eligible);
  const final=stats(rows.map(r=>r.final)),first=stats(rows.map(r=>r.first));
  const autonomous=stats(rows.map(r=>r.first===null||r.final===null?null:r.first&&r.final&&!r.reworked&&r.version===1&&
    !r.notes.some(n=>n.kind==='supervision'||n.kind==='error')));
  const durations=items.flatMap(r=>r.activeMs==null?[]:[r.activeMs]).sort((a,b)=>a-b);
  const middle=Math.floor(durations.length/2);
  const activeMedianMs=durations.length?(durations[middle]+durations[Math.floor((durations.length-1)/2)])/2:null;
  const known=items.filter(r=>r.usage.records);
  const cash=known.filter(r=>r.usage.reportedMicrousd!==null);
  const estimate=known.filter(r=>r.usage.estimatedMicrousd!==null);
  const ratings=groups(rows.flatMap(r=>r.ratings.filter(x=>x.score!=null)),x=>x.name)
    .map(group=>({name:group[0].name,count:group.length,mean:group.reduce((s,r)=>s+r.score!,0)/group.length}));
  return {tasks:items.length,activeMedianMs,activeSamples:durations.length,eligible:rows.length,final,first,autonomous,ratings,
    coverage:ratio(final.count,rows.length),unreviewed:rows.length-final.count,
    reworked:count(rows,r=>r.reworked),lateReturns:count(rows,r=>r.lateReturn),
    packet:count(rows,r=>r.proof==='packet'),reference:count(rows,r=>r.proof==='reference'),
    overrides:count(rows,r=>r.proof==='override'),human:count(rows,r=>r.reviewer==='human'),
    gateFailed:count(rows,r=>r.gateFailed),gateMissing:count(rows,r=>r.gateMissing),
    attempts:sum(items,r=>r.attempts),knownTokens:sum(known,r=>r.usage.knownTokens),
    withTokens:count(known,r=>r.usage.known>0),complete:count(known,r=>r.usage.completeTokens!==null),
    reported:cash.length?sum(cash,r=>r.usage.reportedMicrousd!):null,
    estimated:estimate.length?sum(estimate,r=>r.usage.estimatedMicrousd!):null,
    fullCost:rows.length&&rows.every(r=>r.costKnown)?sum(rows,r=>r.usage.reportedMicrousd!)/rows.length:null};
}
function compare(samples:Sample[],policy:Rules){
  const [quality,cost,autonomy]=policy.strategy==='custom'?policy.weights:presets[policy.strategy];
  const result=groups(samples,identity).map(rows=>{
    const r=rows[0];
    const metrics=totals(rows),reasons:string[]=[];
    if(!rows.every(item=>item.active))reasons.push('角色不在岗');
    if(!r.labels.difficulty||!r.labels.risk||!r.labels.specialty||!r.labels.workType)reasons.push('分类不全');
    if(r.mixed||!r.model||!r.roleRevision||!r.host)reasons.push('执行环境混合或缺失');
    if(metrics.final.count<policy.minSamples)reasons.push('样本少');
    if((metrics.coverage??0)*100<policy.minCoverage)reasons.push('验收率不足');
    if(metrics.final.rate!==null&&metrics.final.rate*100<policy.minPass)reasons.push('通过率低于底线');
    if(metrics.gateFailed||metrics.gateMissing||metrics.overrides)reasons.push('必过项或核验未满足');
    if(cost&&metrics.fullCost==null)reasons.push('账单或尝试用量不完整');
    if(autonomy&&(metrics.autonomous.count<policy.minSamples||metrics.autonomous.count*100<metrics.eligible*policy.minCoverage))reasons.push('自主性证据少');
    return {id:identity(r),scenario:scenario(r),labels:r.labels,officeId:r.officeId,template:r.template,
      templateVersion:r.templateVersion,roleId:r.roleId,name:r.roleName,roleRevision:r.roleRevision,
      client:r.client,host:r.host,model:r.model,metrics,reasons,score:null as number|null};
  });
  const cohorts=groups(result,r=>r.scenario);
  for(const cohort of cohorts){
    const valid=cohort.filter(r=>!r.reasons.length);
    if(valid.length<2){for(const r of valid)r.reasons.push('无同条件对照');continue;}
    const ceiling=cost?Math.max(...valid.map(r=>r.metrics.fullCost!)):0;
    for(const group of valid){
      const m=group.metrics;
      const economy=ceiling?1-m.fullCost!/ceiling:1;
      const score=(quality*m.final.interval![0]+cost*economy+autonomy*(m.autonomous.interval?.[0]??0))/(quality+cost+autonomy);
      group.score=Math.round(1000*score)/10;
    }
  }
  return cohorts.flatMap(c=>c.sort((a,b)=>(b.score??-1)-(a.score??-1)));
}
function problems(samples:Sample[]){
  const all=samples.flatMap(sample=>sample.notes.map(note=>({sample,note})));
  return groups(all,r=>stableJSON([r.sample.roleId,scenario(r.sample),r.note.category])).map(batch=>{
    const {sample:r,note:n}=batch[0];
    const errors=batch.filter(x=>x.note.kind==='error');
    const fixed=Math.max(0,...batch.filter(x=>x.note.kind==='corrected').map(x=>x.note.at));
    const peer=samples.filter(x=>x.eligible&&x.roleId===r.roleId&&scenario(x)===scenario(r));
    return {roleId:r.roleId,name:r.roleName,labels:r.labels,category:n.category,
      occurrences:new Set(errors.map(x=>x.sample.uid)).size,
      reasons:batch.map(x=>x.note.kind),fixedAt:fixed||null,
      before:stats(peer.filter(x=>!fixed||x.at<=fixed).map(x=>x.final)),
      after:stats(peer.filter(x=>fixed&&x.at>fixed).map(x=>x.final))};
  }).sort((a,b)=>b.occurrences-a.occurrences);
}
function meters(samples:Sample[]){
  return groups(samples.flatMap(s=>s.meters),m=>JSON.stringify([m.model,m.meter,m.phase,m.source])).map(batch=>{
    const {model,meter,phase,source}=batch[0];
    const known=batch.filter(b=>b.reportedMicrousd!==null);
    return {model,meter,phase,source,records:batch.reduce((n,b)=>n+b.records,0),
      tokens:batch.some(b=>b.known)?batch.reduce((n,b)=>n+b.knownTokens,0):null,
      reported:known.length?known.reduce((n,b)=>n+b.reportedMicrousd!,0):null,
      missing:batch.reduce((n,b)=>n+b.missingCostEntries,0)};
  });
}
type Transaction=<T>(fn:()=>Promise<T>)=>Promise<T>;
export class PerformanceInsights{
  constructor(private db:Database,_graph:GraphMemory,private write:Transaction,private clock:()=>number,private read:Transaction=write){}
  async init(){
    await setup(this.db);
    await this.db.run('INSERT OR IGNORE INTO performance_policy VALUES(0,?,?)',[stableJSON(defaults),this.clock()]);
  }
  private async annotate(i:Extract<Request,{action:'annotate'}>){
    const target=await this.db.get(`SELECT t.source_revision,d.version FROM task_current t
      JOIN task_deliveries d USING(uid) JOIN performance_windows w USING(uid,version)
      WHERE t.uid=? AND w.window_id=? ORDER BY d.version DESC LIMIT 1`,[i.uid,i.recordingRevision]);
    if(!target||target.source_revision!==i.expectedRevision||target.version!==i.version)throw stale();
    const prior=await this.db.get('SELECT * FROM performance_annotations WHERE uid=? AND key=?',[i.uid,i.key]);
    if(prior){
      if(prior.kind!==i.kind||prior.category!==i.category||prior.reference!==i.reference||
        prior.window_id!==i.recordingRevision||prior.version!==i.version)throw new MindPondError('idempotency_conflict','该标注编号已用于其他记录。');
      return {replayed:true};
    }
    await this.db.run('INSERT INTO performance_annotations VALUES(?,?,?,?,?,?,?,?)',
      [i.uid,i.version,i.recordingRevision,i.key,i.kind,i.category,i.reference,this.clock()]);
    return {replayed:false};
  }
  run(body:unknown,ctx:TrustedCallContext){
    if(!ctx?.operator||!(ctx.expiresAt>this.clock()))return Promise.reject(new MindPondError('scope_denied','请使用当前管理会话。'));
    const i=request.parse(body);
    return (i.action==='summary'||i.action==='history'?this.read:this.write)(async()=>{
      if(!ctx?.operator||!(ctx.expiresAt>this.clock()))throw new MindPondError('scope_denied','请使用当前管理会话。');
      const recording=await recordingPolicy(this.db);
      if(recording.mode==='off'){
        if(i.action==='summary')return {recording};
        throw new MindPondError('scope_denied','请先开启任务效能记录。');
      }
      const versions=await this.db.all<{revision:number;rules:string;at:number}[]>(
        'SELECT * FROM performance_policy ORDER BY revision DESC LIMIT 100');
      const current=versions[0].revision;
      if(i.action==='configure'||i.action==='annotate'){
        if(i.recordingRevision!==recording.revision)throw stale();
        if(i.action==='annotate')return this.annotate(i);
        if(current!==i.expectedRevision)throw stale();
        await this.db.run('INSERT INTO performance_policy VALUES(?,?,?)',[current+1,stableJSON(i.rules),this.clock()]);
        return {revision:current+1};
      }
      if(i.action==='history'){
        const saved=await this.db.get('SELECT report FROM performance_reports WHERE id=? AND window_id=?',[i.id,recording.revision]);
        if(!saved)throw new MindPondError('not_found','此报告已不可用。');
        return JSON.parse(saved.report);
      }
      const chosen=versions.find(v=>v.revision===(i.policyRevision??current));
      if(!chosen||i.onlyMembers&&!i.officeId)throw stale();
      const policy=rules.parse(JSON.parse(chosen.rules));
      const at=this.clock(),{samples,limited,roots}=await productionSamples(this.db,i,at,recording.revision);
      const report={recording,revision:chosen.revision,policy,days:i.days,limited,totals:totals(samples),
        groups:compare(samples,policy),problems:problems(samples),meters:meters(samples)};
      const hash=digest([report,roots,samples.map(r=>[r.uid,r.sourceRevision,r.version,r.revision])]);
      if(i.action==='pin'){
        if(hash!==i.hash)throw stale();
        const payload=JSON.stringify({...report,at});
        if(Buffer.byteLength(payload)>1_000_000)throw new MindPondError('material_over_budget','报告过大，请缩短时间范围。');
        await this.db.run('INSERT OR IGNORE INTO performance_reports VALUES(?,?,?,?,?)',[hash,recording.revision,at,roots,payload]);
        await this.db.run('DELETE FROM performance_reports WHERE id NOT IN (SELECT id FROM performance_reports ORDER BY at DESC LIMIT 12)');
        return {id:hash};
      }
      const history=i.officeId?[]:await this.db.all('SELECT id,at FROM performance_reports WHERE window_id=? ORDER BY at DESC',[recording.revision]);
      return {...report,at,hash,current,versions:versions.map(v=>v.revision),history,
        annotations:i.onlyMembers?[]:samples.flatMap(r=>r.notes),tasks:i.onlyMembers?[]:samples.map(r=>({uid:r.uid,version:r.version,sourceRevision:r.sourceRevision,
          name:r.roleName,at:r.at,eligible:r.eligible,final:r.final,first:r.first,
          warnings:r.warnings,labels:r.labels,revision:r.revision}))};
    });
  }
}

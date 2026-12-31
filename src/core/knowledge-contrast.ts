import {localText} from './usage-context.js';
import {situationSchema,type Situation} from './episodes/model.js';
import {digest} from './growth.js';

// Manager-side comparison of the *same revision*. Never compare free text
// semantically or treat a missing key as the opposite of a known condition.
type Choice='used'|'rejected';
type Observation={disposition:Choice;task:string|null;recallId:string;taskTitle?:string;focused?:number;
  reason:string;context?:string;outcome:string;issue?:string;fit?:string;checkedAction?:string;situation:string|null};
type Row=Omit<Observation,'situation'>&{facts:Situation};
function fields(a:Row,b:Row){
  const left=new Map(a.facts.map(c=>[c.key,c.value]));
  const right=new Map(b.facts.map(c=>[c.key,c.value]));
  const keys=[...new Set([...left.keys(),...right.keys()])].sort();
  return keys.map(key=>{
    const used=left.get(key),rejected=right.get(key);
    const status=!used||!rejected?'missing':used===rejected?'same':'different';
    return {key,used,rejected,status};
  }).sort((u,v)=>u.status.localeCompare(v.status,'en'));
}

function pair(used:Row,rejected:Row){
  const rows=fields(used,rejected);
  const count=(k:string)=>rows.filter(r=>r.status===k).length;
  const registered=used.task?.startsWith('task:')&&rejected.task?.startsWith('task:');
  const relation:'same'|'distinct'|'unverified'=registered?(used.task===rejected.task?'same':'distinct'):'unverified';
  // Prefer directly comparable cases, then independent work and more common
  // ground. Recency of the inputs breaks remaining ties. These priorities
  // select a pair to inspect. They never change search weights or eligibility.
  const score=[+(count('different')>0),+(relation==='distinct'),+(used.task!==rejected.task),
    count('same'),-count('missing'),-count('different')];
  return {used,rejected,rows,relation,score};
}
function prefer(next:number[],prior:number[]){
  const i=next.findIndex((v,i)=>prior[i]!==v);
  return i!==-1&&next[i]>prior[i];
}
function prepare(row:Observation):Row{
  const {situation,...rest}=row;
  const facts=situationSchema.safeParse(JSON.parse(situation??'[]'));
  return {...rest,facts:facts.success?facts.data:[]};
}
function visible(row:Row){
  return {outcome:row.outcome,reason:localText(row.reason,200),issue:row.issue||undefined,fit:row.fit||undefined,
    ...(row.checkedAction?{checkedAction:localText(row.checkedAction,96)}:{}),context:localText(row.context,120)};
}
const names={same:'同一登记任务',distinct:'不同登记任务',unverified:'任务独立性未确认'};
const labels:Record<string,string>={different:'不同',same:'相同',missing:'仅一侧记录'};

// The manager can inspect both original calls. The optional curator grant
// contains only the exact bounded preview, never its private links or labels.
export function compareReports(space:string,source:string,records:Observation[],anchor?:number){
  const a=records.filter(r=>r.disposition==='used').map(prepare);
  const b=records.filter(r=>r.disposition==='rejected').map(prepare);
  let best:ReturnType<typeof pair>|undefined;
  for(const used of a)for(const rejected of b){
    if(used.recallId===rejected.recallId||(anchor!==undefined&&!used.focused&&!rejected.focused))continue;
    const option=pair(used,rejected);
    if(!best||prefer(option.score,best.score))best=option;
  }
  if(!best)return;
  const {used,rejected,rows,relation}=best;
  const desc=names[relation];
  const left=visible(used),right=visible(rejected);
  const lines=['同版使用对照（'+desc+'，均为自报，差异未证明原因）',
    '采用 · '+JSON.stringify(left),'未采用 · '+JSON.stringify(right)];
  let count=0;
  for(const {key,used,rejected,status} of rows){
    const line=labels[status]+' · '+JSON.stringify({key,used,rejected});
    if(lines.join('\n').length+line.length>1600)break;
    lines.push(line);count++;
  }
  if(!rows.length)lines.push('两次检索均未记录结构化条件。');
  if(count<rows.length)lines.push('另有 '+(rows.length-count)+' 个条件未列出，缺失信息不可推断。');
  const text=lines.join('\n');
  const receipts={used:used.recallId,rejected:rejected.recallId};
  const titles={used:localText(used.taskTitle,80),rejected:localText(rejected.taskTitle,80)};
  const focus=used.focused?'used':rejected.focused?'rejected':undefined;
  return {text,fingerprint:digest({space,source,receipts,text}),receipts,rows,relation:desc,used:left,rejected:right,
    titles,...(focus?{focus,compareFrom:anchor}:{})};
}

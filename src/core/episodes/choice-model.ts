import type {Situation} from './model.js';

// Retrospective experiment only. Nothing here is consumed by retrieval,
// written to the graph, or sent to the calling agent.
export type Option={link:string;prior:number;strength:number;cue:string;receipt:string};
type Decision={at:number;selected:string};
export type Encounter={
  group:string;task:string;opened:number;root:string;cue:string;situation:Situation;
  first:Option;later:Option;decision?:Decision;
};
type Observation=Encounter&{decision:Decision};
type Sample={
  opened:number;root:string;cue:string;situation:Situation;
  first:string;later:string;firstReceipt:string;laterReceipt:string;verifiedBy?:string;prior:number;estimate:number;
  earlier:number;wins:number;losses:number;changed:boolean;result:'first'|'later'|'unknown'|'conflict';
  sources:string[];
};

// An independent observation is one choice per task per pair. Repeating an
// answer never refreshes its age. Contradictions cancel only after both
// reports are available. Never use reports tied with the next read's clock.
function decision(visits:Encounter[],before:number){
  let first:Observation|undefined;
  for(const v of visits){
    if(!v.decision||v.opened>=before||v.decision.at>=before)continue;
    if(first&&first.decision.selected!==v.decision.selected)return 'conflict';
    if(!first||v.decision.at<first.decision.at)first={...v,decision:v.decision};
  }
  return first;
}

// The reviewed prior has mass 2. Even unanimous repeated choices can only
// earn the later option less than half a virtual positive vote in this pair.
// A rejection is never treated as evidence of harm.
function forecast(row:Encounter,history:Observation[],halfLifeDays:number){
  let support=0,mass=0,wins=0;
  const sources:string[]=[];
  for(const v of history){
    const age=(row.opened-v.decision.at)/86400000;
    const w=halfLifeDays?2**(-age/halfLifeDays):1;
    const won=v.decision.selected===row.later.link;
    mass+=w;
    support+=won?w:-w;
    if(won){
      wins++;
      if(v.later.link===row.later.link)sources.push(v.root);
    }
  }
  const credit=sources.length>=2&&support>=2 ? .5*support/(2+mass) : 0;
  const prior=row.later.prior;
  const estimate=(2*prior+credit)/(2+credit);
  // Preserve the eligibility, attention, depth and condition multiplier.
  // A tie, including round-off, keeps the existing order.
  const changed=credit>0&&row.later.strength*(estimate/prior)>row.first.strength+1e-12;
  return {prior,estimate,earlier:history.length,wins,losses:history.length-wins,changed,sources:sources.slice(0,2)};
}

export function replayChoices(rows:Encounter[],halfLifeDays:number){
  const groups=new Map<string,Map<string,Encounter[]>>();
  const counts={tasks:0,retries:0,choices:0,conflicts:0,adjusted:0,switched:0,gains:0,losses:0,baseline:0,predicted:0};
  const samples:Sample[]=[];
  for(const row of rows){
    if(!groups.has(row.group))groups.set(row.group,new Map());
    const jobs=groups.get(row.group)!;
    if(!jobs.has(row.task))jobs.set(row.task,[]);
    jobs.get(row.task)!.push(row);
  }
  for(const jobs of groups.values()){
    // rows are in receipt sequence order. Predict just once per task at its
    // first comparable retrieval. A delayed answer can verify that forecast,
    // but cannot be used for a prediction made before the answer arrived.
    const past:Encounter[][]=[];
    for(const visits of jobs.values()){
      const row=visits[0];
      counts.tasks++;
      counts.retries+=visits.length-1;
      const history=past.flatMap(previous=>{
        const d=decision(previous,row.opened);
        return d&&d!=='conflict'?[d]:[];
      }).sort((a,b)=>b.decision.at-a.decision.at).slice(0,8);
      const prediction=forecast(row,history,halfLifeDays);
      const d=decision(visits,Infinity);
      const result=!d?'unknown':d==='conflict'?'conflict':d.decision.selected===row.later.link?'later':'first';
      if(prediction.estimate>prediction.prior)counts.adjusted++;
      if(prediction.changed)counts.switched++;
      if(result==='conflict')counts.conflicts++;
      if(result==='first'||result==='later'){
        counts.choices++;
        if(result==='first')counts.baseline++;
        if(prediction.changed===(result==='later'))counts.predicted++;
        if(prediction.changed)result==='later'?counts.gains++:counts.losses++;
      }
      samples.push({opened:row.opened,root:row.root,cue:row.cue,situation:row.situation,
        first:row.first.cue,later:row.later.cue,firstReceipt:row.first.receipt,laterReceipt:row.later.receipt,
        ...(d&&d!=='conflict'&&d.root!==row.root?{verifiedBy:d.root}:{}),...prediction,result});
      past.push(visits);
    }
  }
  samples.sort((a,b)=>Number(b.changed)-Number(a.changed)||b.opened-a.opened);
  return {...counts,samples:samples.slice(0,12)};
}

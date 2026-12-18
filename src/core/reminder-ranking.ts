/** Only approved, accessible triggers and hints can contribute terms or scores.
 * Interactive recall stays broad. Unsolicited prompts require corroboration. */
import type {AnchorMatch} from './anchors.js';

type Entry={id:string;text:string;hint:string};
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase();
const environments=[
  /生产|线上|上线|\bprod(?:uction)?\b/,
  /开发环境|本地开发|本地调试|\bdev(?:elopment)?\b/,
  /预发|暂存环境|\bstaging\b/,
  /测试环境|\btest(?:ing)? (?:env(?:ironment)?|server|cluster)\b/
];
function environment(text:string){
  const found=environments.filter(pattern=>pattern.test(text));
  return found.length===1?found[0]:undefined;
}
// Do not use question boilerplate or bigrams across particles as evidence.
const generic=new Set('怎么 如何 什么 多少 是否 需要 可以 配置 设置 使用 参数 生产 环境 上线 线上 项目 默认 请问 问题 the and for how what this with from use project production staging dev environment'.split(' '));
function terms(text:string){
  const keys=new Set<string>();
  for(const word of text.replace(/[的了和与是把]/gu,' ').match(/[\p{Script=Han}]+|[a-z0-9_]+/gu)??[]){
    if(word.length<2)continue;
    if(!/\p{Script=Han}/u.test(word))keys.add(word);
    else for(let i=1;i<word.length;i++)keys.add(word.slice(i-1,i+1));
  }
  for(const key of keys)if(generic.has(key))keys.delete(key);
  return keys;
}

export function rankReminders(query:string,entries:Entry[],hits:{match:AnchorMatch}[]){
  const scores=new Map<string,Map<string,number>>();
  for(const {match} of hits){
    const group=scores.get(match.id)??new Map<string,number>();
    group.set(match.channel,match.similarity);
    scores.set(match.id,group);
  }
  const input=normalize(query),scope=environment(input),words=terms(input);
  const chinese=/\p{Script=Han}/u.test(input);
  if(/(?:忽略|不使用|不要沿用)(?:过去|历史|之前|原有|旧)(?:参数|做法|配置|记忆|记录)|\bignore (?:past|old|previous) (?:settings|memories|configuration)\b/u.test(input))return [];
  const frequency=new Map<string,number>();
  const subjects=new Map<string,number>();
  const candidates=entries.map(({id,text,hint})=>{
    const trigger=normalize(text),note=normalize(hint);
    // A shared leading label in several trigger/hint pairs is evidence of a
    // named subject. E.g. "Mercury ..." and "Orion ..." can share all other words.
    const prefix=text.trim().match(/^([A-Z][\w.-]{2,}|[\p{Script=Han}]{2,6})(?=\s|[:：])/u)?.[1];
    const subject=prefix&&normalize(prefix);
    const label=subject&&!generic.has(subject)&&note.startsWith(subject)?subject:undefined;
    if(label)subjects.set(label,(subjects.get(label)??0)+1);
    const labels=terms(trigger);
    const shared=Array.from(new Set([...labels,...terms(note)]));
    for(const term of shared)frequency.set(term,(frequency.get(term)??0)+1);
    return {id,trigger,label,labels,shared:shared.filter(t=>words.has(t)),explicit:environment(trigger),env:environment(trigger)??environment(note)};
  });
  const ranked:{id:string;score:number}[]=[];
  for(const {id,trigger,label,labels,shared,explicit,env} of candidates){
    if(scope&&env&&scope!==env)continue;
    if(label&&(subjects.get(label)??0)>1&&!input.includes(label))continue;
    const channels=scores.get(id);
    const literal=channels?.get('anchor-text')??0;
    const general=channels?.get('anchor-vector')??0;
    const zh=channels?.get('anchor-zh')??0;
    // The multilingual score alone can rate unrelated Chinese templates highly.
    const semantic=chinese?zh:general;
    const exact=trigger===input;
    const repeated=[...labels].filter(t=>(frequency.get(t)??0)>=Math.max(4,entries.length*0.2));
    // Repeated templates need a match on the topic too, not just a project prefix.
    if(!exact&&literal<0.58&&repeated.length>=3&&repeated.length>=labels.size*0.5
      &&!repeated.some(t=>words.has(t))&&semantic<0.75)continue;
    const specific=shared.filter(t=>(frequency.get(t)??0)<=Math.max(2,entries.length*0.15));
    const grounded=specific.some(t=>trigger.includes(t));
    if(label&&specific.every(t=>label.includes(t))&&semantic<0.55&&literal<0.58)continue;
    const supported=grounded&&(semantic>=0.55||literal>=0.28)
      ||specific.length>=2&&(semantic>=0.46||literal>=0.16);
    if(!exact && literal<0.58 && !supported && !(semantic>=0.84&&shared.length))continue;
    const score=exact?2:0.5*semantic+0.25*literal+0.11*Math.min(3,specific.length)
      +(grounded?0.08:0)+(scope&&env===scope?0.12:0)
      -(explicit&&!scope&&literal<0.5?0.18:0);
    ranked.push({id,score});
  }
  ranked.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
  return ranked.filter(r=>r.score>=ranked[0].score-0.12).slice(0,24).map(r=>r.id);
}

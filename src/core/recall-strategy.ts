import type {SearchResult,MemoryQuery} from './graph-memory.js';
import {MindPondError} from './errors.js';

export type TimeWindow={from:number;until:number;field?:'createdAt'|'updatedAt'};
export function recallWindow(q:MemoryQuery,now:number):TimeWindow|undefined {
  const range=q.preferTime;
  if(range!==undefined){
    if(!range||!Number.isSafeInteger(range.from)||!Number.isSafeInteger(range.until)||range.from<0||
        range.until<=range.from||!['createdAt','updatedAt'].includes(range.field??'createdAt'))
      throw new MindPondError('invalid_input','preferTime requires Unix milliseconds from < until, field createdAt or updatedAt');
    return range;
  }
  const text=q.query??'';
  const field=/更新|修改|updated|edited/i.test(text)?'updatedAt':'createdAt';
  const date=text.match(/\b(20\d\d)[年/-](\d{1,2})[月/-](\d{1,2})(?:日|(?!\d))/);
  if(date){
    const day=new Date(+date[1],+date[2]-1,+date[3]);
    if(day.getFullYear()===+date[1]&&day.getMonth()===+date[2]-1&&day.getDate()===+date[3])
      return {from:+day,until:day.setDate(day.getDate()+1),field};
  }
  const relative=text.match(/昨天|今天|上周|本周|\b(today|yesterday|last week|this week)\b/i)?.[0].toLowerCase();
  if(!relative)return;
  const start=new Date(now);start.setHours(0,0,0,0);
  const week=/周|week/.test(relative);
  if(week)start.setDate(start.getDate()-(start.getDay()+6)%7);
  if(/昨天|yesterday|上周|last week/.test(relative))start.setDate(start.getDate()-(week?7:1));
  return {from:+start,until:start.setDate(start.getDate()+(week?7:1)),field};
}

// Keep literal diagnostics, paths and version spellings as a separate entrance.
export function literalTerms(text:string){
  const terms=new Set<string>();
  for(const word of text.match(/[a-zA-Z0-9_./-]{3,128}/g)??[]){
    const term=word.replace(/^[.-]+|[.\/-]+$/g,'');
    if(term.length>=3&&(/[A-Z]{4,}/.test(term)||/[a-zA-Z]/.test(term)&&/[0-9._/-]/.test(term)||/^\d+\.\d+\.\d+$/.test(term)))terms.add(term.toLowerCase());
  }
  const all=[...terms];return all.length<=12?all:[...all.slice(0,6),...all.slice(-6)];
}

export function literalMatches(content:string,terms:string[]){
  if(!terms.length)return [];
  const words=new Set(content.toLowerCase().match(/[a-z0-9_]+/g));
  return terms.filter(t=>/^[a-z0-9_]+$/.test(t)?words.has(t):content.toLowerCase().includes(t));
}

// Only defer repeated boilerplate. Preserve numbers, versions, negations and
// source differences. The complete tail remains available for backfill.
function repetitionKey(hit:SearchResult){
  const n=hit.node;
  return JSON.stringify([n.domain,n.source,n.sourceRefs,n.tags,hit.spaceId,hit.memoryType,
    n.content.replace(/第\s*\d+\s*次/g,'第N次').replace(/\b(attempt|retry)\s+#?\d+\b/gi,'$1 N').replace(/\s+/g,' ').trim()]);
}
export function spreadEvidence(hits:SearchResult[]){
  const seen=new Set<string>(),first:SearchResult[]=[],later:SearchResult[]=[];
  for(const h of hits){
    const key=repetitionKey(h);
    (seen.has(key)?later:first).push(h);seen.add(key);
  }
  // A single channel's long tail should not bury every other channel.
  const covered=new Set<string>(),front:SearchResult[]=[],rest:SearchResult[]=[];
  for(const h of first){
    const routes=h.routes??[];
    if(!front.length||routes.some(r=>!covered.has(r))){
      front.push(h);for(const r of routes)covered.add(r);
    }else rest.push(h);
  }
  return [...front,...rest,...later];
}

export function evidenceNotes(hits:SearchResult[]){
  const notes:Array<{kind:string;ids:string[];basis:string}>=[];
  const add=(kind:string,ids:string[],basis:string)=>{
    if(notes.some(n=>n.kind===kind&&n.ids[0]===ids[0]))return;
    if(notes.length<5)notes.push({kind,ids,basis});
  };
  const byTopic=new Map<string,SearchResult>(),bySource=new Map<string,{hit:SearchResult;revision:string}>();
  for(const h of hits){
    const n=h.node,scope=JSON.stringify(n.domain);
    if(h.freshness?.status==='needs_review'||h.associationPath?.some(e=>e.evidenceStatus==='needs_review'))
      add('verify_source',[n.id],'来源或关联依据已变化，采用前核对版本与适用条件');
    for(const ref of n.sourceRefs??[]){
      const key=JSON.stringify([scope,ref.uri,ref.context,ref.locator]);
      const prev=bySource.get(key);
      if(prev&&prev.revision!==ref.revision&&prev.hit.node.id!==n.id)
        add('compare_versions',[prev.hit.node.id,n.id],'同一来源有不同版本，核对适用版本后再采用');
      else bySource.set(key,{hit:h,revision:ref.revision});
    }
    const normalized=n.content.replace(/第\s*\d+\s*次/g,'第N次').trim();
    const topic=normalized.replace(/没有|已经|未能|无法|可以|不能|成功|失败|\b(?:not|failed|succeeded)\b/gi,'').replace(/\s+/g,' ');
    if(topic.length<10)continue;
    const key=JSON.stringify([scope,topic]),other=byTopic.get(key);
    if(!other){byTopic.set(key,h);continue;}
    if(repetitionKey(h)===repetitionKey(other))add('consolidate',[other.node.id,n.id],'重复记录，可提炼一次处理经验，保留原始证据');
    else if(other.node.content.replace(/第\s*\d+\s*次/g,'第N次').trim()!==normalized)
      add('possible_conflict',[other.node.id,n.id],'相似描述的结论可能不同，请核对环境、时间和结果');
  }
  return notes;
}

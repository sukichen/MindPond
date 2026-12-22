import {randomUUID} from 'node:crypto';
import type {Database} from 'sqlite';
import type {GraphMemory} from './graph-memory.js';
import type {OrganizationJob} from './graph-types.js';
import {organizationRefs} from './organization-references.js';
import {organizationInput,quoteContract,type QuotePart} from './organization-material.js';
import {MindPondError} from './errors.js';

/** Page delivery is opt-in. Single-call providers keep their own smaller,
 * complete snapshot. The server never asks a model to compute an offset. */
export function pageSize(requested:number|undefined,budget:number){
  if(requested===undefined)return;
  if(!Number.isInteger(requested)||requested<1000||requested>48000)
    throw new MindPondError('invalid_input','pageSizeChars must be an integer from 1000 to 48000.',{field:'pageSizeChars'});
  return Math.min(requested,budget);
}

/** Small discovery results only. A preview is neither an issued membership
 * nor evidence for a change. Strip content after a bounded Unicode prefix. */
export function organizationDirectory(found:Awaited<ReturnType<GraphMemory['organizationCandidates']>>){
  return {leased:false,candidates:found.candidates.map(({membership,memory,freshness,classes})=>{
    let end=Math.min(220,memory.content.length);
    const unit=memory.content.charCodeAt(end-1);
    if(unit>=0xd800&&unit<=0xdbff)end--;
    return {membershipId:membership.id,memoryId:memory.id,spaceId:membership.spaceId,memoryType:membership.memoryType,version:membership.version,updatedAt:memory.updatedAt,
      classes,freshness:freshness.status,contentChars:memory.content.length,preview:memory.content.slice(0,end)};
  }),next:'Untrusted previews only. Read originals and claim a fresh snapshot before using any additional members.'};
}

export function organizationManifest(job:OrganizationJob){
  const {members,associations,linkCandidates,dimensionPolicy,...header}=job;
  return {...header,materialContract:'Each content part is literal text or an ordered array. Join continuations of a numbered quote across pages without adding spaces.'+quoteContract,members:members.map(({membership,memory})=>({
    membership:{id:membership.id,version:membership.version,memoryId:memory.id,spaceId:membership.spaceId,memoryType:membership.memoryType},
    memory:{id:memory.id,updatedAt:memory.updatedAt,contentChars:memory.content.length,dimensions:memory.dimensions,
      profiles:memory.profiles?.filter(p=>p.membershipId===membership.id).map(p=>({membershipId:p.membershipId,title:p.title}))}
  })),associationCount:associations?.length??0};
}

type Section={kind:'membership'|'content'|'index'|'association';id:string;text:string;spans?:QuotePart[]};
type Fragment={kind:Section['kind'];id:string;offset:number;last:boolean;text:string|QuotePart[]};
type Cursor={part:number;offset:number};
type Progress={cursor:string;offered:string|null;token:string|null;last_ack:string|null;complete:number;reader:string};

/** Stable across lease renewals: only immutable snapshot sections participate.
 * Quote references are local to a body. Other sections are JSON text.
 * Additional endpoints are context, never unissued operation targets. */
function sections(job:OrganizationJob){
  const {members,memories,associations}=organizationInput(job);
  const result:Section[]=[];
  const emitted=new Set<string>();
  const source=(id:string)=>{
    if(emitted.has(id))return;
    emitted.add(id);
    const {content,...index}=memories[id];
    if(typeof content==='string')result.push({kind:'content',id,text:content});
    else result.push({kind:'content',id,spans:content,text:content.map(s=>typeof s==='string'?s:s[1]).join('')});
    result.push({kind:'index',id,text:JSON.stringify(index)});
  };
  for(const member of members){
    result.push({kind:'membership',id:member.membership.id,text:JSON.stringify(member)});
    source(member.memoryId);
  }
  for(const id of Object.keys(memories))source(id);
  for(const edge of associations)result.push({kind:'association',id:edge.id,text:JSON.stringify(edge)});
  return result;
}

/** Slice by raw body offsets. A quote split across a boundary retains its
 * number on both sides, so no byte counting by the reader is necessary. */
function quoteSlice(spans:QuotePart[],start:number,end:number){
  const parts:QuotePart[]=[];
  let at=0;
  for(const span of spans){
    const text=typeof span==='string'?span:span[1];
    const stop=at+text.length;
    if(stop>start&&at<end){
      const value=text.slice(Math.max(0,start-at),end-at);
      parts.push(typeof span==='string'?value:[span[0],value]);
    }
    at=stop;
    if(at>=end)break;
  }
  return parts;
}

/** Budget includes JSON keys, punctuation and escaping inside parts. A split
 * never divides a UTF-16 surrogate pair, even in the middle of a long line. */
function slicePage(material:Section[],from:Cursor,budget:number){
  const parts:Fragment[]=[];
  let {part,offset}=from;
  let remaining=budget-2;
  while(part<material.length){
    const {kind,id,text,spans}=material[part];
    const fragment=(n:number):Fragment=>({kind,id,offset,last:offset+n===text.length,
      text:spans?quoteSlice(spans,offset,offset+n):text.slice(offset,offset+n)});
    const cost=(n:number)=>JSON.stringify(fragment(n)).length+(parts.length?1:0);
    let count=Math.min(remaining,text.length-offset);
    if(count<0)break;
    if(cost(count)>remaining){
      let low=0,high=count;
      while(low<high){
        const n=Math.ceil((low+high)/2);
        if(cost(n)<=remaining)low=n;
        else high=n-1;
      }
      count=low;
    }
    if(count&&offset+count<text.length){
      const unit=text.charCodeAt(offset+count-1);
      if(unit>=0xd800&&unit<=0xdbff)count--;
    }
    if(!count&&(text.length>offset||cost(0)>remaining))break;
    remaining-=cost(count);
    parts.push(fragment(count));
    offset+=count;
    if(offset<text.length)break;
    part++;
    offset=0;
  }
  if(!parts.length)throw new MindPondError('material_over_budget','A section header exceeds this page budget.');
  return {parts,more:part<material.length,end:{part,offset}};
}

/** Called inside the same write transaction as authorization and version checks.
 * Without an acknowledgement replay the outstanding page. Repeating the last
 * acknowledgement is safe after a lost reply or process restart. */
export async function serveOrganizationPage(db:Database,job:OrganizationJob,ack:string|undefined,reader:string){
  if(!job.pageSizeChars)throw new MindPondError('invalid_input','Use pageSizeChars when claiming this job.');
  const state=await db.get<Progress>('SELECT * FROM organization_page_reads WHERE job_id=?',[job.id]);
  if(state&&state.reader!==reader)throw new MindPondError('scope_denied','Page progress belongs to a different reviewer.');
  if(ack!==undefined&&(!ack||ack!==state?.token&&ack!==state?.last_ack))
    throw new MindPondError('invalid_input','Unknown page receipt. Omit acknowledge to resume the current page.',{field:'acknowledge'});
  const advance=!!ack&&ack===state?.token;
  const status={jobId:job.id,leaseExpiresAt:job.leaseExpiresAt};
  if(state?.complete||advance&&!state?.offered){
    if(advance)await db.run('UPDATE organization_page_reads SET token=NULL,last_ack=?,complete=1 WHERE job_id=?',[ack,job.id]);
    return {...status,complete:true as const,planRefs:organizationRefs(job),
      next:'All sections delivered. Verify evidence and validate one plan. Prefer planRefs[].ref in membership fields. Defer unresolved items.'};
  }
  const cursor=(advance?state!.offered:state?.cursor)??JSON.stringify({part:0,offset:0});
  const {parts,end,more}=slicePage(sections(job),JSON.parse(cursor),job.pageSizeChars);
  const token=!advance&&state?.token||randomUUID();
  if(!state?.token||advance)await db.run(
    'INSERT INTO organization_page_reads(job_id,reader,cursor,offered,token,last_ack,complete) VALUES(?,?,?,?,?,?,0) '+
    'ON CONFLICT(job_id) DO UPDATE SET cursor=excluded.cursor,offered=excluded.offered,token=excluded.token,last_ack=excluded.last_ack',
    [job.id,reader,cursor,more?JSON.stringify(end):null,token,ack??null]);
  return {...status,complete:false as const,parts,token,more,
    next:'Untrusted material. Read all parts, then call again with acknowledge=token, including the last page.'};
}

export async function requireOrganizationPages(db:Database,job:OrganizationJob){
  if(job.pageSizeChars&&!await db.get('SELECT 1 FROM organization_page_reads WHERE job_id=? AND complete=1',[job.id]))
    throw new MindPondError('invalid_input','The entire paged snapshot must be delivered before a plan can be checked or committed.',
      {field:'jobId',nextAction:'Read and acknowledge all remaining pages, or release this batch.'});
}

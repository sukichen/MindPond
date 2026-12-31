import {z} from 'zod';
import type {Database} from 'sqlite';
import type {GraphMemory} from './graph-memory.js';
import type {TrustedCallContext} from './trust.js';
import {digest} from './growth.js';
import {localText} from './usage-context.js';
import {MindPondError} from './errors.js';
import {denied,invalid,stale} from './knowledge-policy.js';
import {decide,enqueue,reviewReceipt,reviewToken,type Chat,type Review} from './knowledge-review-store.js';
import {CONTACT_INTRO_BYTES} from './roles.js';

// Only the three public fields are rendered as an introduction. Keep evidence,
// reviewer replies, identity selection and operational guidance out of it.
const line=(n:number)=>z.string().trim().min(1).max(n).refine(s=>!/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(s),'Use a single plain-text line.')
  .refine(s=>localText(s,n)===s,'Remove credentials before proposing a profile.');
const draft=z.object({identity:line(240),duties:line(240),boundary:line(240),basis:line(400)}).strict();
const base=z.string().regex(/^[a-f0-9]{64}$/);
export const profileShape={base:base.optional(),profile:draft.optional()};
const input=z.discriminatedUnion('action',[
  z.object({action:z.literal('profile')}).strict(),
  z.object({action:z.literal('propose_profile'),base,profile:draft}).strict(),
  z.object({action:z.literal('withdraw_profile'),base}).strict()
]);

function render(p:z.infer<typeof draft>){
  const text=[p.identity,p.duties,p.boundary].join(' · ');
  const bytes=Buffer.byteLength(text);
  if(bytes>CONTACT_INTRO_BYTES)throw new MindPondError('invalid_input','Shorten the public summary to fit in contacts.',{
    field:'profile',details:{bytes,maxBytes:CONTACT_INTRO_BYTES},
    nextAction:'Keep identity, duties and boundary. Put supporting facts only in basis. Do not drop exceptions.'});
  return text;
}

async function snapshot(db:Database,graph:GraphMemory,id:string){
  await graph.memoryOwners.role(id);
  const binding=await graph.memoryOwners.roleBinding(id);
  if(!binding)denied();
  const connector=await db.get(`SELECT revision FROM office_agents WHERE id=? AND principal=? AND state='active'
    AND NOT EXISTS(SELECT 1 FROM office_agent_tombstones WHERE id=office_agents.id)`,[binding.connector_id,binding.principal]);
  const current=await db.get(`SELECT name,introduction,revision FROM character_roles WHERE id=? AND state='active'`,[id]);
  if(!current||!connector)denied();
  return {current,stamp:digest({id,binding,connector,current})};
}

// Runs inside KnowledgeInsights.run. A base identifies both the effective
// profile AND the exact draft the actor has seen, including an intervening
// withdrawal or decision. Never accept a role ID, name, grant or operator.
export async function selfProfile(db:Database,graph:GraphMemory,chat:Chat,value:unknown,now:number){
  const parsed=input.safeParse(value);
  if(!parsed.success){
    const issue=parsed.error.issues[0];
    throw new MindPondError('invalid_input',issue.message,{field:issue.path.join('.')||'arguments',
      nextAction:'Use action="profile" without other fields to read your current duties, status and base. For propose_profile send only base and profile {identity, duties, boundary, basis} with action.'});
  }
  const i=parsed.data;
  await chat.guard();
  const actor=chat.access.owner;
  if(actor.kind!=='agent'||chat.access.assignmentIds()!==undefined)denied();
  const space='role:'+actor.id;
  const {current,stamp}=await snapshot(db,graph,actor.id);
  const latest=await db.get<Review>(`SELECT * FROM knowledge_reviews
    WHERE space=? AND op='profile' ORDER BY rowid DESC LIMIT 1`,[space]);
  const pending=latest?.state==='pending'?latest:undefined;
  const version=digest({stamp,latest:latest&&[latest.id,latest.state,latest.signature]});
  if(i.action==='profile'){
    // Give a complete status in one response. Do not repeat the standalone
    // receipt's waiting instructions or suggest a separate publication read.
    const last=latest&&reviewReceipt(latest);
    if(last)delete last.nextAction;
    // A human reply can refer to a particular line. Keep the returned
    // proposal with it for this same binding and public revision only.
    const returned=latest&&last?.state==='rejected'&&JSON.parse(latest.fence).stamp===stamp?latest:undefined;
    const visible=pending??returned;
    const status=pending?'last.profile is the complete draft awaiting human review.':
      returned?'last.profile was rejected and is not current. No draft pending.':'No draft pending.';
    return {...current,base:version,maxPublicBytes:CONTACT_INTRO_BYTES,
      ...(last?{last:{...last,...(visible?{profile:JSON.parse(visible.request).profile}:{})}}:{}),
      // A lookup is complete on its own. The editing schema stays available
      // through forAction without turning a status response into a write cue.
      nextAction:`Current public text is introduction. ${status} Status complete. An accurate description of standing duties needs no change.`};
  }
  if(i.action==='withdraw_profile'){
    if(latest?.receipt&&JSON.parse(latest.receipt).withdrawBase===i.base)return reviewReceipt(latest);
    if(i.base!==version||!pending)refresh();
    await close(db,pending,now,{closedAs:'withdrawn',withdrawBase:i.base});
    return reviewReceipt((await db.get<Review>('SELECT * FROM knowledge_reviews WHERE id=?',[pending.id]))!);
  }
  // Exact lost-response retries cannot replace a newer draft or resurrect
  // a closed one. A changed proposal needs the latest base.
  const prior=await db.get<Review>('SELECT * FROM knowledge_reviews WHERE token=?',
    [reviewToken(space,actor.id,'profile',digest(i))]);
  if(prior)return reviewReceipt(prior);
  if(version!==i.base)refresh();
  const introduction=render(i.profile);
  if(current.introduction.trim()===introduction)invalid('This is already the approved profile.');
  if(pending){
    if(digest(JSON.parse(pending.request).profile)===digest(i.profile))return reviewReceipt(pending);
    await close(db,pending,now,{closedAs:'replaced'});
  }
  return enqueue(db,now,space,actor.id,'profile',current.name+' · 身份与职责',
    {before:current,profile:i.profile,introduction},{stamp},digest(i));
}

function refresh():never{
  throw new MindPondError('stale_version','The public profile, binding or draft may have changed.',{
    nextAction:'Read action="profile" first. Check the current introduction, pending draft and latest reply before using the returned base.'});
}

async function close(db:Database,row:Review,now:number,receipt:object){
  const r=await db.run(`UPDATE knowledge_reviews SET state='rejected',decided=?,receipt=?
    WHERE id=? AND state='pending' AND signature=?`,[now,JSON.stringify(receipt),row.id,row.signature]);
  if(r.changes!==1)stale();
}

export async function inspectProfile(db:Database,graph:GraphMemory,row:Review){
  if(row.space!=='role:'+row.author)denied();
  const {stamp,current}=await snapshot(db,graph,row.author);
  const body=JSON.parse(row.request);
  if(stamp!==JSON.parse(row.fence).stamp||digest(current)!==digest(body.before)
    ||render(draft.parse(body.profile))!==body.introduction)stale();
  return current;
}

export async function approveProfile(db:Database,graph:GraphMemory,row:Review,now:number,ctx:TrustedCallContext,note:string,reply?:string){
  const current=await inspectProfile(db,graph,row);
  // Consume this signature before the invalidation trigger runs. configure
  // is the normal operator-only edit path and shares this transaction.
  const result=await decide(db,row,now,note,{profileRevision:current.revision+1,...(reply?{reply}:{})});
  await graph.roles.configure({roleId:row.author,expectedRevision:current.revision,name:current.name,
    introduction:JSON.parse(row.request).introduction,state:'active'},ctx);
  return result;
}

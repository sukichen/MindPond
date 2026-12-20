import {z} from 'zod';
import {MindPondError} from './errors.js';

/** Message waits stay open until arrival, cancellation, or this five-minute deadline. */
export const OFFICE_WAIT_MS = 300_000;
/** The opt-in send-and-wait path has a longer maximum than inbox polling. */
export const OFFICE_REPLY_WAIT_MAX_MS = 30 * 60_000;
/** Allow transport and response overhead beyond the longest server deadline. */
export const OFFICE_TOOL_TIMEOUT_MS = OFFICE_REPLY_WAIT_MAX_MS + 60_000;
/** Codex configuration uses seconds; derive it from the shared transport deadline. */
export const OFFICE_TOOL_TIMEOUT_SECONDS = OFFICE_TOOL_TIMEOUT_MS / 1000;
/** Both live and durable waits accept the same public mailbox and task cursors. */
export const officeWaitSchema = z.object({
  afterSeq: z.number().int().nonnegative().optional(),
  replyTo: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/).optional(),
  waitMs: z.number().int().min(100).max(OFFICE_WAIT_MS).optional(),
  afterTaskChange: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});
export function validateWaitFilters(input: {replyTo?: string; afterTaskChange?: number}) {
  if (input.replyTo !== undefined && input.afterTaskChange !== undefined)
    throw new MindPondError('invalid_input', 'Choose replyTo or afterTaskChange for this wait.');
}

/** Initial database-wide admission defaults. A saved administrator policy takes precedence across processes. */
export function officeWaitCapacity(env:NodeJS.ProcessEnv=process.env){
  const read=(key:string,fallback:number,max:number)=>{const value=env[key]===undefined?fallback:Number(env[key]);if(!Number.isSafeInteger(value)||value<1||value>max)throw new Error(`${key} must be 1–${max}`);return value;};
  const maxPerPrincipal=read('MINDPOND_OFFICE_WAIT_PER_ACCOUNT',8,128),maxGlobal=read('MINDPOND_OFFICE_WAIT_GLOBAL',64,1024);
  if(maxPerPrincipal>maxGlobal)throw new Error('MINDPOND_OFFICE_WAIT_GLOBAL must cover the per-account limit');
  return {maxPerPrincipal,maxGlobal};
}

/** Shared public result semantics for a live wait and negotiated MCP Tasks. */
export function officeWaitResult<T extends Record<string,any>>(result:T,input:{afterSeq?:number;replyTo?:string;waitMs?:number;afterTaskChange?:number},elapsedMs:number){
 const timing={requestedWaitMs:input.waitMs??OFFICE_WAIT_MS,elapsedMs:Math.round(elapsedMs)};
 if(result.status==='discussion'){
  const discussion=result.discussions;
  if(discussion.activeUnavailable)return {...result,...timing,wakeReason:'discussion_access_changed',nextAction:discussion.next};
  if(discussion.active)return {...result,...timing,wakeReason:'active_discussion',nextCall:{tool:'office_discussion',arguments:{action:'get',id:discussion.active.id}},nextAction:'Active discussion takes priority. Use nextCall for unprocessed posts; when none remain, use office_discussion action=wait with the remaining authorized budget. Repeating office_wait returns the same focus. This is not a timeout or task completion.'};
  return {...result,...timing,wakeReason:'discussion_invitation',nextAction:'Inspect pending invitations, then explicitly join or decline. This call did not join or claim mail. Repeating office_wait returns the same outstanding invitation; this is not a timeout.'};
 }
 if(result.status==='task_update')return {...result,...timing,wakeReason:'task_update',nextCall:result.taskUpdate.nextCall,
  resume:{afterSeq:result.nextCursor,afterTaskChange:result.taskUpdate.seq,waitMs:timing.requestedWaitMs},
  nextAction:'Inspect or act on this task via nextCall. Continue with resume within the authorized budget after observing this update.'};
 if(result.status==='matched')return {...result,...timing,wakeReason:'message_available',nextAction:'A matching pending message is available, possibly already present before this call. Waiting does not claim or finish it. Use office_message action=take with its message id and a stable key, then finish after actual handling.'};
 if(result.status!=='timeout')return {...result,...timing,wakeReason:result.wakeReason??(result.status==='cancelled'?'request_cancelled':result.status)};
 return {...result,...timing,wakeReason:'deadline_reached',pending:true,resume:{afterSeq:result.nextCursor,...(input.replyTo?{replyTo:input.replyTo}:{}),...(input.afterTaskChange===undefined?{}:{afterTaskChange:input.afterTaskChange}),waitMs:input.waitMs??OFFICE_WAIT_MS},nextAction:'No matching message yet; this wait window ended, not the collaboration. While the user-authorized waiting budget remains, call office_wait again with resume. Preserve replyTo when present. Do not infer success, failure or completion; a stopped host is not woken by later messages.'};
}

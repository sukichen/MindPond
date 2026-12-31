import type {Database} from 'sqlite';

/** Mailbox lifecycle is independent of display/read receipts and task leases. */
export function messageState(state: string): 'pending'|'processing'|'archived' {
  return ['resolved','accepted','archived'].includes(state) ? 'archived' : state==='processing' ? 'processing' : 'pending';
}
export const messageStateSql = (alias = 's') => `CASE WHEN ${alias}.state IN ('resolved','accepted','archived') THEN 'archived' WHEN ${alias}.state='processing' THEN 'processing' ELSE 'pending' END`;

export type MailAttention = {pendingMessages:number;processingMessages:number};
type OpenState = 'pending'|'processing';
export type SourceMail = {sourceId:string;openState:OpenState|null;openReplies:number};
type Processing = {messageId:string;officeId:string|null;takenAt:number|null};

/** Addressed mail belongs to the recipient even after a move. Count it and
 * optionally match already authorized source IDs at the same SQLite snapshot.
 * Never fetch a body, claim a message or derive a grant from a seat. */
export async function mailboxSnapshot(db:Database,roleId:string,options:{preview:true;sources?:never}|{preview?:never;sources?:ReadonlySet<string>}={}){
  const {preview}=options;
  const sources=options.sources?.size?JSON.stringify([...options.sources]):null;
  // A direct source and replies to it are different reads. A sender, topic,
  // office, or request label on its own never establishes a connection.
  // Materialize the JSON-derived keys once. SQLite can then index them
  // during the inbox scan instead of rescanning the inbox per source.
  const linked=sources?`, roots AS MATERIALIZED (
      SELECT m.id,m.office_id,CASE WHEN m.sender=? THEN m.recipient ELSE m.sender END peer
      FROM json_each(?) ref CROSS JOIN role_messages m ON m.id=ref.value
      WHERE m.sender=? OR m.recipient=?
    ), matches AS (
      SELECT box.inboxId sourceId,box.state openState,0 replies
      FROM open_mail box WHERE box.inboxId IN (SELECT id FROM roots)
      UNION ALL
      SELECT root.id,NULL,COUNT(*) FROM open_mail box CROSS JOIN roots root ON root.id=box.parentId
      -- Older databases can also match request_id in office_receive.
      -- If the two parent fields disagree, neither group is conclusive.
      WHERE root.id NOT IN (
        SELECT parentId FROM open_mail WHERE conflictingId IS NOT NULL
        UNION ALL SELECT conflictingId FROM open_mail WHERE conflictingId IS NOT NULL
      )
      GROUP BY root.id
      -- The suggested list would cover all open direct replies, including
      -- any in a different office. Do not advertise an ambiguous group.
      HAVING MIN(root.peer IS box.sender AND root.office_id IS box.office_id)
    ), signals AS (
      SELECT sourceId,MAX(openState) openState,SUM(replies) openReplies FROM matches GROUP BY sourceId
    )`:'';
  const rows=await db.all<(MailAttention&Partial<Processing&SourceMail>)[]>(`
    WITH open_mail AS ${sources?'MATERIALIZED ':''}(
      SELECT ${messageStateSql()} state ${preview?',m.seq,m.id messageId,m.office_id officeId,s.taken_at takenAt':''}
      ${sources?`,m.id inboxId,m.sender,m.office_id,COALESCE(m.reply_to,m.request_id) parentId,
        CASE WHEN m.reply_to<>m.request_id THEN m.request_id END conflictingId`:''}
      FROM role_messages m JOIN role_message_states s ON s.message_id=m.id
      WHERE m.recipient=? AND ${messageStateSql()}<>'archived'
    ), counts AS (
      SELECT COUNT(*) FILTER (WHERE state='pending') pendingMessages,
             COUNT(*) FILTER (WHERE state='processing') processingMessages FROM open_mail
    ) ${linked}
    SELECT * FROM counts ${sources?'LEFT JOIN signals ON 1':preview?`LEFT JOIN (
      SELECT * FROM open_mail WHERE state='processing' ORDER BY seq LIMIT 20
    ) head ON 1 ORDER BY head.seq`:''}`,sources?[roleId,roleId,sources,roleId,roleId]:[roleId]);
  const {pendingMessages,processingMessages}=rows[0];
  const processing:Processing[]=[];
  for(const {messageId,officeId,takenAt} of rows)
    if(messageId)processing.push({messageId,officeId:officeId??null,takenAt:takenAt??null});
  const signals=new Map<string,SourceMail>();
  if(sources)for(const {sourceId,openState,openReplies} of rows){
    if(sourceId)signals.set(sourceId,{sourceId,openState:openState??null,openReplies:openReplies??0});
  }
  return {attention:{pendingMessages,processingMessages},processing,signals};
}

/** An observation, never an access or scheduling decision. A single list
 * without state covers both kinds. A targeted lookup is still available. */
export function mailboxGuide(counts:MailAttention,offer:boolean){
  if(!offer)return {attention:counts,hint:''};
  if(!counts.pendingMessages&&!counts.processingMessages)
    return {attention:counts,hint:'No open mail now. Skip routine checks. Refresh or search history as needed.'};
  return {
    attention:{...counts,readCall:{tool:'office_receive',arguments:{action:'list'}}},
    hint:'Counts span tasks. For mail work or refresh use attention.readCall.'
  };
}
type RecordWithSources = {sources?:readonly {kind:string;id?:string}[]};
export function messageSources(records:readonly RecordWithSources[]){
  const ids=new Set<string>();
  for(const record of records)for(const ref of record.sources??[]){
    if(ref.kind==='message'&&ref.id)ids.add(ref.id);
  }
  return ids;
}

/** Only advertise existing read-only operations on references on this
 * page. This is not an inbox index: absence of a match is inconclusive. */
export function sourceMailReads(sources:ReadonlySet<string>,signals:ReadonlyMap<string,SourceMail>){
  const reads=[];
  for(const id of sources){
    const signal=signals.get(id);
    if(!signal)continue;
    if(signal.openState)reads.push({state:signal.openState,tool:'office_message',arguments:{action:'get',messageId:id}});
    if(signal.openReplies)reads.push({openReplies:signal.openReplies,tool:'office_receive',arguments:{action:'list',replyTo:id}});
  }
  return reads;
}

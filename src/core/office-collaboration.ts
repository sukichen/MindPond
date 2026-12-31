import {memoryAccess} from './memory-access.js';
import {retrievalStatus} from './retrieval-status.js';
import {storageStatus,webRuntimeStatus} from './runtime-status.js';
import {releaseInfo} from './release-info.js';
/** Optional collaboration records. Room membership grants shared office knowledge, never private role knowledge or host control. */
import type { Database } from 'sqlite';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { GraphMemory } from './graph-memory.js';
import type { TrustedCallContext } from './trust.js';
import { trustedDomainSet } from './trust.js';
import { MindPondError } from './errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { stableJSON } from './growth.js';
import { MAX_OFFICE_PAGE_CHARACTERS, previewText } from './office-context.js';
import { officeWaitCapacity } from './office-wait-policy.js';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { open } from 'sqlite';
import sqlite3 from 'sqlite3';
import { auditDatabase } from './database-maintenance.js';
type Row = Record<string, any>;
type PendingControl = {id:string;action:'pause'|'stop'|'resume'};
const fail = (message: string,code:'scope_denied'|'invalid_input'|'not_found'): never => { throw new MindPondError(code, message); };
const hash = (value: unknown) => createHash('sha256').update(stableJSON(value)).digest('hex');
async function fileHash(filename: string) { const digest = createHash('sha256'); for await (const chunk of createReadStream(filename))
    digest.update(chunk); return digest.digest('hex'); }
export class OfficeCollaboration {
    private integrityCache?:{at:number;result:Awaited<ReturnType<typeof auditDatabase>>};
    private integrityPending?:Promise<Awaited<ReturnType<typeof auditDatabase>>>;
    private async integrityStatus(force=false){
        if(!force&&this.integrityCache&&this.clock()-this.integrityCache.at<300000)return this.integrityCache;
        if(!this.integrityPending)this.integrityPending=this.write(()=>auditDatabase(this.db)).then(result=>{this.integrityCache={at:this.clock(),result};return result;}).finally(()=>{this.integrityPending=undefined;});
        await this.integrityPending;return this.integrityCache!;
    }
    constructor(private db: Database, private graph: GraphMemory, private write: <T>(f: () => Promise<T>) => Promise<T>, private databasePath: string, private clock = Date.now) { }
    async init() {
        await this.db.exec(`
    CREATE TABLE IF NOT EXISTS office_collaboration_records(id TEXT PRIMARY KEY,office_id TEXT NOT NULL REFERENCES offices(id) ON DELETE CASCADE,role_id TEXT NOT NULL,kind TEXT NOT NULL,payload TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS office_progress_by_task ON office_collaboration_records(office_id,json_extract(payload,'$.taskId'),created_at,id) WHERE kind='progress';
    CREATE INDEX IF NOT EXISTS office_progress_by_author ON office_collaboration_records(office_id,role_id,created_at,id) WHERE kind='progress';
    CREATE INDEX IF NOT EXISTS office_collaboration_page ON office_collaboration_records(office_id,kind,created_at,id);
    CREATE TABLE IF NOT EXISTS office_collaboration_receipts(actor TEXT NOT NULL,key TEXT NOT NULL,hash TEXT NOT NULL,result TEXT NOT NULL,office_id TEXT,PRIMARY KEY(actor,key));
    CREATE TABLE IF NOT EXISTS office_host_reports(role_id TEXT PRIMARY KEY,binding_id TEXT NOT NULL,payload TEXT NOT NULL,observed_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS office_probe_leases(id TEXT PRIMARY KEY,binding_id TEXT NOT NULL UNIQUE,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS office_control_requests(id TEXT PRIMARY KEY,role_id TEXT NOT NULL,action TEXT NOT NULL,reason TEXT NOT NULL,state TEXT NOT NULL,requested_at INTEGER NOT NULL,acknowledged_at INTEGER,evidence TEXT);
    CREATE INDEX IF NOT EXISTS office_pending_controls ON office_control_requests(role_id,requested_at) WHERE state='requested';
    CREATE TABLE IF NOT EXISTS office_response_pages(id TEXT PRIMARY KEY,actor TEXT NOT NULL,payload TEXT NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS office_backup_records(id TEXT PRIMARY KEY,filename TEXT NOT NULL,created_at INTEGER NOT NULL,sha256 TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS office_layout_snapshots(id INTEGER PRIMARY KEY AUTOINCREMENT,office_id TEXT NOT NULL REFERENCES offices(id) ON DELETE CASCADE,revision INTEGER NOT NULL,payload TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(office_id,revision));
    CREATE TABLE IF NOT EXISTS office_wait_queue(id TEXT PRIMARY KEY,principal TEXT NOT NULL,binding_id TEXT NOT NULL,state TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS office_wait_turns(principal TEXT PRIMARY KEY,admitted_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS office_protocol_tasks(id TEXT PRIMARY KEY,owner TEXT NOT NULL,state TEXT NOT NULL,conditions TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,result TEXT,message TEXT);
    CREATE TABLE IF NOT EXISTS office_exports(id TEXT PRIMARY KEY,office_id TEXT NOT NULL REFERENCES offices(id) ON DELETE CASCADE,owner TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,sha256 TEXT,bytes INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS office_export_rows(snapshot_id TEXT NOT NULL REFERENCES office_exports(id) ON DELETE CASCADE,section TEXT NOT NULL,position INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(snapshot_id,section,position));
    CREATE INDEX IF NOT EXISTS office_queue_state ON office_wait_queue(state,expires_at);
  `);
    }
    private admin(a?: TrustedCallContext) { if (!a?.operator || a.expiresAt <= this.clock())
        fail('User management required', 'scope_denied'); }
    private async identity(a?: TrustedCallContext) { const b = await this.graph.roles.binding(a); if (!b)
        fail('Approved role required', 'scope_denied'); return b!; }
    private async memory(id: string, a: TrustedCallContext) {
        const row = await this.db.get<Row>('SELECT domain_kind,domain_id FROM nodes WHERE id=?', [id]);
        if (!row)
            return null;
        const context=a.operator?undefined:await memoryAccess(this.graph,{kind:'agent',id:(await this.identity(a)).role_id},a).context();
        if(context&&!context.domains.some(d=>d.kind===row.domain_kind&&d.id===row.domain_id))return null;
        return this.graph.getNodeById(id,{trackAccess:false,context});
    }
    async room(officeId: string, a?: TrustedCallContext, writing = false) {
        const room = await this.db.get<Row>('SELECT * FROM offices WHERE id=?', [officeId]);
        if (!room)
            fail('Office not found in the permitted rooms', 'not_found');
        if (a?.operator)
            this.admin(a);
        else {
            const b = await this.identity(a);
            const seats = await this.graph.offices.authorizedSeats({ ...a!, roleId: b.role_id, roleBindingId: b.id, roleBindingEpoch: b.epoch });
            if (!seats.some(s => s.office_id === officeId))
                fail('Office not found in the permitted rooms', 'not_found');
        }
        if (writing && room!.state !== 'active')
            throw new MindPondError('invalid_input', 'Office is not open for changes');
        return room!;
    }
    private async once(i: Row, a: TrustedCallContext, fn: () => Promise<Row>) {
        const b = await this.identity(a), actor = b.id + ':' + b.epoch;
        if (!i.key)
            throw new MindPondError('invalid_input', 'A stable key is required');
        const fingerprint = hash(i), old = await this.db.get<Row>('SELECT * FROM office_collaboration_receipts WHERE actor=? AND key=?', [actor, i.key]);
        if (old) {
            if (old.hash !== fingerprint)
                throw new MindPondError('idempotency_conflict', 'Key already used with different content');
            return JSON.parse(old.result);
        }
        const result = await fn();
        await this.db.run('INSERT INTO office_collaboration_receipts VALUES(?,?,?,?,?)', [actor, i.key, fingerprint, JSON.stringify(result), i.officeId ?? null]);
        return result;
    }
    async event(officeId: string, roleId: string | null, kind: string, body: Row) {
        await this.db.run('INSERT INTO office_events(office_id,seat_id,actor,kind,body,ts) VALUES(?,NULL,?,?,?,?)', [officeId, JSON.stringify({ roleId }), kind, JSON.stringify(body), this.clock()]);
    }
    // Internal record writer. The caller authorizes the operation and owns the transaction.
    async storeRecord(payload: Row) {
        const {id,officeId,author,kind,title,phase}=payload;
        payload.digest=hash(payload);
        await this.db.run('INSERT INTO office_collaboration_records VALUES(?,?,?,?,?,?)', [id,officeId,author,kind,JSON.stringify(payload),this.clock()]);
        await this.event(officeId,author,kind==='learning'?'experience_'+payload.outcome:kind,
            {recordId:id,title:kind==='learning'?'经验整理 / 复用':title,phase:phase??null});
        return {id,officeId,digest:payload.digest};
    }
    async publish(i: Row, a?: TrustedCallContext) {
        return this.write(async () => {
            await this.room(i.officeId, a, true);
            const b = await this.identity(a);
            if(i.kind==='handoff'||i.kind==='progress')await this.graph.discussions.assertCommunication(a);
            if(i.taskId&&i.kind!=='progress')fail('taskId is only supported on progress records','invalid_input');
            return this.once(i, a!, async () => {
                if (i.kind === 'broadcast') {
                    const recipients = [...new Set<string>(i.recipients)];
                    if (!recipients.length)
                        throw new MindPondError('invalid_input', 'Choose recipients explicitly');
                    // Every delivery checks its own recipient and room permission in the same transaction.
                    const groupId = randomUUID(), deliveries = [];
                    for (const recipient of recipients) {
                        if (!await this.db.get('SELECT 1 FROM role_seats rs JOIN office_seats s ON s.id=rs.seat_id WHERE rs.role_id=? AND s.office_id=? AND s.enabled=1', [recipient, i.officeId]))
                            fail('Recipient is not in this office', 'scope_denied');
                        const sent = await this.graph.building.message({ action: 'send', recipient, officeId: i.officeId, body: i.body, key: groupId + ':' + recipient, metadata: { broadcastId: groupId, topic: i.topic ?? null } }, a);
                        deliveries.push({ recipient, ...sent });
                    }
                    return { id: groupId, officeId: i.officeId, deliveries };
                }
                const id = randomUUID(), payload: Row = { ...i, id, author: b.role_id };
                delete payload.key;
                if(i.kind==='progress'&&i.taskId)await this.graph.guidedTasks.assertActiveTaskLink(i.officeId,i.taskId,a);
                if(i.kind==='progress'&&i.messageId){
                    const {message}=await this.graph.building.message({action:'get',messageId:i.messageId,officeId:i.officeId},a);
                    if(message.recipient!==b.role_id)fail('Link progress to a request you received in this office','invalid_input');
                }
                if (i.kind === 'handoff'||i.kind==='progress')
                    for (const materialId of i.materialIds ?? [])
                        if (!await this.db.get("SELECT 1 FROM office_materials WHERE id=? AND office_id=? AND (? OR state='published')", [materialId, i.officeId, i.kind==='handoff']))
                            fail('Material is outside this office', 'scope_denied');
                if (i.kind === 'learning') {
                    const memory = await this.memory(i.memoryId, a!);
                    if (!memory)
                        fail('Memory unavailable in the host grant', 'scope_denied');
                    // Store attribution and an immutable evidence digest, not a copy of private memory.
                    payload.memoryDomain = memory!.domain;
                    payload.memoryRevision = memory!.updatedAt;
                    payload.memoryHash = hash(memory!.content);
                    payload.reuseEvidence = { level: 'attributed_report' };
                    if (i.recallId) {
                        const recall = await this.db.get<Row>('SELECT result_ids FROM memory_recalls WHERE id=?', [i.recallId]);
                        if (!recall || !JSON.parse(recall.result_ids).some((r: Row) => r.id === i.memoryId))
                            fail('Memory was not in this recall','invalid_input');
                        payload.reuseEvidence = { level: 'recorded_recall', recallId: i.recallId };
                    }
                    if (i.useReportId && !['used', 'rejected'].includes(i.outcome))
                        throw new MindPondError('invalid_input', 'Use report requires used or rejected outcome');
                    if (i.useReportId) {
                        const report = await this.db.get<Row>('SELECT recall_id,payload FROM memory_use_reports WHERE id=?', [i.useReportId]);
                        if (!report || !JSON.parse(report.payload).observations.some((r: Row) => r.memoryId === i.memoryId && r.disposition === (i.outcome === 'used' ? 'used' : 'rejected')))
                            fail('Matching memory use report unavailable','invalid_input');
                        payload.reuseEvidence = { level: 'recorded_use_report', recallId: report!.recall_id, useReportId: i.useReportId };
                    }
                    if (i.messageId) {
                        const source = await this.graph.building.message({ action: 'get', messageId: i.messageId }, a);
                        if (source.message.officeId !== i.officeId)
                            fail('Learning source must be in this office','invalid_input');
                    }
                }
                const record=await this.storeRecord(payload);
                return { ...record, ...(i.kind==='progress'?{
                    readCall:{tool:'office_context',arguments:{action:'records',officeId:i.officeId,kind:'progress',id}},
                    requestCall:{tool:'office_message',arguments:{action:'send',officeId:i.officeId,progressId:id}},
                    notice:'Shared in the office without an inbox delivery. Send a separate request only if a specific role needs to act.'
                }:{}) };
            });
        });
    }
    async records(i: Row, a?: TrustedCallContext) {
        await this.room(i.officeId, a);
        const scope = "office_id=? AND (? IS NULL OR kind=?) AND (? IS NULL OR id=?) AND (? IS NULL OR json_extract(payload,'$.messageId')=?) AND (? IS NULL OR (kind='progress' AND json_extract(payload,'$.taskId')=?))";
        const filters = [i.officeId,i.kind??null,i.kind??null,i.id??null,i.id??null,i.messageId??null,i.messageId??null,i.taskId??null,i.taskId??null];
        const cursor=i.afterId?await this.db.get<Row>(`SELECT created_at,id FROM office_collaboration_records WHERE id=? AND ${scope}`,[i.afterId,...filters]):null;
        if(i.afterId&&!cursor)throw new MindPondError('invalid_input','Record cursor scope changed or expired');
        const rows = await this.db.all<Row[]>(`SELECT * FROM office_collaboration_records WHERE ${scope} AND (created_at>? OR (created_at=? AND id>?)) ORDER BY created_at,id LIMIT ?`,
            [...filters,cursor?.created_at??-1,cursor?.created_at??-1,cursor?.id??'',(i.limit ?? 20) + 1]);
        const result = [];
        for (const r of rows.slice(0, i.limit ?? 20)) {
            const payload = JSON.parse(r.payload);
            if (r.kind === 'learning') {
                const node = await this.memory(payload.memoryId, a!);
                if (!node)
                    continue;
                payload.preview = previewText(node.content, 600);
                payload.freshness = node.updatedAt === payload.memoryRevision ? 'same_revision' : 'changed';
            }
            result.push({ ...r, payload });
        }
        return { records: result, hasMore: rows.length > (i.limit ?? 20), nextAfterId: rows[Math.min(rows.length, i.limit ?? 20) - 1]?.id ?? i.afterId ?? '' };
    }
    // A title can help decide whether to read a large document. Keep it behind
    // a fresh Office access check and never log a manifest lookup as a read.
    async materials(i: Row, a?: TrustedCallContext) {
        await this.room(i.officeId, a);
        if (i.id && i.afterId) fail('Choose a material id or a list cursor', 'invalid_input');
        const limit = i.id ? 1 : i.limit ?? 20;
        const rows = await this.db.all<Row[]>(`SELECT id,label,version,sha256,bytes FROM office_materials
            WHERE office_id=? AND state='published' AND id ${i.id ? '=' : '>'} ? ORDER BY id LIMIT ?`,
            [i.officeId, i.id ?? i.afterId ?? '', limit + 1]);
        if (i.id) {
            if (!rows.length) fail('Material not found in this office', 'not_found');
            // One material chunk can already be 16000 bytes before wrapping.
            // Reserve framing space only on a deliberate read of a long item.
            return { manifest:rows[0], readIfNeeded:{ tool:'office_material',
                arguments:{ action:'get',officeId:i.officeId,materialId:i.id,
                    ...(rows[0].bytes >= 15000 ? {responseBudgetBytes:32768} : {}) } } };
        }
        const materials = rows.slice(0,limit);
        const next = rows.length > limit ? { materialsNext:{ tool:'office_context',
            arguments:{ action:'materials',officeId:i.officeId,afterId:materials.at(-1)!.id,
                ...(i.limit ? {limit} : {}) } } } : {};
        return { materials,...next };
    }
    async handoffContext(i: Row, a?: TrustedCallContext) {
        await this.room(i.officeId, a);
        const b = a?.operator ? null : await this.identity(a);
        const messages = await this.db.all<Row[]>(`SELECT m.id,m.sender_name,m.recipient_name,s.state,substr(m.body,1,240) preview FROM role_messages m JOIN role_message_states s ON s.message_id=m.id WHERE m.office_id=? ${b ? 'AND (m.sender=? OR m.recipient=?)' : ''} ORDER BY m.seq DESC LIMIT 10`, b ? [i.officeId, b.role_id, b.role_id] : [i.officeId]);
        const shelf = await this.materials({officeId:i.officeId},a);
        return { officeId: i.officeId, messages, ...shelf, records: await this.records({ ...i, kind: 'handoff' }, a), notice: 'Source-linked previews. Verify the repository commit and any private-memory grants before continuing.' };
    }
    async relations(i: Row, a?: TrustedCallContext) {
        await this.room(i.officeId, a);
        const b = a?.operator ? null : await this.identity(a);
        const rows = await this.db.all<Row[]>(`SELECT m.id,m.sender,m.recipient,m.sender_name,m.recipient_name,m.created_at,s.state,s.taken_at,m.reply_to FROM role_messages m JOIN role_message_states s ON s.message_id=m.id WHERE m.office_id=? AND s.state NOT IN ('resolved','accepted','archived') ${b ? 'AND (m.sender=? OR m.recipient=?)' : ''} ORDER BY m.created_at LIMIT 100`, b ? [i.officeId, b.role_id, b.role_id] : [i.officeId]);
        return { observedAt: this.clock(), waiting: rows.map(r => ({ ...r, elapsedMs: this.clock() - r.created_at, meaning: r.state === 'processing' ? 'claimed' : 'delivery_pending' })) };
    }
    async host(i: Row, a?: TrustedCallContext) {
        const b = await this.identity(a);
        if (i.action === 'status')
            return { identity: { roleId: b.role_id, bindingId: b.id }, report: await this.db.get('SELECT payload,observed_at FROM office_host_reports WHERE role_id=? AND binding_id=?', [b.role_id,b.id]), controls: await this.controls(b.role_id, a) };
        if (i.action === 'confirm')
            return this.write(async () => {
                const row = await this.db.get<Row>('SELECT * FROM office_host_reports WHERE role_id=? AND binding_id=?', [b.role_id, b.id]);
                if (!row)
                    fail('Run a probe first','invalid_input');
                const report = JSON.parse(row!.payload);
                if (report.probeId !== i.probeId)
                    fail('Probe receipt does not match the latest probe','invalid_input');
                report.clientReceived = true;
                report.clientRoundTripMs = i.clientRoundTripMs;
                report.confirmedAt = this.clock();
                await this.db.run('UPDATE office_host_reports SET payload=?,observed_at=? WHERE role_id=?', [JSON.stringify(report), this.clock(), b.role_id]);
                return report;
            });
        if (i.action === 'ack')
            return this.write(async () => {
                const request = await this.db.get<Row>('SELECT * FROM office_control_requests WHERE id=? AND role_id=?', [i.requestId, b.role_id]);
                if (!request)
                    fail('Control request unavailable','not_found');
                if (request!.state !== 'requested' && (request!.state !== i.outcome || request!.evidence !== i.evidence))
                    throw new MindPondError('idempotency_conflict', 'Control response already recorded with different evidence');
                if (request!.state === 'requested')
                    await this.db.run("UPDATE office_control_requests SET state=?,acknowledged_at=?,evidence=? WHERE id=?", [i.outcome, this.clock(), i.evidence, i.requestId]);
                if (request!.state === 'requested')
                    await this.db.run('INSERT INTO role_events(role_id,kind,body,ts) VALUES(?,?,?,?)', [b.role_id, 'control_acknowledged', JSON.stringify({ requestId: i.requestId, action: request!.action, outcome: i.outcome, evidence: i.evidence }), this.clock()]);
                return { request: await this.db.get('SELECT * FROM office_control_requests WHERE id=?', [i.requestId]), notice: 'Acknowledgement is attributed host evidence; it does not independently prove process termination.' };
            });
        const started = this.clock();
        const lease = randomUUID();
        await this.write(async () => { await this.db.run('DELETE FROM office_probe_leases WHERE expires_at<=?', [this.clock()]); if ((await this.db.get('SELECT COUNT(*) n FROM office_probe_leases')).n >= 32 || await this.db.get('SELECT 1 FROM office_probe_leases WHERE binding_id=?', [b.id]))
            throw new MindPondError('temporarily_unavailable', 'A host probe is already active or probe capacity is full', { retryable: true }); await this.db.run('INSERT INTO office_probe_leases VALUES(?,?,?)', [lease, b.id, this.clock() + (i.waitMs ?? 0) + 10000]); });
        try {
            await new Promise<void>((resolve, reject) => { const signal = i.signal as AbortSignal | undefined; const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(); }, abort = () => { clearTimeout(timer); reject(new MindPondError('temporarily_unavailable', 'Probe cancelled')); }; const timer = setTimeout(done, i.waitMs ?? 0); signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted)
                abort(); });
            return await this.write(async () => {
                // Recheck approval after the timed probe, including revocation during the wait.
                const current = await this.identity(a);
                if (current.id !== b.id || current.epoch !== b.epoch)
                    fail('Binding changed during probe', 'scope_denied');
                const payload = { probeId: randomUUID(), client: i.client ?? 'unspecified', reportedTimeoutMs: i.toolTimeoutMs ?? null, reportedCapabilities: i.capabilities ?? {}, measuredWaitMs: this.clock() - started, roleId: b.role_id, bindingId: b.id, authenticatedCall: true, clientVersion: i.clientVersion ?? null };
                await this.db.run('INSERT INTO office_host_reports VALUES(?,?,?,?) ON CONFLICT(role_id) DO UPDATE SET binding_id=excluded.binding_id,payload=excluded.payload,observed_at=excluded.observed_at', [b.role_id, b.id, JSON.stringify(payload), this.clock()]);
                return { ...payload, controls: await this.controls(b.role_id, a), notice: 'Client properties are self-reported. The caller must confirm receipt to prove its timeout actually allows this duration.' };
            });
        }
        finally {
            await this.write(async()=>{await this.db.run('DELETE FROM office_probe_leases WHERE id=?', [lease]);});
        }
    }
    /** A caller may read evidence before synchronizing. Only the active
     * binding can see this pointer. Reasons and acknowledgements stay on
     * their existing paths. Never infer permission from an absent pointer. */
    async readControl(binding:{roleId:string;bindingId:string;bindingEpoch:number}) {
        const pendingControl=await this.db.get<PendingControl>(`SELECT c.id,c.action
            FROM office_control_requests c JOIN role_bindings b ON b.role_id=c.role_id
            WHERE c.role_id=? AND c.state='requested' AND b.id=? AND b.epoch=? AND b.state='active'
            ORDER BY c.requested_at LIMIT 1`,[binding.roleId,binding.bindingId,binding.bindingEpoch]).catch(error=>{
            // This extra observation must not discard an already completed read.
            if(error?.code!=='SQLITE_BUSY'&&error?.code!=='SQLITE_LOCKED')throw error;
            return undefined;
        });
        if(pendingControl)return {pendingControl,controlDetails:
            'Pending host control. Check role_sync now. Honor all controls via office_host before further work.'};
    }
    async controls(roleId: string, a?: TrustedCallContext) {
        if (!a?.operator) {
            const b = await this.identity(a);
            if (b.role_id !== roleId)
                fail('Own role only', 'scope_denied');
        }
        else
            this.admin(a);
        return this.db.all('SELECT * FROM office_control_requests WHERE role_id=? ORDER BY requested_at DESC LIMIT 20', [roleId]);
    }
    async requestControl(i: Row, a?: TrustedCallContext) {
        this.admin(a);
        return this.write(async () => {
            if (!await this.db.get("SELECT 1 FROM character_roles WHERE id=? AND state<>'merged'", [i.roleId]))
                fail('Role unavailable','not_found');
            if ((await this.db.get("SELECT COUNT(*) n FROM office_control_requests WHERE role_id=? AND state='requested'", [i.roleId])).n >= 20)
                throw new MindPondError('temporarily_unavailable', 'This role already has 20 unacknowledged requests');
            const id = randomUUID();
            await this.db.run("INSERT INTO office_control_requests VALUES(?,?,?,?,'requested',?,NULL,NULL)", [id, i.roleId, i.action, i.reason, this.clock()]);
            await this.db.run('INSERT INTO role_events(role_id,kind,body,ts) VALUES(?,?,?,?)', [i.roleId, 'user_control_requested', JSON.stringify({ requestId: id, action: i.action, reason: i.reason, requestedBy: a!.principal }), this.clock()]);
            return { id, state: 'requested', notice: 'Waiting for the host to acknowledge. This does not stop an external process by itself.' };
        });
    }
    private responseActor(a: TrustedCallContext) {
        const scope=hash({domains:[...trustedDomainSet(a).keys()].sort(),assignments:a.assignmentIds?[...a.assignmentIds].sort():null,operator:!!a.operator});
        return a.principal + ':' + (a.roleBindingId ?? a.runtimeId ?? a.agentId ?? 'local') + ':' + (a.roleBindingEpoch ?? 0)+':'+scope;
    }
    async responsePage(i: Row, a: TrustedCallContext) {
        const actor = this.responseActor(a);
        const row = await this.db.get<Row>('SELECT payload FROM office_response_pages WHERE id=? AND actor=? AND expires_at>?', [i.id, actor, this.clock()]);
        if (!row)
            fail('Response expired or unavailable','not_found');
        const offset = i.offset ?? 0, text = row!.payload;
        if (!Number.isInteger(offset) || offset < 0 || offset > text.length || (offset > 0 && /[\uD800-\uDBFF]/.test(text[offset - 1])))
            throw new MindPondError('invalid_input', 'Invalid response page offset');
        let end = Math.min(offset + (i.characters ?? 1024), text.length);
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]))
            end--;
        return { id: i.id, text: text.slice(offset, end), offset, nextOffset: end < text.length ? end : null, nextPage: end < text.length ? {action:'page',id:i.id,offset:end,characters:i.characters??1024} : null, totalCharacters: text.length, encoding: 'JSON text; concatenate all pages before parsing' };
    }
    async boundResponse(result: CallToolResult, budget: number, a: TrustedCallContext, sync?:Row, pending?:PendingControl) {
        // A structured-only client must be able to obey controls and recover
        // guidance without consulting the text channel. Keep the original
        // receipt so Office and Memory still identify exactly the same chat.
        const fits=(r:CallToolResult)=>Buffer.byteLength(JSON.stringify(r))<=budget;
        if(sync&&result.structuredContent){
            const {identity:roleProfile,...state}=sync;
            const dual={...result,structuredContent:{...state,roleProfile,...result.structuredContent}};
            if(fits(dual))return dual;
        }
        // Store only the original snapshot, not two copies of the profile,
        // guidance, or messages. Readers reconstruct a normal MCP response.
        const payload = JSON.stringify(result), bytes = Buffer.byteLength(payload);
        if ((!sync||!result.structuredContent) && bytes <= budget)
            return result;
        const first=sync?.controlRequests?.[0]??pending;
        const control=first?{pendingControl:{id:first.id,action:first.action}}:{};
        const noSpace=(reason:string):CallToolResult=>{
            if(!sync)throw new MindPondError('temporarily_unavailable',reason,pending?{
                nextAction:'Check role_sync for pending controls before continuing.',details:control
            }:undefined);
            // A second projection must not crowd out an inline role sync.
            // Never imply that a receipt alone authorizes continued work.
            const nextAction='Pause work. Read the full text or retry role_sync with a larger responseBudgetBytes (max 65536) or later.';
            if(bytes<=budget){
                const inline={...result,structuredContent:{...result.structuredContent,...control,incomplete:true,nextAction}};
                if(fits(inline))return inline;
                // Only role_sync already has the full profile in its first block.
                const single={...inline,content:result.content.slice(0,1)};
                if(sync.identity&&fits(single))return single;
            }
            throw new MindPondError('temporarily_unavailable',reason,{nextAction,details:control});
        };
        return this.write(async () => {
            const actor=this.responseActor(a),now=this.clock();
            await this.db.run('DELETE FROM office_response_pages WHERE expires_at<=?', [now]);
            // Polls reauthorize and reconstruct the whole response first.
            // Share only an identical snapshot in this exact scope. Never
            // extend the lifetime of a handle already handed out.
            const reusable=sync?await this.db.get<{id:string}>(`SELECT id FROM office_response_pages
                WHERE actor=? AND expires_at>? AND payload=? LIMIT 1`,[actor,now+60000,payload]):undefined;
            const id=reusable?.id??randomUUID();
            if(!reusable){
                if ((await this.db.get<Row>('SELECT COUNT(*) n FROM office_response_pages WHERE actor=?', [actor]))!.n >= 32)
                    return noSpace('Read or wait for earlier response pages to expire');
                const total = await this.db.get('SELECT COUNT(*) n,COALESCE(SUM(length(CAST(payload AS BLOB))),0) bytes FROM office_response_pages');
                if (total.n >= 512 || total.bytes + bytes > 16 * 1024 * 1024)
                    return noSpace('Response storage is full; retry later');
                await this.db.run('INSERT INTO office_response_pages VALUES(?,?,?,?)', [id, actor, payload, now + 3600000]);
            }
            const characters=Math.min(budget,MAX_OFFICE_PAGE_CHARACTERS);
            const nextCall={tool:'office_context',arguments:{action:'page',id,offset:0,characters,responseBudgetBytes:budget}};
            const notice=pending?'Check role_sync for pending controls before continuing. Read all pages. Snapshot expires within an hour.':
                first?'Pending control. Pause work and read all pages before acting. Snapshot expires within an hour.':
                'Snapshot expires within an hour. Read pages before repeating a mutation. Recheck role_sync before new work.';
            const response:CallToolResult={ ...(result.isError ? { isError: true } : {}), content: [{ type: 'text', text: JSON.stringify({
                paged:true,id,tool:nextCall.tool,action:'page',offset:0,characters,nextCall,totalBytes:bytes,...control,notice,
            }) }] };
            if(result.structuredContent){
                const pointer={...result.structuredContent,paged:true,nextCall,...control,notice};
                // Keep an inline text reply when adding only the structured
                // pointer still fits. Otherwise both channels point to one page.
                if(bytes<=budget&&fits({...result,structuredContent:pointer}))return {...result,structuredContent:pointer};
                if(fits({...response,structuredContent:pointer}))response.structuredContent=pointer;
            }
            // Keep whole human guidance visible when it fits, even if the large payload needs paging.
            for(const entry of result.content??[]){
                if(entry.type!=='text')continue;
                let data:Row;
                try{data=JSON.parse(entry.text);}catch{continue;}
                if(!data.officeGuidance&&!data.guidance?.guidanceRevision)continue;
                const guidance=data.guidance?.guidanceRevision?{type:'text' as const,text:JSON.stringify({guidance:data.guidance})}:entry;
                const candidate={...response,content:[...response.content,guidance]};
                if(Buffer.byteLength(JSON.stringify(candidate))<=budget)response.content.push(guidance);
            }
            return response;
        });
    }
    async layout(officeId: string, a?: TrustedCallContext) {
        const room = await this.room(officeId, a);
        const seats = await this.db.all('SELECT s.id,s.label,s.role,rs.role_id roleId FROM office_seats s LEFT JOIN role_seats rs ON rs.seat_id=s.id WHERE s.office_id=? AND s.enabled=1 ORDER BY s.id', [officeId]);
        await this.db.run('INSERT OR IGNORE INTO office_layout_snapshots(office_id,revision,payload,created_at) VALUES(?,?,?,?)', [officeId, room.revision, JSON.stringify({ seats }), this.clock()]);
    }
    async captureLayout(i: Row, a?: TrustedCallContext) {
        this.admin(a);
        return this.write(async () => {
            await this.room(i.officeId, a);
            const current = await this.db.all<Row[]>('SELECT s.id,s.label,rs.role_id roleId FROM office_seats s LEFT JOIN role_seats rs ON rs.seat_id=s.id WHERE s.office_id=? AND s.enabled=1', [i.officeId]);
            if (current.length !== i.seats.length || current.some(s => !i.seats.some((p: Row) => p.id === s.id && p.roleId === s.roleId)))
                throw new MindPondError('stale_version', 'Seats changed; refresh before capturing the layout');
            const id = randomUUID(), payload = { width: i.width, height: i.height, seats: i.seats.map((s: Row) => ({ ...s, label: current.find(r => r.id === s.id)!.label })), schema: 'mindpond.layout.v1' };
            await this.db.run("INSERT INTO office_collaboration_records VALUES(?,?,?,'layout',?,?)", [id, i.officeId, 'user', JSON.stringify(payload), this.clock()]);
            await this.event(i.officeId, null, 'layout_saved', { recordId: id });
            return { id };
        });
    }
    async permissions(i: Row, a?: TrustedCallContext) {
        this.admin(a);
        const role = await this.db.get<Row>('SELECT * FROM character_roles WHERE id=?', [i.roleId]);
        if (!role)
            throw new MindPondError('not_found','Role unavailable');
        return { role, offices: await this.db.all('SELECT s.office_id,o.title officeTitle,s.label,s.role,s.enabled FROM office_seats s JOIN offices o ON o.id=s.office_id JOIN role_seats rs ON rs.seat_id=s.id WHERE rs.role_id=?', [i.roleId]), contacts: await this.db.all('SELECT sender,recipient FROM role_links WHERE sender=? OR recipient=?', [i.roleId, i.roleId]), host: await this.db.get("SELECT h.* FROM office_host_reports h JOIN role_bindings b ON b.id=h.binding_id AND b.state='active' WHERE h.role_id=?", [i.roleId]), controls: await this.controls(i.roleId, a), notice: 'Same-account active roles may communicate. Cross-account links are directional. Role memory follows the role and currently authorized office memberships; connection grants may narrow access. Human-locked office knowledge is read-only for roles. File access is supplied by the host.' };
    }
    async impact(i: Row, a?: TrustedCallContext) {
        this.admin(a);
        const id=i.id, counts:Row={};
        const queries:Record<string,[string,...string[]]>=i.kind==='office'?{
            messages:['SELECT COUNT(*) n FROM role_messages WHERE office_id=?',id],
            materials:['SELECT COUNT(*) n FROM office_materials WHERE office_id=?',id],
            containers:['SELECT COUNT(*) n FROM office_containers WHERE office_id=?',id],
            events:['SELECT COUNT(*) n FROM office_events WHERE office_id=?',id],
            seats:['SELECT COUNT(*) n FROM office_seats WHERE office_id=?',id],
            records:['SELECT COUNT(*) n FROM office_collaboration_records WHERE office_id=?',id],
            discussions:['SELECT COUNT(*) n FROM office_discussions WHERE office_id=?',id],
            scripts:['SELECT COUNT(*) n FROM office_scripts WHERE office_id=?',id],
            guidedTasks:['SELECT COUNT(*) n FROM office_guided_tasks WHERE office_id=?',id],
            seatItems:['SELECT COUNT(*) n FROM office_seat_items_observed WHERE office_id=?',id],
            seatMessages:['SELECT COUNT(*) n FROM office_messages WHERE office_id=?',id],
            attachments:["SELECT COUNT(*) n FROM office_artifacts WHERE scope='office' AND office_id=? AND state IN ('pending','ready')",id]
        }:i.kind==='role'?{
            messages:['SELECT COUNT(*) n FROM role_messages WHERE sender=? OR recipient=?',id,id],
            seats:['SELECT COUNT(*) n FROM role_seats WHERE role_id=?',id],
            bindings:['SELECT COUNT(*) n FROM role_bindings WHERE role_id=?',id],
            workingCheckpoints:['SELECT COUNT(*) n FROM role_continuity_checkpoints WHERE role_id=?',id],
            workingTasks:['SELECT COUNT(*) n FROM role_continuity_tasks WHERE role_id=?',id],
            workingHistory:['SELECT COUNT(*) n FROM role_continuity_history WHERE role_id=?',id],
            scripts:['SELECT COUNT(*) n FROM office_scripts WHERE role_id=?',id],
            discussions:['SELECT COUNT(*) n FROM office_discussions d WHERE creator=? OR EXISTS (SELECT 1 FROM office_discussion_members m WHERE m.room_id=d.id AND m.role_id=?)',id,id],
            guidedTasks:['SELECT COUNT(*) n FROM office_guided_tasks WHERE owner_id=?',id],
            cancelledSeatItems:[`SELECT COUNT(*) n FROM office_items WHERE status NOT IN ('completed','cancelled')
                AND (owner IN (SELECT seat_id FROM role_seats WHERE role_id=?) OR reviewer IN (SELECT seat_id FROM role_seats WHERE role_id=?))`,id,id],
            attachments:["SELECT COUNT(*) n FROM office_artifacts WHERE scope='role' AND owner_role=? AND state IN ('pending','ready')",id]
        }:{
            roles:["SELECT COUNT(*) n FROM role_bindings WHERE connector_id=? AND state='active'",id],
            seats:['SELECT COUNT(*) n FROM office_seats WHERE agent_id=? AND enabled=1',id]
        };
        for(const [key,[sql,...args]] of Object.entries(queries))
            counts[key]=(await this.db.get<Row>(sql,args))!.n;
        return {kind:i.kind,id,counts,
            retainedRoleDrafts:i.kind==='office'?(await this.db.get('SELECT COUNT(*) n FROM office_discussion_departures WHERE office_id=? AND pending_count>0',[id])).n:0,
            retainedOfficeMemories:i.kind==='office'?(await this.db.get("SELECT COUNT(*) n FROM nodes WHERE domain_kind='personal' AND domain_id=?",['office:'+id])).n:0,
            independentMemoriesDeleted:0,
            notice:i.kind==='office'?'Snapshot only. Office tasks, seat work items and shared office scripts are deleted. Office attachments become inaccessible and their bytes are reclaimed by maintenance. Role-owned scripts, knowledge and unsent departure drafts are retained. Deletion rechecks revision and dependencies.':
                i.kind==='role'?'Snapshot only. Tasks owned by this role are deleted. Active seat work items that depend on it are cancelled. Private attachments become inaccessible and their bytes are reclaimed by maintenance. Knowledge is retained. Deletion rechecks revision and dependencies.':
                    'Snapshot only. Deletion rechecks revision and dependencies.'};
    }
    async exportPage(i: Row, a?: TrustedCallContext) {
        this.admin(a);
        await this.room(i.officeId, a);
        const sections: Record<string, string> = {
            office: 'SELECT id,title,goal,acceptance,state,revision,deadline,max_rounds,created_at FROM offices WHERE id=?',
            seats:'SELECT s.id,s.office_id,s.agent_id,s.label,s.role,s.enabled,rs.role_id roleId,r.name FROM office_seats s LEFT JOIN role_seats rs ON rs.seat_id=s.id LEFT JOIN character_roles r ON r.id=rs.role_id WHERE s.office_id=? ORDER BY s.id',
            messages: 'SELECT m.*,s.state,s.completion,s.taken_at,s.completed_at FROM role_messages m JOIN role_message_states s ON s.message_id=m.id WHERE m.office_id=? ORDER BY m.seq',
            materials: 'SELECT m.*,c.number,c.content FROM office_materials m JOIN office_chunks c ON c.material_id=m.id WHERE m.office_id=? ORDER BY m.id,c.number',
            events: 'SELECT * FROM office_events WHERE office_id=? ORDER BY seq',
            containers: 'SELECT * FROM office_containers WHERE office_id=? ORDER BY id',
            handoffs: "SELECT * FROM office_collaboration_records WHERE office_id=? AND kind IN ('handoff','marker','presence') ORDER BY created_at,id",
            seatArchive: `SELECT 'item' kind,id,snapshot payload,continuation_id continuationId FROM office_seat_item_archive WHERE office_id=?1
                UNION ALL SELECT 'round',r.id,json_object('itemId',r.item_id,'number',r.number,'codeVersion',r.code_version,
                  'materialId',r.material_id,'state',r.state,'result',r.result),NULL
                  FROM office_seat_round_archive r JOIN office_seat_item_archive i ON i.id=r.item_id WHERE i.office_id=?1
                UNION ALL SELECT 'message',m.id,json_object('sender',m.sender,'recipient',m.recipient,'kind',m.kind,
                  'body',m.body,'requestId',m.request_id,'final',m.final,'seq',m.seq,'acknowledgements',
                  (SELECT json_group_array(json_object('seatId',a.seat_id,'kind',a.kind)) FROM office_acks a WHERE a.message_id=m.id)),NULL
                  FROM office_messages m WHERE m.office_id=?1 ORDER BY kind,id`,
            layouts: "SELECT 'logical_seats' kind,CAST(id AS TEXT) id,payload,created_at FROM office_layout_snapshots WHERE office_id=? UNION ALL SELECT 'geometry' kind,id,payload,created_at FROM office_collaboration_records WHERE office_id=? AND kind='layout' ORDER BY created_at,id"
        };
        if (!sections[i.section])
            throw new MindPondError('invalid_input', 'Unknown export section');
        return this.write(async () => {
            const now = this.clock();
            await this.db.run('DELETE FROM office_exports WHERE expires_at<=?', [now]);
            let snapshotId = i.snapshotId;
            if (!snapshotId) {
                const total = await this.db.get<Row>('SELECT COUNT(*) n,COALESCE(SUM(bytes),0) bytes FROM office_exports');
                if (total!.n >= 8 || (await this.db.get<Row>('SELECT COUNT(*) n FROM office_exports WHERE owner=?', [a!.principal]))!.n >= 2)
                    throw new MindPondError('temporarily_unavailable', 'Export snapshot capacity reached; retry after expiry');
                snapshotId = randomUUID();
                await this.db.run('INSERT INTO office_exports(id,office_id,owner,created_at,expires_at) VALUES(?,?,?,?,?)', [snapshotId, i.officeId, a!.principal, now, now + 3600000]);
                let bytes = 0;
                const digest = createHash('sha256');
                // All sections are copied in one transaction. Later mutations cannot shift pages.
                for (const [section, sql] of Object.entries(sections)) {
                    let position = 0;
                    for (;;) {
                        const rows = await this.db.all<Row[]>(sql + ' LIMIT 100 OFFSET ?', section === 'layouts' ? [i.officeId, i.officeId, position] : [i.officeId, position]);
                        for (const row of rows) {
                            const payload = JSON.stringify(row);
                            bytes += Buffer.byteLength(payload);
                            if (bytes > 64 * 1024 * 1024 || bytes + total!.bytes > 128 * 1024 * 1024)
                                throw new MindPondError('temporarily_unavailable', 'Office export exceeds snapshot storage budget');
                            digest.update(section + '\n' + payload + '\n');
                            await this.db.run('INSERT INTO office_export_rows VALUES(?,?,?,?)', [snapshotId, section, position++, payload]);
                        }
                        if (rows.length < 100)
                            break;
                    }
                }
                await this.db.run('UPDATE office_exports SET bytes=?,sha256=? WHERE id=?', [bytes, digest.digest('hex'), snapshotId]);
            }
            const snapshot = await this.db.get<Row>('SELECT * FROM office_exports WHERE id=? AND office_id=? AND owner=? AND expires_at>?', [snapshotId, i.officeId, a!.principal, now]);
            if (!snapshot)
                fail('Export snapshot expired or unavailable','not_found');
            const rows = await this.db.all<Row[]>('SELECT payload FROM office_export_rows WHERE snapshot_id=? AND section=? AND position>=? ORDER BY position LIMIT 101', [snapshotId, i.section, i.offset ?? 0]);
            return { version: 'mindpond.office-export.v2', officeId: i.officeId, snapshotId, snapshotAt: snapshot!.created_at, sha256: snapshot!.sha256, section: i.section, rows: rows.slice(0, 100).map(r => JSON.parse(r.payload)), nextOffset: rows.length > 100 ? (i.offset ?? 0) + 100 : null, scope: 'Consistent one-hour collaboration-record snapshot. Export every listed section and page. Use a verified backup set for database state and attachment bytes.' };
        });
    }
    async runtimeReport(id:string,payload:unknown){
        return this.write(async()=>{
            const key='runtime:'+id,at=this.clock();
            if(payload===null){await this.db.run('DELETE FROM office_meta WHERE key=?',[key]);return;}
            await this.db.run("DELETE FROM office_meta WHERE key LIKE 'runtime:%' AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)<?",[at]);
            if((await this.db.get("SELECT COUNT(*) n FROM office_meta WHERE key LIKE 'runtime:%' AND key<>?",[key])).n>=32)return;
            await this.db.run('INSERT INTO office_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',[key,JSON.stringify({observedAt:at,expiresAt:at+120000,payload})]);
        });
    }
    async operations(i: Row, a?: TrustedCallContext): Promise<Row> {
        this.admin(a);
        if(i.action==='checkDatabase'){const audit=await this.integrityStatus(true);return {observedAt:audit.at,...audit.result};}
        if (i.action === 'capacity') {
            const limits = officeWaitCapacity({ MINDPOND_OFFICE_WAIT_PER_ACCOUNT: String(i.maxPerPrincipal), MINDPOND_OFFICE_WAIT_GLOBAL: String(i.maxGlobal) });
            await this.db.run("INSERT INTO office_meta(key,value) VALUES('waitCapacity',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [JSON.stringify(limits)]);
            return { scope: 'All MCP processes on this database', ...limits };
        }
        if (i.action === 'backup') {
            const directory = path.join(path.dirname(this.databasePath), '.mindpond-backups');
            await fs.mkdir(directory, { recursive: true, mode: 0o700 });
            const id = randomUUID(), filename = path.join(directory, id + '.db');
            const reservation=await fs.open(filename,'wx',0o600);await reservation.close();
            try{await this.db.run('VACUUM INTO ?', [filename]);}catch(error){await fs.rm(filename,{force:true});throw error;}
            await fs.chmod(filename, 0o600);
            const sha256 = await fileHash(filename);
            await this.db.run('INSERT INTO office_backup_records VALUES(?,?,?,?)', [id, filename, this.clock(), sha256]);
            return { id, sha256, createdAt: this.clock(), artifactBytesIncluded:false,notice: 'Private consistent database snapshot. Artifact bytes and credential files are not included. Stop writers and back up the matching artifact directory separately; see docs/artifacts.md.' };
        }
        if (i.action === 'checkBackup') {
            const r = await this.db.get<Row>('SELECT * FROM office_backup_records WHERE id=?', [i.id]);
            if (!r)
                fail('Backup unavailable','not_found');
            const db = await open({ filename: r!.filename, driver: sqlite3.Database, mode: sqlite3.OPEN_READONLY });
            try {
                return { id: i.id, ...await auditDatabase(db), digestMatches: await fileHash(r!.filename) === r!.sha256, restore: { command: 'mindpond-maintenance --db <this-backup-file> --restore-to <new-database-file>', backupFile: r!.filename, artifactBytesIncluded:false,notice: 'Restore creates a new database; stop writers before switching services to it. Restore the matching artifact directory separately and verify file hashes. Running data is never overwritten.' } };
            }
            finally {
                await db.close();
            }
        }
        if(i.action==='restoreDrill'){
            const checked=await this.operations({action:'checkBackup',id:i.id},a);
            if(!checked.healthy||!checked.digestMatches)throw new MindPondError('invalid_input','Backup integrity or digest check failed; restore drill refused');
            const directory=await fs.mkdtemp(path.join(path.dirname(checked.restore.backupFile),'.restore-drill-'));
            try{
                await fs.chmod(directory,0o700);const destination=path.join(directory,'restored.db'),reservation=await fs.open(destination,'wx',0o600);await reservation.close();
                const source=await open({filename:checked.restore.backupFile,driver:sqlite3.Database,mode:sqlite3.OPEN_READONLY});
                try{await source.run('VACUUM INTO ?',[destination]);}finally{await source.close();}
                const copy=await open({filename:destination,driver:sqlite3.Database,mode:sqlite3.OPEN_READONLY});
                let healthy=false;try{healthy=(await auditDatabase(copy)).healthy;}finally{await copy.close();}
                if(!healthy)throw new MindPondError('internal','Restored copy failed integrity checks');
                const result={backupId:i.id,checkedAt:this.clock(),healthy:true,scope:'Restored temporary database copy only. Running database, credentials, external files and older application compatibility were not changed or verified.'};
                await this.write(async()=>{await this.db.run("INSERT INTO office_meta(key,value) VALUES('lastRestoreDrill',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[JSON.stringify(result)]);});return result;
            }finally{await fs.rm(directory,{recursive:true,force:true});}
        }
        if (i.action === 'retentionPreview' || i.action === 'retentionApply')
            return this.write(async () => {
                const cutoff = this.clock() - (i.days ?? 30) * 86400000;
                const queries = { messageWaits: "DELETE FROM role_message_waits WHERE expires_at<?", legacyWaits: "DELETE FROM office_waits WHERE state<>'waiting' AND expires_at<?", responsePages: 'DELETE FROM office_response_pages WHERE expires_at<?', hostReports: 'DELETE FROM office_host_reports WHERE observed_at<?', finishedQueue: 'DELETE FROM office_wait_queue WHERE expires_at<?', protocolTasks: 'DELETE FROM office_protocol_tasks WHERE expires_at<?', probeLeases: 'DELETE FROM office_probe_leases WHERE expires_at<?', exportSnapshots: 'DELETE FROM office_exports WHERE expires_at<?' };
                const counts: Row = {};
                for (const [key, sql] of Object.entries(queries)) {
                    counts[key] = (await this.db.get<Row>(sql.replace(/^DELETE FROM (\w+)/, 'SELECT COUNT(*) n FROM $1'), [cutoff]))!.n;
                    if (i.action === 'retentionApply')
                        await this.db.run(sql, [cutoff]);
                }
                return { counts, cutoff, applied: i.action === 'retentionApply', preserved: 'Messages, materials, memories, handoffs, evidence and audit events are retained.' };
            });
        const audit=await this.integrityStatus(),retrieval=retrievalStatus();
        return { retrievalRuntime:{primary:{state:retrieval.primary.state,reason:retrieval.primary.reason??null},chinese:{state:retrieval.chinese.state}},integrityObservedAt:audit.at,restoreDrill:JSON.parse((await this.db.get("SELECT value FROM office_meta WHERE key='lastRestoreDrill'"))?.value??'null'),mcpProcesses:(await this.db.all("SELECT value FROM office_meta WHERE key LIKE 'runtime:%' AND CAST(json_extract(value,'$.expiresAt') AS INTEGER)>?",[this.clock()])).map(r=>JSON.parse(r.value)),release:releaseInfo(),runtime:webRuntimeStatus.snapshot(),storage:await storageStatus(this.databasePath),retrieval:this.graph.retrievalCoverage(),processing:await this.db.all("SELECT m.id,m.office_id officeId,m.sender_name senderName,m.recipient_name recipientName,s.taken_at takenAt,o.title officeTitle FROM role_message_states s JOIN role_messages m ON m.id=s.message_id LEFT JOIN offices o ON o.id=m.office_id WHERE s.state='processing' ORDER BY s.taken_at,m.id LIMIT 50"),schemaVersion:(await this.db.get('PRAGMA user_version')).user_version,version: 'mindpond.office-operations.v1', observedAt: this.clock(), integrity: audit.result, capacity: JSON.parse((await this.db.get("SELECT value FROM office_meta WHERE key='waitCapacity'"))?.value ?? JSON.stringify(officeWaitCapacity())), backlog: await this.db.all('SELECT state,COUNT(*) count FROM role_message_states GROUP BY state'), waits: await this.db.all('SELECT principal,state,COUNT(*) count,MIN(expires_at) nearestExpiry FROM office_wait_queue WHERE expires_at>? GROUP BY principal,state', [this.clock()]), hosts: await this.observations(a), backups: await this.db.all('SELECT id,created_at,sha256 FROM office_backup_records ORDER BY created_at DESC LIMIT 30'), protocolTasks: 'Experimental MCP Tasks are advertised for fixed authenticated host sessions. Check the actual client negotiation. Shared harness connections use ordinary message recovery.' };
    }
    async observations(a?: TrustedCallContext) { this.admin(a); return this.db.all('SELECT role_id,binding_id,payload,observed_at FROM office_host_reports'); }
}

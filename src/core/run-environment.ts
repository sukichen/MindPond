/** A connector report identifies what the host selected, not a provider
 * attestation. Never accept model IDs from task arguments or current settings. */
import {AsyncLocalStorage} from 'node:async_hooks';
import type {Database} from 'sqlite';
import {z} from 'zod';

export function modelLabel(v:unknown):v is string{
  return typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,127}$/.test(v)
    &&!v.includes('://')&&!/^(?:sk-|ark-[a-f0-9]{8}-|ghp_|bearer)/i.test(v);
}
const label=z.string().refine(modelLabel);
const model=z.object({id:label,provider:label,version:label.optional()}).strict();
const client=z.object({name:label,version:label});
type Model=z.infer<typeof model>;
type Evidence={client:z.infer<typeof client>|null;model:Model|null;source:'signed_host'|'local_host'|'unknown'};
const calls=new AsyncLocalStorage<Evidence>();

export function withRunEvidence<T>(reportedClient:unknown,selected:unknown,source:'signed_host'|'local_host',call:()=>T){
  const observed=model.safeParse(selected);
  return calls.run({client:client.safeParse(reportedClient).data??null,model:observed.data??null,
    source:observed.success?source:'unknown'},call);
}

export async function initRunEnvironment(db:Database){
  await db.exec(`
    CREATE TABLE IF NOT EXISTS task_run_environments(
      run_id TEXT PRIMARY KEY NOT NULL REFERENCES task_runs(id) ON DELETE CASCADE,
      snapshot TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS task_environment_immutable BEFORE UPDATE ON task_run_environments
    BEGIN SELECT RAISE(ABORT,'Run environment is immutable'); END;
  `);
}

// Only the management projection may expose the snapshot. Old attempts have
// no snapshot and must not inherit the current role, model or connector.
export async function captureEnvironment(db:Database,runId:string){
  const row=await db.get(`SELECT r.role_id roleId,r.binding_epoch bindingEpoch,
    c.revision roleRevision,c.name roleName,b.connector_id connectorId,
    h.host,h.revision connectorRevision,k.parent_id parentId,k.revision cloneRevision,
    t.revision definitionRevision,t.source_revision taskRevision,t.office_id officeId,o.revision officeRevision
    FROM task_runs r JOIN character_roles c ON c.id=r.role_id
    JOIN role_bindings b ON b.id=r.binding_id AND b.role_id=r.role_id AND b.epoch=r.binding_epoch
    JOIN office_agents h ON h.id=b.connector_id
    JOIN task_current t ON t.uid=r.uid LEFT JOIN offices o ON o.id=t.office_id
    LEFT JOIN role_clones k ON k.role_id=r.role_id WHERE r.id=?`,[runId]);
  if(!row)return;
  const evidence=calls.getStore();
  const snapshot={...row,client:evidence?.client??null,model:evidence?.model??null,
    source:evidence?.source??'unknown',assetManifestRef:null};
  await db.run('INSERT INTO task_run_environments(run_id,snapshot) VALUES(?,?)',[runId,JSON.stringify(snapshot)]);
}

export function hasModelReport(){return !!calls.getStore()?.model;}
export async function modelBoundary(db:Database,runId:string){
  const next=calls.getStore()?.model;
  if(!next)return null;
  const prev=await db.get<{snapshot:string}>('SELECT snapshot FROM task_run_environments WHERE run_id=?',[runId]);
  const prior:Model|null=prev?JSON.parse(prev.snapshot).model:null;
  // Missing evidence is not a switch. New evidence starts a separate
  // observation so we never apply it to earlier, unidentified work.
  if(!prior)return 'identified';
  if(prior.id!==next.id||prior.provider!==next.provider)return 'changed';
  if(!next.version||next.version===prior.version)return null;
  return prior.version?'changed':'identified';
}

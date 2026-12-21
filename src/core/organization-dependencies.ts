import type {Database} from 'sqlite';
import {createHash} from 'node:crypto';
import type {OrganizationJob} from './graph-types.js';

/** An edit anywhere advances the library growth revision. Before invalidating
 * a long review, check the actual evidence it used. Follow support links in
 * both directions (current children and affected parents), including other
 * placements of the same canonical body. A bounded walk never returns a
 * partial stamp. Old/oversized jobs keep the conservative library check.
 * Only a digest is stored, outside the material delivered to the reader. */
export async function organizationDependencyStamp(db:Database,job:OrganizationJob){
  const roots=new Set(job.members.map(m=>m.membership.id));
  for(const a of job.associations??[]){roots.add(a.memberAId);roots.add(a.memberBId);}
  if(roots.size>1000)return;
  const members=await db.all<Array<{id:string;sourceRefs?:string}>>(
    `WITH RECURSIVE deps(id) AS (
       SELECT value FROM json_each(?)
       UNION SELECT s.source_id FROM profile_supports s JOIN deps d ON s.profile_id=d.id
       UNION SELECT s.profile_id FROM profile_supports s JOIN deps d ON s.source_id=d.id
       UNION SELECT peer.id FROM deps d JOIN memory_memberships m ON m.id=d.id
         JOIN memory_memberships peer ON peer.memory_id=m.memory_id AND peer.active=1
       LIMIT 1001
     )
     SELECT d.id,m.memory_id,m.version,m.active,m.space_id,m.memory_type,n.updated_at,n.superseded_by,
       n.domain_kind,n.domain_id,p.revision,p.body_version,s.payload sourceRefs
     FROM deps d LEFT JOIN memory_memberships m ON m.id=d.id LEFT JOIN nodes n ON n.id=m.memory_id
     LEFT JOIN profile_records p ON p.membership_id=m.id LEFT JOIN memory_sources s ON s.memory_id=m.memory_id
     ORDER BY d.id`,[JSON.stringify([...roots])]);
  if(members.length>1000)return;
  const keys=JSON.stringify(members.map(m=>m.id));
  // A support edit also increments its profile's revision. Track the precise
  // dependency pairs in case a simultaneous change keeps the same node set.
  const edges=await db.all(`SELECT profile_id,source_id,source_version FROM profile_supports
    WHERE profile_id IN (SELECT value FROM json_each(?)) ORDER BY profile_id,source_id LIMIT 4097`,[keys]);
  if(edges.length>4096)return;
  // Both the owner's observation and the legacy fallback can affect freshness.
  const observations=members.some(m=>m.sourceRefs)?await db.all(
    `SELECT DISTINCT o.uri,o.context,o.version FROM memory_memberships m JOIN nodes n ON n.id=m.memory_id
     JOIN memory_sources s ON s.memory_id=m.memory_id JOIN json_each(s.payload) r
     JOIN source_observations o ON o.uri=json_extract(r.value,'$.uri')
       AND o.context IN (json_extract(r.value,'$.context'),
        'owner:'||json_array(n.domain_kind,n.domain_id,json_extract(r.value,'$.context')))
     WHERE m.id IN (SELECT value FROM json_each(?)) ORDER BY o.uri,o.context LIMIT 4097`,[keys]):[];
  if(observations.length>4096)return;
  return createHash('sha256').update(JSON.stringify([members,edges,observations])).digest('hex');
}

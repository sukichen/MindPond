/** Only synthetic fixtures use this importer. Reproduce retained multi-office
 * seats from before the one-office migration for ACL and isolation tests. */
import type {GraphMemory} from '../src/core/graph-memory.js';
import type {TrustedCallContext} from '../src/core/trust.js';
import type {Database} from 'sqlite';
export async function seedHistoricalOffice(graph:GraphMemory,input:Record<string,any>,admin:TrustedCallContext){
  const db=(graph as unknown as {db:Database}).db;
  if(input.expectedRevision!==0||!admin.operator)throw Error('Synthetic creation only');
  const seats=[];
  for(const s of input.seats){
    const binding=await db.get("SELECT connector_id FROM role_bindings WHERE role_id=? AND state='active'",[s.roleId]);
    if(!binding||s.agentId&&binding.connector_id!==s.agentId)throw Error('Invalid fixture role');
    seats.push({...s,agentId:binding.connector_id});
  }
  const result=await graph.offices.configureOffice({...input,seats},admin);
  for(const s of seats){
    await db.run('INSERT INTO role_seats VALUES(?,?)',[s.id,s.roleId]);
    await db.run('UPDATE character_roles SET primary_seat=coalesce(primary_seat,?) WHERE id=?',[s.id,s.roleId]);
  }
  await db.run('INSERT INTO office_layout_snapshots(office_id,revision,payload,created_at) VALUES(?,?,?,?)',
    [input.id,result.revision,JSON.stringify({seats:seats.map(({agentId,...s})=>s)}),Date.now()]);
  return result;
}

import {createHash} from 'node:crypto';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const caches=new WeakMap();
// Cache only revision metadata, never message bodies. Unknown/evicted cursors
// fall back to a full window. Metadata is bounded across scopes and tabs.
function snapshots(bridge){if(!caches.has(bridge))caches.set(bridge,new Map());return caches.get(bridge);}
export async function timeline(bridge,conversation,cursor='',{delta=false}={}){
  const role=bridge.roles?.selected(conversation),scope=role?'role:'+role.id:conversation;
  const desktop=role?.desktop&&bridge.desktop?.recent?await bridge.desktop.recent(role.session):null;
  const selected=bridge.roles?.selected(conversation),now=selected?'role:'+selected.id:conversation;
  if(now!==scope)return {scope:now,changed:false,selectionChanged:true};
  const active=bridge.active.get(scope),task=bridge.tasks?.get(scope)||null;
  const outputs=role&&bridge.artifacts?bridge.artifacts.recent(role.id):[];
  const metadata=bridge.store.timelineStamp(scope),marks=new Map(metadata.map(row=>[row.id,digest([row,active?.id===row.id?active.revision:null])])),outputVersion=digest(outputs),desktopVersion=digest(desktop);
  const version=digest([scope,[...marks],outputVersion,desktopVersion,task]);
  const base={scope,cursor:version,changed:version!==cursor,busy:Boolean(active||task||role&&bridge.roles.locks.has(role.id)),task,desktopStatus:desktop?.status||null};
  if(version===cursor)return base;
  const cache=snapshots(bridge),previous=cache.get(cursor),old=previous?.scope===scope?previous:null;
  const outputsChanged=!delta||!old||old.outputVersion!==outputVersion,desktopChanged=!delta||!old||old.desktopVersion!==desktopVersion;
  const changedIds=new Set([...marks].filter(([id,mark])=>!delta||!old||old.marks.get(id)!==mark||outputsChanged).map(([id])=>id));
  const history=(changedIds.size?bridge.store.history(scope,[...changedIds]):[]).filter(run=>changedIds.has(run.id)).map(run=>({...run,memory:bridge.memories?.summary(run.id),timings:bridge.store.timing(run.id),files:bridge.artifacts?.forRun(run.id)||[],attachments:bridge.attachments?.history(scope,run.id)||[],...(active?.id===run.id?{text:active.text,first_ms:active.firstMs??run.first_ms,phase:active.phase}:{})}));
  cache.delete(version);cache.set(version,{scope,marks,outputVersion,desktopVersion});while(cache.size>128)cache.delete(cache.keys().next().value);
  return {...base,reset:!old,windowIds:[...marks.keys()],history,...(outputsChanged?{outputs}:{}),...(desktopChanged?{desktop}:{})};
}

// A stale request must never draw a previous role's messages into the new role.
// One poll per scope at a time, no resending model requests on reconnect.
export function createTimelineSync({fetchSnapshot,getScope,onRun,onDesktop,onStatus=()=>{}}){
  let scope=null,generation=0,cursor='',pending=null,desktop=null,outputs=[];const seen=new Map();
  function reset(next){scope=next;generation++;cursor='';seen.clear();pending=null;desktop=null;outputs=[];}
  async function refresh(){
    const next=getScope();if(next!==scope)reset(next);
    if(!next)return;
    if(pending)return pending;
    const epoch=generation,requestedScope=scope;
    const task=(async()=>{
      const result=await fetchSnapshot(cursor);
      if(epoch!==generation||requestedScope!==getScope()||result.scope!==requestedScope||result.selectionChanged)return;
      onStatus(result);
      if(!result.changed)return;
      for(const run of result.history||[]){const signature=JSON.stringify(run);if(seen.get(run.id)===signature)continue;onRun(run);seen.set(run.id,signature);}
      if(Object.hasOwn(result,'desktop'))desktop=result.desktop;
      if(Object.hasOwn(result,'outputs'))outputs=result.outputs;
      onDesktop(desktop,outputs);cursor=result.cursor;
      // A delta contains only changed records. Keep signatures for the full window.
      const present=new Set(result.windowIds||(result.history||[]).map(r=>r.id));for(const id of seen.keys())if(!present.has(id))seen.delete(id);
    })();
    pending=task;try{await task;}finally{if(pending===task)pending=null;}
  }
  return {refresh,reset};
}
export function taskText(task,now=Date.now()){
  if(!task)return '';
  return `${task.label} · 已用 ${Math.max(0,Math.floor((now-task.started)/1000))} 秒`;
}

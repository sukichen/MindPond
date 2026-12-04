// Preserve the reader's position while a reply grows. Sending a new message
// explicitly follows the conversation; incoming chunks only follow at the end.
export function updateChat(list,change,{force=false}={}){
  const follow=force||list.scrollHeight-list.scrollTop-list.clientHeight<48;
  const result=change();
  if(follow)list.scrollTop=Math.max(0,list.scrollHeight-list.clientHeight);
  return result;
}

// Render the first text immediately, then coalesce frequent model chunks.
// A terminal event always cancels the pending render before displaying its text.
export function createStreamRenderer(render,{schedule=fn=>setTimeout(fn,80),cancel=clearTimeout}={}){
  let timer=null,pending,first=true,closed=false;
  function flush(){timer=null;if(pending!==undefined){const text=pending;pending=undefined;render(text);}}
  return {
    update(text){if(closed)return;pending=text;if(first){first=false;flush();}else if(timer===null)timer=schedule(flush);},
    finish(text){if(closed)return;closed=true;if(timer!==null)cancel(timer);timer=null;pending=undefined;render(text);},
    close(){closed=true;if(timer!==null)cancel(timer);timer=null;pending=undefined;}
  };
}

export async function readChatEvents(stream,onEvent){
  const reader=stream.getReader(),decoder=new TextDecoder();let buffer='';
  const line=text=>{if(text.trim())onEvent(JSON.parse(text));};
  try{
    while(true){
      const {value,done}=await reader.read();
      buffer+=done?decoder.decode():decoder.decode(value,{stream:true});
      let end;while((end=buffer.indexOf('\n'))>=0){line(buffer.slice(0,end));buffer=buffer.slice(end+1);}
      if(done){line(buffer);return;}
    }
  }finally{reader.releaseLock();}
}

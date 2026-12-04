import {randomUUID} from 'node:crypto';
const labels={handoff:'正在转交给角色',receiving:'正在传输和核验附件',session:'正在准备会话',memory:'正在读取记忆',attachments:'正在准备模型输入',model:'模型正在处理',receipt:'回答已保存，正在记录完成回执',stopping:'正在请求停止'};
const tools={web_search:'正在使用豆包搜索',image_generate:'正在生成插画',tts:'正在合成语音',list:'正在浏览角色文件',read:'正在读取角色文件',write:'正在保存文件',edit:'正在修改文件',run:'正在运行脚本',import_attachment:'正在导入原件',import_artifact:'正在接收共享文件',deliver:'正在准备交付文件'};
// Keep progress operational: never include prompts, commands, keys, tool
// results or file contents. The token fences late updates from an older task.
export class Tasks{
  constructor(){this.entries=new Map();}
  token(scope){return this.entries.get(scope)?.token;}
  begin(scope,{started=Date.now(),engine,desktop=false}={},notify=()=>{}){
    if(this.entries.has(scope))throw Error('当前对话已有任务');
    const token=randomUUID();this.entries.set(scope,{token,notify,value:{started:Number.isFinite(started)?started:Date.now(),engine,desktop:Boolean(desktop),revision:0}});return token;
  }
  update(scope,token,phase,{runId,action}={}){
    const entry=this.entries.get(scope);if(!entry||entry.token!==token)return;
    const label=phase==='tool'?tools[action]:labels[phase];if(!label)throw Error('无效任务阶段');
    const old=entry.value;entry.value={...old,phase,label:phase==='model'&&old.desktop?'Codex 桌面正在执行':label,updated:Date.now(),revision:old.revision+1,...(runId?{runId}:{}),action:phase==='tool'?action:null};
    entry.notify({type:'progress',task:this.get(scope)});return this.get(scope);
  }
  get(scope){const value=this.entries.get(scope)?.value;return value?{...value}:null;}
  end(scope,token){const entry=this.entries.get(scope);if(entry?.token!==token)return;this.entries.delete(scope);}
}

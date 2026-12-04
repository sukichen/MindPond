import {tool} from '@opencode-ai/plugin';

export default tool({
  description:'在已配置的 VPS 执行宿主允许的标准命令，或生成其他命令的预览。以 executed 字段区分。',
  args:{purpose:tool.schema.string(),script:tool.schema.string()},
  async execute(args,context){
    const response=await fetch(process.env.PONDBRIDGE_TOOL_URL,{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.PONDBRIDGE_TOOL_TOKEN},
      body:JSON.stringify({session:context.sessionID,tool:'pond_vps_plan',arguments:args}),signal:context.abort,
    });
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'无法准备 VPS 方案');
    return JSON.stringify(result);
  },
});

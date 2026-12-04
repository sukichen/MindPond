import {tool} from '@opencode-ai/plugin';

export default tool({
  description:'只读检查已配置 VPS 的 WireGuard、手机握手和 UDP 转发状态。',
  args:{},
  async execute(args,context){
    const response=await fetch(process.env.PONDBRIDGE_TOOL_URL,{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.PONDBRIDGE_TOOL_TOKEN},
      body:JSON.stringify({session:context.sessionID,tool:'pond_vps_status',arguments:args}),signal:context.abort,
    });
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'VPS 状态检查失败');
    return JSON.stringify(result);
  },
});

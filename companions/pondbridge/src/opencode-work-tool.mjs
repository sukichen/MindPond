import {tool} from '@opencode-ai/plugin';
export default tool({
  description:'主人开关控制的编程工作员。dispatch 用稳定 key、干净 Git 仓库绝对路径 repository、含验收条件的 task 和必要 context 派工。宿主创建独立会话和 worktree，等待并返回 submitted/failed 等真实状态。默认关闭，仅指定主管可用，一次一个工作员，禁止递归派工；不继承全部聊天或私人记忆。submitted 不是验收通过，必须检查返回的 worktree/diff/工具回执；不自动合并或部署。status/stop 用 jobId 查询或停止本主管的任务；inspect 读取结束任务的实际 diff 和新文件预览。',
  args:{action:tool.schema.enum(['dispatch','status','stop','inspect']),key:tool.schema.string().optional(),repository:tool.schema.string().optional(),task:tool.schema.string().optional(),context:tool.schema.string().optional(),timeoutSeconds:tool.schema.number().int().optional(),jobId:tool.schema.string().optional()},
  async execute(args,context){
    const r=await fetch(process.env.PONDBRIDGE_TOOL_URL,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.PONDBRIDGE_TOOL_TOKEN},body:JSON.stringify({session:context.sessionID,tool:'pond_work',arguments:args}),signal:context.abort});
    const result=await r.json();if(!r.ok)throw Error(result.error||'派工失败');return JSON.stringify(result);
  }
});

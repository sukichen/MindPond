import {tool} from '@opencode-ai/plugin';
export default tool({
  description:'用该角色配置的生图模型生成一张插画或背景。输入纯图片描述，返回角色目录的 PNG 路径。每轮最多生成一张；文字另行排版。',
  args:{prompt:tool.schema.string(),aspect:tool.schema.enum(['landscape','square','portrait']).optional()},
  async execute(args,context){
    const response=await fetch(process.env.PONDBRIDGE_TOOL_URL,{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.PONDBRIDGE_TOOL_TOKEN},
      body:JSON.stringify({session:context.sessionID,tool:'pond_image',arguments:args}),signal:context.abort,
    });
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'插画生成失败');
    return JSON.stringify(result);
  },
});

import {tool} from '@opencode-ai/plugin';
export default tool({
  description:'用豆包搜索公开网页和实时信息。天气查询写明城市及日期。根据结果引用来源和更新时间。',
  args:{query:tool.schema.string(),timeRange:tool.schema.enum(['OneDay','OneWeek','OneMonth','OneYear']).optional()},
  async execute(args,context){
    const response=await fetch(process.env.PONDBRIDGE_TOOL_URL,{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.PONDBRIDGE_TOOL_TOKEN},
      body:JSON.stringify({session:context.sessionID,tool:'pond_search',arguments:args}),signal:context.abort,
    });
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'豆包搜索失败');
    return JSON.stringify(result);
  },
});

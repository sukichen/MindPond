export async function probeMindPond(adminURL,mcpURL){
  const checks=await Promise.all([['MindPond 管理接口',adminURL+'/ready',false],['MindPond 角色与记忆接口',mcpURL+'/mcp',true]].map(async([name,url,mcp])=>{
    try{const response=await fetch(url,{signal:AbortSignal.timeout(2000),redirect:'error'});await response.body?.cancel();return {name,online:mcp?[200,400,401,403,405,406].includes(response.status):response.status===200};}catch{return {name,online:false};}
  }));
  return {online:checks.every(x=>x.online),checks,checkedAt:Date.now()};
}
export class Dependencies{
  constructor(office,{intervalMs=15000}={}){this.office=office;this.intervalMs=intervalMs;this.state={online:null,checks:[],checkedAt:0};}
  async check(){
    if(this.pending)return this.pending;
    this.pending=(async()=>{const next=await probeMindPond(this.office.adminURL,this.office.mcpURL);if(next.online!==this.state.online)console.log(JSON.stringify({event:'mindpond_dependency',online:next.online,failed:next.checks.filter(x=>!x.online).map(x=>x.name)}));this.state=next;return next;})().finally(()=>{this.pending=null;});return this.pending;
  }
  start(){void this.check();this.timer=setInterval(()=>void this.check(),this.intervalMs);this.timer.unref();}
  snapshot(){return this.state;}
  async close(){clearInterval(this.timer);await this.pending;}
}

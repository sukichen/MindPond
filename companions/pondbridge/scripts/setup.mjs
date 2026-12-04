import {mkdirSync,writeFileSync,existsSync,copyFileSync,chmodSync} from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {config,systemPrompt} from '../src/config.mjs';
const cfg=config();
for(const d of ['','work','config','data','cache','state','codex-home'])mkdirSync(path.join(cfg.runtime,d),{recursive:true,mode:0o700});
const source=path.join(process.env.PONDBRIDGE_CODEX_AUTH_HOME||path.join(homedir(),'.codex'),'auth.json');
const dest=path.join(cfg.runtime,'codex-home','auth.json');
if(!existsSync(dest)&&existsSync(source)){copyFileSync(source,dest);chmodSync(dest,0o600);console.log('已准备独立 Codex 登录文件（未显示凭据）。');}
const model=cfg.opencodeModel;
const provider=model.split('/')[0];
const modelID=model.slice(provider.length+1);
const models={'glm-5.3-flash':{name:'glm-5.3-flash',limit:{context:128000,output:4096}},[modelID]:{name:modelID,limit:{context:128000,output:4096}},'deepseek-v4.1-flash':{name:'deepseek-v4.1-flash',limit:{context:1024000,output:65536},modalities:{input:['text','image'],output:['text']}}};
const opencode={
  $schema:'https://opencode.ai/config.json',autoupdate:false,share:'disabled',snapshot:false,
  model,small_model:model,default_agent:'pond-chat',
  provider:{[provider]:{npm:process.env.OPENCODE_API==='chat'?'@ai-sdk/openai-compatible':'@ai-sdk/openai',name:'Ark Agent Plan',options:{baseURL:process.env.ARK_BASE_URL||'https://ark.cn-beijing.volces.com/api/plan/v3',apiKey:'{env:PONDBRIDGE_ARK_API_KEY}'},models}},
  agent:{'pond-chat':{description:'私人快速聊天',mode:'primary',prompt:systemPrompt,permission:{'*':'deny'}}},
  permission:{'*':'deny'},
};
writeFileSync(path.join(cfg.runtime,'config','opencode.json'),JSON.stringify(opencode,null,2),{mode:0o600});
console.log('OpenCode 配置已准备：独立目录、聊天 agent、工具禁用。未调用模型。');

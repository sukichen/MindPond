import {readFileSync,writeFileSync,renameSync,mkdirSync,copyFileSync,chmodSync,existsSync,unlinkSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {randomBytes} from 'node:crypto';
import path from 'node:path';
export class AppSettings{
  constructor({bridge,envFile,configFile,runtime,restart,restartDelay=750}){
    Object.assign(this,{bridge,envFile,configFile,runtime,restart,restartDelay});this.restarting=false;this.restartError='';
    bridge.store.db.exec('CREATE TABLE IF NOT EXISTS app_settings(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,updated INTEGER NOT NULL)');
  }
  require(c){this.bridge.roles.require(c);}
  defaults(selectedModel){
    const native=JSON.parse(readFileSync(this.configFile,'utf8')),model=selectedModel||this.bridge.engines.opencode.model||native.model,split=model.indexOf('/'),provider=model.slice(0,split),p=native.provider?.[provider],m=p?.models?.[model.slice(split+1)];
    return {provider,baseURL:p?.options?.baseURL||'',api:p?.npm==='@ai-sdk/openai'?'openai-responses':p?.npm==='@ai-sdk/anthropic'?'anthropic':'openai-chat',modelId:model.slice(split+1),supportsImages:m?.modalities?.input?.includes('image')===true,contextWindow:m?.limit?.context||128000,maxOutputTokens:m?.limit?.output||8192};
  }
  get(){const row=this.bridge.store.db.prepare("SELECT revision FROM app_settings WHERE id='default-provider'").get();return {...this.defaults(),revision:row?.revision||0,keyConfigured:Boolean(parseEnv(readFileSync(this.envFile,'utf8')).PONDBRIDGE_ARK_API_KEY),available:typeof this.restart==='function',restarting:this.restarting,error:this.restartError};}
  busy(){
    if(this.bridge.collaboration?.running.size||this.bridge.pendingTurns||this.bridge.configuring||this.bridge.active.size||this.bridge.roles.locks.size||this.bridge.roles.provisioning.size||this.bridge.attachments?.pending.size||this.bridge.roles.transfers.size)return true;
    return this.bridge.store.db.prepare("SELECT count(*) n FROM deliveries WHERE status IN ('processing','sending') AND updated>?").get(Date.now()-600000).n>0;
  }
  atomic(file,raw){const tmp=file+'.'+randomBytes(6).toString('hex')+'.tmp';try{writeFileSync(tmp,raw,{mode:0o600,flag:'wx'});renameSync(tmp,file);chmodSync(file,0o600);}finally{if(existsSync(tmp))unlinkSync(tmp);}}
  save(c,input){
    this.require(c);if(!this.restart)throw Error('当前启动方式不支持从页面自动重载默认 Key');if(this.restarting)throw Error('正在重连服务，请稍后再保存');
    const state=this.get();if(!Number.isInteger(input?.expectedRevision)||input.expectedRevision!==state.revision)throw Error('默认 Key 设置已更新，请重新打开设置页');
    const key=typeof input.apiKey==='string'?input.apiKey.trim():'';if(key.length<8||key.length>4096||/[\x00-\x20\x7f{}]/.test(key))throw Error('请输入有效的新 API Key，不能包含空白或配置占位符');
    const raw=readFileSync(this.envFile,'utf8'),before=parseEnv(raw);if(before.PONDBRIDGE_ARK_API_KEY===key)return {...state,changed:false};
    if(this.busy())throw Error('还有任务、附件或 QQ 消息正在处理，请完成后再修改默认 Key');
    const pattern=/^(?:export[ \t]+)?PONDBRIDGE_ARK_API_KEY[ \t]*=.*$/gm;
    const next=Object.hasOwn(before,'PONDBRIDGE_ARK_API_KEY')?raw.replace(pattern,'PONDBRIDGE_ARK_API_KEY='+key):raw+(raw.endsWith('\n')?'':'\n')+'PONDBRIDGE_ARK_API_KEY='+key+'\n';
    const after=parseEnv(next);if(after.PONDBRIDGE_ARK_API_KEY!==key||Object.entries(before).some(([name,value])=>name!=='PONDBRIDGE_ARK_API_KEY'&&after[name]!==value))throw Error('环境配置格式无法安全更新，原设置保留');
    const dir=path.join(this.runtime,'settings-backups');mkdirSync(dir,{recursive:true,mode:0o700});chmodSync(dir,0o700);const backup=path.join(dir,Date.now()+'-'+randomBytes(4).toString('hex')+'.env');copyFileSync(this.envFile,backup);chmodSync(backup,0o600);
    this.restarting=true;this.restartError='';
    try{
      this.atomic(this.envFile,next);this.bridge.store.db.prepare("INSERT INTO app_settings VALUES('default-provider',?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,updated=excluded.updated").run(state.revision+1,Date.now());
    }catch{this.atomic(this.envFile,raw);this.restarting=false;throw Error('默认 Key 保存失败，原配置已恢复');}
    this.timer=setTimeout(()=>{Promise.resolve().then(()=>this.restart()).catch(()=>{this.restarting=false;this.restartError='Key 已保存，服务重连失败；请重新启动 Pondbridge 后使用。';});},this.restartDelay);this.timer.unref();
    return {...this.get(),changed:true};
  }
  close(){clearTimeout(this.timer);}
}

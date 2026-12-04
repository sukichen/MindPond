import {mkdirSync,lstatSync,realpathSync,readFileSync,writeFileSync,renameSync,unlinkSync,existsSync,chmodSync} from 'node:fs';
import path from 'node:path';
import {isIP} from 'node:net';
import {randomBytes} from 'node:crypto';
import {OpenCodeEngine} from './engines/opencode.mjs';
const packages={'openai-chat':'@ai-sdk/openai-compatible','openai-responses':'@ai-sdk/openai',anthropic:'@ai-sdk/anthropic'};
const validID=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(s);
const modelID=s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:/@+\-]{0,159}$/.test(s);
function endpoint(value){
  if(typeof value!=='string'||value.length>2048||/[{}\s]/.test(value))throw Error('请输入有效的 Provider 接口地址');
  let url;try{url=new URL(value);}catch{throw Error('请输入完整的 Provider 接口地址');}
  const host=url.hostname.replace(/^\[|\]$/g,''),lan=host==='localhost'||host==='::1'||isIP(host)===4&&(/^(127\.|10\.|192\.168\.)/.test(host)||/^172\.(1[6-9]|2\d|3[01])\./.test(host));
  if(!['https:','http:'].includes(url.protocol)||url.protocol==='http:'&&!lan||url.username||url.password||url.search||url.hash)throw Error('接口地址须使用 HTTPS；本机或局域网地址可使用 HTTP，请勿在地址中填写凭据或查询参数');
  return url.href.replace(/\/$/,'');
}
class ProviderEngine extends OpenCodeEngine{
  constructor(base,directory,config,worker){super({url:base.url,password:base.password,directory,model:config.provider+'/'+config.modelId});this.profile=config;this.worker=worker;}
  async activate(){if(this.worker){const engine=await this.worker.ready();this.url=engine.url;this.password=engine.password;this.directory=engine.directory;}}
  async request(...args){await this.activate();return super.request(...args);}
  native(model=this.model){const prefix=this.profile.provider+'/';if(!model.startsWith(prefix)||!modelID(model.slice(prefix.length)))throw Error('模型不属于此角色的 Provider，请在角色管理中设置');return this.profile.nativeId+'/'+model.slice(prefix.length);}
  async models(){const p=await this.request('/provider');return Object.keys(p.all?.find(p=>p.id===this.profile.nativeId)?.models||{}).map(id=>this.profile.provider+'/'+id);}
  supportsImages(model=this.model){return super.supportsImages(this.native(model));}
  async run(input){await this.activate();return super.run({...input,model:this.native(input.model||this.model)});}
}
// Credentials are native project configuration in a private host directory.
// Only non-secret metadata is stored in SQLite or returned to a browser/model.
export class RoleProviders{
  constructor({runtime,store,engine,workerFactory,defaultProfile}){
    Object.assign(this,{runtime,store,engine,workerFactory,defaultProfile});this.adapters=new Map();this.root=path.join(runtime,'role-providers');mkdirSync(this.root,{recursive:true,mode:0o700});chmodSync(this.root,0o700);
    store.db.exec('CREATE TABLE IF NOT EXISTS role_providers(role_id TEXT PRIMARY KEY,revision INTEGER NOT NULL,data TEXT NOT NULL)');
  }
  get(id){const row=this.store.db.prepare('SELECT data FROM role_providers WHERE role_id=?').get(id);return row?JSON.parse(row.data):{mode:'default',revision:0};}
  public(role){if(role.engine!=='opencode'||role.internal)return null;const {nativeId,previousModel,...config}=this.get(role.id);return {...(config.mode==='default'?this.defaultProfile?.(role):{}),...config,keyConfigured:config.mode==='custom',available:true};}
  directory(id){if(!validID(id))throw Error('角色编号无效');const dir=path.join(this.root,id);mkdirSync(dir,{recursive:true,mode:0o700});if(lstatSync(this.root).isSymbolicLink()||lstatSync(dir).isSymbolicLink()||realpathSync(dir)!==path.join(realpathSync(this.root),id))throw Error('角色 Provider 目录不安全');chmodSync(dir,0o700);return dir;}
  file(id){const file=path.join(this.directory(id),'opencode.json');if(existsSync(file)&&(!lstatSync(file).isFile()||lstatSync(file).nlink!==1))throw Error('角色 Provider 配置文件不安全');return file;}
  read(id){const file=this.file(id);if(!existsSync(file)||!lstatSync(file).isFile()||lstatSync(file).nlink!==1)throw Error('角色 Provider 凭据缺失，请在管理页重新设置');chmodSync(file,0o600);try{return JSON.parse(readFileSync(file,'utf8'));}catch{throw Error('角色 Provider 配置无法读取，请在管理页重新设置');}}
  adapter(role){const config=this.get(role.id);if(config.mode!=='custom')return this.engine;const native=this.read(role.id),provider=native.provider?.[config.nativeId];if(!provider?.options?.apiKey||provider.options.baseURL!==config.baseURL||provider.npm!==packages[config.api])throw Error('角色 Provider 凭据与设置不匹配，请重新保存');const cached=this.adapters.get(role.id);if(cached?.profile.revision===config.revision)return cached;const adapter=this.build(role,config,native);this.adapters.set(role.id,adapter);return adapter;}
  build(role,config,native){return new ProviderEngine(this.engine,this.directory(role.id),config,this.workerFactory?.(role,native));}
  async close(){await Promise.allSettled([...this.adapters.values()].map(adapter=>adapter.worker?.close()));this.adapters.clear();}
  validate(role,input,old){
    if(input?.mode==='default')return {mode:'default',revision:old.revision+1};
    if(input?.mode!=='custom')throw Error('请选择系统默认或自定义 Provider');
    const provider=typeof input.provider==='string'?input.provider.trim():'';
    if(!/^[a-z0-9][a-z0-9_-]{0,59}$/.test(provider)||['__proto__','prototype','constructor'].includes(provider))throw Error('Provider 标识使用小写字母、数字、短横线或下划线，最多 60 字符');
    const baseURL=endpoint(input.baseURL),api=input.api;if(!packages[api])throw Error('请选择支持的 API 协议');
    const modelId=typeof input.modelId==='string'?input.modelId.trim():'';if(!modelID(modelId)||provider.length+1+modelId.length>200)throw Error('请输入有效的模型 ID，最长 160 字符，完整 Provider/模型标识最长 200 字符');
    const contextWindow=input.contextWindow??128000,maxOutputTokens=input.maxOutputTokens??8192;
    if(!Number.isInteger(contextWindow)||contextWindow<1024||contextWindow>2000000||!Number.isInteger(maxOutputTokens)||maxOutputTokens<128||maxOutputTokens>200000||maxOutputTokens>contextWindow)throw Error('上下文上限须为 1024–2000000，输出上限须为 128–200000 且不超过上下文');
    if(input.supportsImages!==undefined&&typeof input.supportsImages!=='boolean')throw Error('图片能力设置无效');
    if(input.apiKey!==undefined&&typeof input.apiKey!=='string')throw Error('API Key 格式无效');let key=input.apiKey?.trim()||'';
    if(!key){if(old.mode!=='custom'||old.provider!==provider||old.baseURL!==baseURL||old.api!==api)throw Error('首次设置或更换 Provider、接口地址、协议时，请填写 API Key');key=this.read(role.id).provider?.[old.nativeId]?.options?.apiKey||'';}
    if(!key||key.length>4096||/[\x00-\x20\x7f{}]/.test(key))throw Error('API Key 不能为空、包含空白或配置占位符，最长 4096 字符');
    const config={mode:'custom',revision:old.revision+1,provider,baseURL,api,modelId,contextWindow,maxOutputTokens,supportsImages:input.supportsImages===true,nativeId:'pondbridge-role-'+role.id,previousModel:old.mode==='custom'?old.previousModel:role.model||''};
    return {config,key};
  }
  atomic(file,content){const tmp=file+'.'+randomBytes(6).toString('hex')+'.tmp';try{writeFileSync(tmp,content,{mode:0o600,flag:'wx'});renameSync(tmp,file);chmodSync(file,0o600);}finally{if(existsSync(tmp))unlinkSync(tmp);}}
  async configure(roles,role,input,expectedRevision){
    const old=this.get(role.id);if(!Number.isInteger(expectedRevision)||expectedRevision!==old.revision)throw Error('Provider 设置已更新，请重新打开管理页后保存');
    const validated=this.validate(role,input,old),config=validated.config||validated,file=this.file(role.id),before=existsSync(file)?readFileSync(file):null;
    let candidate;const priorAdapter=this.adapters.get(role.id);
    const model=config.mode==='custom'?config.provider+'/'+config.modelId:old.mode==='custom'?old.previousModel||this.engine.model:role.model;
    try{
      if(config.mode==='custom'){
        const native={
          model:config.nativeId+'/'+config.modelId,small_model:config.nativeId+'/'+config.modelId,
          enabled_providers:[config.nativeId],disabled_providers:[],
          provider:{[config.nativeId]:{
            npm:packages[config.api],name:config.provider,
            options:{baseURL:config.baseURL,apiKey:validated.key},
            models:{[config.modelId]:{
              name:config.modelId,limit:{context:config.contextWindow,output:config.maxOutputTokens},
              modalities:{input:config.supportsImages?['text','image']:['text'],output:['text']}
            }}
          }}
        };
        this.atomic(file,JSON.stringify(native,null,2));
        candidate=this.build(role,config,native);if(!(await candidate.models()).includes(config.provider+'/'+config.modelId))throw Error('provider_not_loaded');
      }else if(existsSync(file))unlinkSync(file);
      role=roles.get(role.id);role.model=model;role.modelRevision=(role.modelRevision||0)+1;role.modelUpdated=Date.now();
      this.store.db.exec('BEGIN IMMEDIATE');try{
        this.store.db.prepare('INSERT INTO role_providers VALUES(?,?,?) ON CONFLICT(role_id) DO UPDATE SET revision=excluded.revision,data=excluded.data').run(role.id,config.revision,JSON.stringify(config));roles.save(role);roles.bind(role);this.store.db.exec('COMMIT');
      }catch(e){this.store.db.exec('ROLLBACK');throw e;}
      if(candidate)this.adapters.set(role.id,candidate);else this.adapters.delete(role.id);
      await Promise.resolve(priorAdapter?.worker?.close()).catch(()=>{});return roles.public(role);
    }catch{
      if(before)this.atomic(file,before);else if(existsSync(file))unlinkSync(file);
      await candidate?.worker?.close();
      throw Error('Provider 保存或加载失败，旧设置已保留；请检查 OpenCode 后重试');
    }
  }
}

import {spawn} from 'node:child_process';
import {mkdirSync,readFileSync,copyFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {config,systemPrompt} from './config.mjs';
import {Store} from './store.mjs';
import {Bridge} from './bridge.mjs';
import {OpenCodeEngine} from './engines/opencode.mjs';
import {CodexEngine} from './engines/codex.mjs';
import {DesktopEngine} from './engines/desktop.mjs';
import {MockEngine} from './engines/mock.mjs';
import {MindPond} from './mindpond.mjs';
import {PersonalMemory} from './personal-memory.mjs';
import {OwnerMemoryConnection} from './owner-memory.mjs';
import {Office} from './office.mjs';
import {Dependencies} from './dependencies.mjs';
import {Roles,RoleMemory} from './roles.mjs';
import {Attachments} from './attachments.mjs';
import {QQ} from './qq.mjs';
import {Artifacts} from './artifacts.mjs';
import {OfficeArtifacts} from './office-artifacts.mjs';
import {createServer} from './server.mjs';
import {OpenCodeWorker} from './opencode-workers.mjs';
import {AppSettings} from './app-settings.mjs';
import {RoleProviders} from './role-providers.mjs';
import {RoleTools} from './role-tools.mjs';
import {OfficeTaskRunner} from './office-task-runner.mjs';
import {ImageGeneration} from './image-generation.mjs';
import {DoubaoSearch} from './doubao-search.mjs';
import {VpsStatus} from './vps-status.mjs';
import {VpsAdmin} from './vps-admin.mjs';
import {HostAdmin} from './host-admin.mjs';
import {SpeechSynthesis} from './speech.mjs';
import {Collaboration} from './collaboration.mjs';
import {CollaborationMcp} from './collaboration-mcp.mjs';
function roleAgents(configuration){
  configuration.agent['pond-chat'].prompt=systemPrompt;
  const role={description:'带角色权限的助手',mode:'primary',prompt:systemPrompt,permission:{'*':'deny',pond_file:'allow',pond_work:'allow'}};
  configuration.agent['pond-role']=role;
  configuration.agent['pond-role-image']={...role,permission:{...role.permission,pond_image:'allow'}};
  configuration.agent['pond-role-search']={...role,permission:{...role.permission,pond_search:'allow'}};
  configuration.agent['pond-role-image-search']={...role,permission:{...role.permission,pond_image:'allow',pond_search:'allow'}};
  for(const name of ['pond-role','pond-role-image','pond-role-search','pond-role-image-search']){
    const base=configuration.agent[name];configuration.agent[name+'-vps']={...base,permission:{...base.permission,pond_vps_status:'allow'}};
    configuration.agent[name+'-vps-admin']={...base,permission:{...base.permission,pond_vps_status:'allow',pond_vps_plan:'allow'}};
  }
}
const cfg=config();
for(const d of ['','work','codex-home'])mkdirSync(path.join(cfg.runtime,d),{recursive:true,mode:0o700});
const password=process.env.OPENCODE_SERVER_PASSWORD||(cfg.managed?randomBytes(24).toString('hex'):'');
let openCodeRestart;let child,toolEndpoint;
function startOpenCode(){if(cfg.engine!=='mock'&&cfg.managed){
  const configuration=path.join(cfg.runtime,'config','opencode.json');
  if(!existsSync(configuration))throw new Error('请先 npm run setup，再 npm start');
  const port=new URL(cfg.opencodeURL).port||'4197';
  const toolDir=path.join(cfg.runtime,'config-root','opencode','tools');mkdirSync(toolDir,{recursive:true,mode:0o700});copyFileSync(path.join(cfg.root,'src','opencode-role-tool.mjs'),path.join(toolDir,'pond_file.ts'));copyFileSync(path.join(cfg.root,'src','opencode-image-tool.mjs'),path.join(toolDir,'pond_image.ts'));
  copyFileSync(path.join(cfg.root,'src','opencode-search-tool.mjs'),path.join(toolDir,'pond_search.ts'));
  copyFileSync(path.join(cfg.root,'src','opencode-vps-tool.mjs'),path.join(toolDir,'pond_vps_status.ts'));
  copyFileSync(path.join(cfg.root,'src','opencode-vps-admin-tool.mjs'),path.join(toolDir,'pond_vps_plan.ts'));
  copyFileSync(path.join(cfg.root,'src','opencode-work-tool.mjs'),path.join(toolDir,'pond_work.ts'));
  const nativeConfig=JSON.parse(readFileSync(configuration,'utf8'));roleAgents(nativeConfig);
  child=spawn(process.env.OPENCODE_BIN||'opencode',['serve','--hostname','127.0.0.1','--port',port,'--pure'],{cwd:path.join(cfg.runtime,'work'),env:{...process.env,PONDBRIDGE_TOOL_URL:toolEndpoint.url,PONDBRIDGE_TOOL_TOKEN:toolEndpoint.token,OPENCODE_SERVER_PASSWORD:password,XDG_CONFIG_HOME:path.join(cfg.runtime,'config-root'),XDG_DATA_HOME:path.join(cfg.runtime,'data'),XDG_CACHE_HOME:path.join(cfg.runtime,'cache'),XDG_STATE_HOME:path.join(cfg.runtime,'state'),OPENCODE_CONFIG:configuration,OPENCODE_CONFIG_CONTENT:JSON.stringify(nativeConfig),OPENCODE_DISABLE_AUTOUPDATE:'true'},stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',()=>{});child.stderr.on('data',()=>{});
  child.on('error',()=>console.error('OpenCode 启动失败，请检查 OPENCODE_BIN。'));
  child.on('close',(code,signal)=>{if(closing)return;console.error(JSON.stringify({event:'opencode_exited',code,signal,restarting:true}));openCodeRestart=setTimeout(startOpenCode,1500);});
}}
const store=new Store(cfg.runtime);
const engines=cfg.engine==='mock'?{mock:new MockEngine()}:{opencode:new OpenCodeEngine({url:cfg.opencodeURL,model:cfg.opencodeModel,directory:path.join(cfg.runtime,'work'),password}),codex:new CodexEngine({directory:path.join(cfg.runtime,'work'),home:path.join(cfg.runtime,'codex-home'),model:cfg.codexModel})};
const office=cfg.engine!=='mock'?new Office({runtime:cfg.runtime,adminURL:process.env.PONDBRIDGE_OFFICE_ADMIN_URL,mcpURL:process.env.PONDBRIDGE_OFFICE_MCP_URL,operatorKey:process.env.PONDBRIDGE_OFFICE_OPERATOR_KEY,apiKey:process.env.PONDBRIDGE_OFFICE_API_KEY}):null;
const dependencies=office?new Dependencies(office):null;dependencies?.start();
const ownerConnection=process.env.PONDBRIDGE_OWNER_MEMORY_HTTP==='1'&&office?new OwnerMemoryConnection({office,runtime:cfg.runtime}):undefined;
const memory=cfg.engine==='mock'?new MindPond({}):ownerConnection||process.env.MINDPOND_STDIO_SCRIPT?new PersonalMemory(process.env,ownerConnection):new MindPond();
if(memory.warmup)void memory.warmup().then(()=>console.log(JSON.stringify({event:'memory_ready',records:memory.count}))).catch(()=>console.error('MindPond 预热失败；保留原库，下一轮可重试。'));
const bridge=new Bridge({store,engines,defaultEngine:cfg.engine,timeout:cfg.timeout,memory});
bridge.dependencies=dependencies;
if(cfg.engine!=='mock'&&process.env.PONDBRIDGE_ARK_API_KEY)bridge.speech=new SpeechSynthesis({apiKey:process.env.PONDBRIDGE_ARK_API_KEY});
try{bridge.vpsStatus=VpsStatus.load(path.join(cfg.runtime,'vps-status.json'));}
catch{console.error('VPS 状态检查配置无效，工具已停用。');}
try{const admin=VpsStatus.load(path.join(cfg.runtime,'vps-admin.json'));if(admin&&admin.roleId===bridge.vpsStatus?.roleId&&admin.host===bridge.vpsStatus.host)bridge.vpsAdmin=new VpsAdmin(store,admin);}
catch{console.error('VPS 运维配置无效，操作已停用。');}
const desktopFile=path.join(cfg.runtime,'desktop-links.json');
if(cfg.engine!=='mock'&&existsSync(desktopFile))bridge.desktop=new DesktopEngine(JSON.parse(readFileSync(desktopFile,'utf8')));
if(cfg.engine!=='mock'){bridge.roles=new Roles({store,bridge,office,personal:memory});bridge.memory=new RoleMemory(memory,bridge.roles);}
if(bridge.roles&&cfg.managed)bridge.providers=new RoleProviders({runtime:cfg.runtime,store,engine:engines.opencode,defaultProfile:role=>bridge.settings?.defaults(role.model),workerFactory:(_role,nativeConfig)=>{
  const baseConfig=JSON.parse(readFileSync(path.join(cfg.runtime,'config','opencode.json'),'utf8'));
  roleAgents(baseConfig);
  return new OpenCodeWorker({runtime:cfg.runtime,baseConfig,nativeConfig,toolEndpoint,binary:process.env.OPENCODE_BIN||'opencode'});
}});
if(bridge.roles){bridge.images=new ImageGeneration({runtime:cfg.runtime,arkKey:process.env.PONDBRIDGE_ARK_API_KEY,authHome:engines.codex.catalogHome});bridge.roleTools=new RoleTools({runtime:cfg.runtime,roles:bridge.roles,bridge});toolEndpoint=await bridge.roleTools.listen();engines.codex.roleMcp=id=>bridge.roleTools.mcpForRole(id);}
if(bridge.roleTools){
  try{bridge.hostAdmin=HostAdmin.load(store,path.join(cfg.runtime,'host-admin.json'),bridge.roleTools);}
  catch{console.error('主机执行配置无效，操作已停用。');}
}
if(bridge.roleTools){bridge.collaboration=new Collaboration({bridge,store,runtime:cfg.runtime});bridge.collaborationMcp=new CollaborationMcp({bridge,store});}
if(bridge.roles&&process.env.PONDBRIDGE_ARK_API_KEY)bridge.search=new DoubaoSearch({arkKey:process.env.PONDBRIDGE_ARK_API_KEY});
bridge.artifacts=bridge.roles?new Artifacts({runtime:cfg.runtime,store,bridge,transport:new OfficeArtifacts(bridge.roles.office)}):null;
startOpenCode();
bridge.attachments=new Attachments({runtime:cfg.runtime,store,bridge});
if(bridge.roles&&cfg.managed)bridge.settings=new AppSettings({bridge,runtime:cfg.runtime,envFile:path.join(cfg.root,'.env'),configFile:path.join(cfg.runtime,'config','opencode.json'),restart:process.env.INVOCATION_ID?()=>new Promise((resolve,reject)=>{
  const restarter=spawn('systemctl',['--user','restart','pondbridge.service'],{stdio:'ignore',detached:true});restarter.once('error',reject);restarter.once('exit',code=>code===0?resolve():reject(Error('restart_failed')));
}):null});
if(bridge.roles){
  bridge.officeTaskRunner=new OfficeTaskRunner({bridge,store,managedOpenCode:cfg.managed});
  bridge.officeTaskRunner.start();
}
const qq=cfg.qq?new QQ({bridge,store}):null;
const server=createServer({bridge,store,root:cfg.root,qq});
server.listen(cfg.port,'127.0.0.1',()=>console.log(JSON.stringify({event:'ready',url:`http://127.0.0.1:${server.address().port}`,engine:cfg.engine,qq:cfg.qq?'starting':'off'})));
void bridge.roles?.enginesSwitch.recoverPending();
if(qq)qq.connect().catch(()=>{console.error('QQ 连接失败；后台会重连，凭据未打印。');qq.reconnect();});
let closing=false;
async function close(){if(closing)return;closing=true;clearTimeout(openCodeRestart);qq?.close();server.close();await bridge.close();child?.kill('SIGTERM');setTimeout(()=>{store.close();process.exit(0);},1000).unref();}
process.on('SIGINT',close);process.on('SIGTERM',close);

import {mkdirSync,lstatSync,readdirSync,openSync,readFileSync,writeFileSync,closeSync,unlinkSync,constants,existsSync,realpathSync,statSync,readSync} from 'node:fs';
import path from 'node:path';
import {runSandbox} from './sandbox.mjs';
export {runSandbox} from './sandbox.mjs';
import http from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {imageToolDescription,imageToolSchema,imageRequest,imageModel,pngSize} from './image-generation.mjs';
import {searchDescription,searchSchema,searchRequest} from './doubao-search.mjs';
import {vpsTool} from './vps-status.mjs';
import {adminTool,directVpsCommand} from './vps-admin.mjs';
import {hostEnabled} from './host-admin.mjs';
import {LocalPrinter,PrintError,printOptions,validatePrintCall} from './printing.mjs';
import {SpeechError,speechRequest} from './speech.mjs';
import {workTool} from './collaboration.mjs';

export const defaultPermissions=()=>({read:false,write:false,execute:false});
export function permissions(value){
  if(value===undefined)return defaultPermissions();
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['read','write','execute'].includes(k))||Object.values(value).some(v=>typeof v!=='boolean'))throw Error('权限格式无效');
  const p={...defaultPermissions(),...value};
  if(p.write&&!p.read||p.execute&&(!p.read||!p.write))throw Error('编辑需要读取权限，运行脚本需要读取与编辑权限');
  return p;
}
export const toolDescription='在当前角色专属目录操作文件。action: list/read/write/edit/run/import_attachment/import_artifact/deliver。path 使用相对路径；read 可用 source=templates 读取已配置的参考模板；edit 只替换一次精确匹配的 oldText。run 按当前角色模式运行。在沙箱模式使用 /workspace；在主机模式直接在真实本机执行 command，无需逐条确认，purpose 写明用途。可用 cwd 指定起始目录；background=true 启动长任务，返回 jobId 后用 action=process 查询，operation=stop 停止。timeoutSeconds 前台最多180秒、后台最多86400秒。asRoot=true 使用本机管理员通道运行需要 root 的命令。主机模式用 source=host 或绝对 path 对本机任意有权访问的路径 list/read/write/edit，支持隐藏文件和符号链接；相对 workspace 路径仍是角色文件目录。必须检查返回的退出码。import_attachment 用 attachmentId 把当前角色收到的原件复制到 path。import_artifact 用 artifactId 从 MindPond 下载当前角色有权读取的文件并保存到 path；服务器检查权限，宿主校验 SHA-256。deliver 用 path 将已生成文件提交到本轮交付队列；只返回已排队，宿主负责 QQ 发送和网页下载，不能声称已送达。每轮最多 3 个文件、单个 25 MB、合计 50 MB。printers 不传 printer 时列出队列，传 printer 时读取这台的选项、可用值和默认值。print 用 path、printer 和可选 options 键值对提交角色目录中的 PDF，需打印授权。打印失败返回 error.code、field、expected、submission、retry 及 usage 调用示例。仅在未提交且参数可更正时修正后重试。tts 用豆包语音把 text 合成为 MP3；voice 可选 zh-CN 或 en-US，speed 0.65–1.6，filename 为 .mp3 文件名，deliver=true 实际提交交付。TTS 出错返回错误码、字段和用法。权限由宿主逐次检查。';
export const toolSchema={type:'object',properties:{action:{type:'string',enum:['list','read','write','edit','run','process','import_attachment','import_artifact','deliver','printers','print','tts']},path:{type:'string'},printer:{type:'string'},text:{type:'string',description:'要逐字朗读的正文'},voice:{type:'string',enum:['zh-CN','en-US']},speed:{type:'number',minimum:0.65,maximum:1.6},filename:{type:'string'},deliver:{type:'boolean'},options:{type:'object',additionalProperties:{type:'string'},description:'打印选项；名称和值以 printers 返回的目录为准'},source:{type:'string',enum:['workspace','templates','host']},content:{type:'string'},oldText:{type:'string'},newText:{type:'string'},command:{type:'string'},cwd:{type:'string'},background:{type:'boolean'},asRoot:{type:'boolean'},timeoutSeconds:{type:'integer'},jobId:{type:'string'},operation:{type:'string',enum:['status','stop']},offset:{type:'integer',minimum:0},purpose:{type:'string'},attachmentId:{type:'string'},artifactId:{type:'string'}},required:['action'],additionalProperties:false};
export const dynamicTool={type:'function',name:'pond_file',description:toolDescription,inputSchema:toolSchema};
const imageTool={name:'pond_image',description:imageToolDescription,inputSchema:imageToolSchema};
const searchTool={name:'pond_search',description:searchDescription,inputSchema:searchSchema};
const limit=512*1024;
const imageEnabled=(role,bridge)=>Boolean(bridge.images&&role?.permissions?.read&&role.permissions.write&&Object.hasOwn(imageModel,role.imageProvider));
const searchEnabled=(role,bridge)=>Boolean(bridge.search&&role?.searchEnabled===true);
const vpsEnabled=(role,bridge)=>Boolean(role&&bridge.vpsStatus?.roleId===role.id&&!role.desktop);
const vpsAdminEnabled=(role,bridge)=>Boolean(vpsEnabled(role,bridge)&&bridge.vpsAdmin?.roleId===role.id);
export class RoleTools{
  constructor({runtime,roles,bridge,templates=process.env.PONDBRIDGE_TEMPLATES_DIR,runner=runSandbox,printer=LocalPrinter.available()?new LocalPrinter():null}){
    Object.assign(this,{runtime,roles,bridge,templates,runner,printer});this.active=new Map();this.busy=new Set();this.mcpTokens=new Map();this.token=randomBytes(32).toString('hex');
    roles.store.db.exec('CREATE TABLE IF NOT EXISTS role_tool_calls(id INTEGER PRIMARY KEY,role_id TEXT,run_id TEXT,action TEXT,status TEXT,at INTEGER,detail TEXT)');
    this.workspaceRoot=path.join(runtime,'role-workspaces');mkdirSync(this.workspaceRoot,{recursive:true,mode:0o700});
  }
  root(role,{create=true}={}){if(!/^[a-zA-Z0-9_-]{1,100}$/.test(role.id))throw Error('角色目录编号无效');const root=path.join(this.workspaceRoot,role.id);if(!create)return root;mkdirSync(root,{recursive:true,mode:0o700});if(lstatSync(root).isSymbolicLink()||realpathSync(root)!==path.join(realpathSync(this.workspaceRoot),role.id))throw Error('角色目录不安全');return root;}
  safe(root,relative='.',create=false){
    if(typeof relative!=='string'||relative.length>1000||relative.includes('\0')||path.isAbsolute(relative)||relative.split(/[\\/]/).includes('..')||relative.includes('\\'))throw Error('仅允许角色目录中的相对路径');
    const target=path.resolve(root,relative);if(target!==root&&!target.startsWith(root+path.sep))throw Error('路径超出角色目录');
    let current=root;const segments=path.relative(root,target).split(path.sep).filter(Boolean);
    for(let i=0;i<segments.length;i++){current=path.join(current,segments[i]);try{const st=lstatSync(current);if(st.isSymbolicLink()||!st.isFile()&&!st.isDirectory()||st.isFile()&&st.nlink!==1)throw Error('不能访问符号链接或特殊文件');if(i<segments.length-1&&!st.isDirectory())throw Error('父路径不是目录');}catch(e){if(e.code!=='ENOENT')throw e;if(!create)throw Error('文件不存在');if(i<segments.length-1)mkdirSync(current,{mode:0o700});}}
    return target;
  }
  hostFile(workspace,args){
    const file=path.resolve(workspace,args.path||'.');
    if(file.includes('\0'))throw Error('无效的本机文件路径');
    if(args.action==='list')return {path:file,files:readdirSync(file,{withFileTypes:true}).slice(0,1000).map(x=>({name:x.name,directory:x.isDirectory(),symlink:x.isSymbolicLink()}))};
    if(args.action==='read'){
      const fd=openSync(file,'r');try{if(!statSync(file).isFile())throw Error('请读取普通文件；设备与进程信息可用 run 查询');const b=Buffer.alloc(60001),n=readSync(fd,b,0,b.length,0);return {path:file,content:b.subarray(0,Math.min(n,60000)).toString('utf8'),truncated:n>60000};}finally{closeSync(fd);}
    }
    let content=args.content;
    if(args.action==='edit'){const old=readFileSync(file,'utf8');if(typeof args.oldText!=='string'||!args.oldText||typeof args.newText!=='string'||old.split(args.oldText).length!==2)throw Error('oldText 必须在原文件中恰好匹配一次');content=old.replace(args.oldText,()=>args.newText);}
    if(typeof content!=='string'||Buffer.byteLength(content)>limit)throw Error('文件内容应为文本且不超过 512 KB');
    mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,content);return {saved:true,path:file,bytes:Buffer.byteLength(content)};
  }
  list(role,relative='.'){
    if(this.busy.has(role.id))throw Error('文件操作进行中，请稍后刷新');const root=this.root(role),folder=this.safe(root,relative),out=[];
    if(!lstatSync(folder).isDirectory())throw Error('请选择目录');
    for(const item of readdirSync(folder,{withFileTypes:true}).slice(0,200)){if(!item.isFile()&&!item.isDirectory())continue;try{const file=this.safe(root,path.relative(root,path.join(folder,item.name))),s=lstatSync(file);out.push({name:item.name,path:path.relative(root,file),directory:s.isDirectory(),size:s.size,updated:s.mtimeMs});}catch{}}
    return {path:relative,files:out};
  }
  openDownload(role,relative){if(this.busy.has(role.id))throw Error('文件操作进行中，请稍后下载');const file=this.safe(this.root(role),relative),fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW),st=lstatSync(file);if(!st.isFile()){closeSync(fd);throw Error('不能下载目录');}return {fd,size:st.size,name:path.basename(file)};}
  mcpForRole(roleId){if(!this.mcpTokens.has(roleId))this.mcpTokens.set(roleId,randomBytes(32).toString('hex'));return this.server?'http://127.0.0.1:'+this.server.address().port+'/mcp/'+this.mcpTokens.get(roleId):null;}
  capabilities(role){
    return {mcpURL:this.mcpForRole(role.id),imageEnabled:imageEnabled(role,this.bridge),searchEnabled:searchEnabled(role,this.bridge),vpsEnabled:vpsEnabled(role,this.bridge),vpsAdminEnabled:vpsAdminEnabled(role,this.bridge),collaborationEnabled:Boolean(this.bridge.collaboration?.enabled(role))};
  }
  enter(role,runId,signal,{deliveryRecipients=[],requester,requestText,allowPrint=false,assertAuthority}={}){if(this.active.has(role.session))throw Error('角色工具会话已在使用');const lease={roleId:role.id,runId,signal,deliveryRecipients,requester,requestText,allowPrint,assertAuthority,searches:new Map()};this.active.set(role.session,lease);return {call:args=>this.call(role.session,args),...this.capabilities(role),printEnabled:this.canPrint(role,requester),speechEnabled:this.canSpeak(role,requester),release:()=>{if(this.active.get(role.session)===lease)this.active.delete(role.session);}};}
  canPrint(role,requester){return Boolean(this.printer&&role?.status==='active'&&!role.desktop&&role.permissions?.read&&role.printEnabled&&requester&&this.roles.authorized(requester));}
  canSpeak(role,requester){return Boolean(this.bridge.speech&&role?.status==='active'&&!role.desktop&&role.permissions?.write&&requester&&this.roles.authorized(requester));}
  async speak(role,runId,request,{requester,signal,recipients=[]}){
    if(!this.bridge.speech)throw new SpeechError('TTS_UNAVAILABLE','豆包语音需要系统默认的 Ark Agent Plan API Key。',{status:503});
    if(!this.canSpeak(role,requester))throw new SpeechError('TTS_PERMISSION_REQUIRED','当前角色需要文件编辑权限和已授权的私聊。',{status:403});
    if(request.deliver&&!this.bridge.artifacts)throw new SpeechError('DELIVERY_UNAVAILABLE','音频交付尚未配置。',{status:503});
    if(this.busy.has(role.id))throw new SpeechError('ROLE_BUSY','角色正在处理文件，请稍候重试。',{status:409});
    this.busy.add(role.id);
    const scope='role:'+role.id,token=this.bridge.tasks?.token(scope);
    if(this.bridge.tasks?.get(scope)?.runId===runId)this.bridge.tasks.update(scope,token,'tool',{action:'tts'});
    let status='failed',detail='';
    try{
      const audio=await this.bridge.speech.generate(request,signal),current=this.roles.get(role.id);
      if(signal.aborted||!this.canSpeak(current,requester)||current.session!==role.session)throw new SpeechError('TTS_PERMISSION_CHANGED','角色授权已变化，音频未保存。',{status:409});
      const relative=`pond-audio/${randomBytes(12).toString('hex')}/${request.filename}`;
      const filename=this.safe(this.root(role),relative,true);
      writeFileSync(filename,audio,{mode:0o600,flag:'wx'});
      const result={ok:true,saved:true,path:relative,provider:'doubao',voice:request.voice,speed:request.speed,bytes:audio.length};
      if(request.deliver){
        try{Object.assign(result,await this.bridge.artifacts.publish(current,runId,relative,{recipients,signal}));}
        catch{throw new SpeechError('AUDIO_DELIVERY_FAILED','MP3 已保存。文件交付失败，可用 pond_file action=deliver 提交已保存文件。',{path:relative,status:502});}
      }
      status='completed';detail=JSON.stringify({path:relative,voice:request.voice,bytes:audio.length});return result;
    }catch(error){detail=error.code||'TTS_FAILED';if(error instanceof SpeechError)throw error;throw new SpeechError('TTS_FAILED','保存语音文件失败。',{status:502});}
    finally{
      this.busy.delete(role.id);
      if(this.bridge.tasks?.get(scope)?.runId===runId&&!signal.aborted)this.bridge.tasks.update(scope,token,'model');
      this.roles.store.db.prepare('INSERT INTO role_tool_calls(role_id,run_id,action,status,at,detail) VALUES(?,?,?,?,?,?)').run(role.id,runId,'tts',status,Date.now(),detail);
    }
  }
  async print(role,relative,printer,signal,options){
    if(typeof relative!=='string'||!relative.toLowerCase().endsWith('.pdf'))throw new PrintError('INVALID_PATH','请输入角色目录中的 PDF 相对路径。',{field:'path',expected:'作业/练习.pdf'});
    let fd;
    try{({fd}=this.openDownload(role,relative));}
    catch(error){throw new PrintError('PDF_UNAVAILABLE',error.message,{field:'path',expected:'用 pond_file 的 list 确认角色目录中的 PDF 相对路径'});}
    try{return await this.printer.submit(fd,printer,signal,options);}finally{closeSync(fd);}
  }
  async printCall(role,lease,args){
    if(!this.canPrint(role,lease.requester))throw new PrintError('PRINT_PERMISSION_REQUIRED','请在网页角色管理中开启局域网打印。',{status:403});
    validatePrintCall(args);
    if(args.action==='printers')return args.printer?this.printer.options(args.printer,lease.signal):this.printer.list(lease.signal);
    if(!lease.allowPrint)throw new PrintError('PRINT_REQUEST_REQUIRED','本轮没有识别到明确的打印请求。请在私聊说明要打印什么，或用 /print 提交已有 PDF。',{status:403});
    const options=printOptions(args.options),key=JSON.stringify([args.path,args.printer,options]);
    if(lease.printJob?.key===key)return lease.printJob.result;
    if(lease.printJob){
      const job=lease.printJob.receipt?.job;
      throw new PrintError('PRINT_ALREADY_ATTEMPTED','本轮已有另一项打印请求。',{job,submission:job?'submitted':'unknown',status:409});
    }
    const entry={key};lease.printJob=entry;
    entry.result=this.print(role,args.path,args.printer,lease.signal,options).then(receipt=>{
      entry.receipt=receipt;return receipt;
    }).catch(error=>{
      // Only a confirmed preflight failure can release this turn's slot.
      if(error instanceof PrintError&&error.submission==='not_submitted'){
        if(lease.printJob===entry)delete lease.printJob;
        throw error;
      }
      throw error instanceof PrintError?error:new PrintError('SUBMISSION_UNKNOWN','打印状态待核对，请先检查 CUPS 队列。',{submission:'unknown',status:502});
    });
    return entry.result;
  }
  checkVps(role,lease,args){
    if(!vpsEnabled(role,this.bridge))throw Error('此角色没有 VPS 状态检查权限');
    if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length)throw Error('VPS 状态检查不接受参数');
    return lease.vpsCheck??=(async()=>{
      let status='failed';
      try{
        const result=await this.bridge.vpsStatus.check(lease.signal);
        lease.signal.throwIfAborted();
        if(this.active.get(role.session)!==lease)throw Error('本轮角色任务已结束');
        status='completed';return result;
      }finally{
        this.roles.store.db.prepare('INSERT INTO role_tool_calls(role_id,run_id,action,status,at,detail) VALUES(?,?,?,?,?,?)').run(role.id,lease.runId,'vps_status',status,Date.now(),'');
      }
    })();
  }
  async search(role,lease,args){
    if(!searchEnabled(role,this.bridge))throw Error('请在网页角色管理中开启豆包搜索');
    const request=searchRequest(args),key=JSON.stringify(request);
    if(lease.searches.has(key))return lease.searches.get(key);
    if(lease.searches.size>=4)throw Error('本轮最多调用豆包搜索 4 次');
    const scope='role:'+role.id,token=this.bridge.tasks?.token(scope);
    const work=(async()=>{
      const progress=action=>{if(this.bridge.tasks?.get(scope)?.runId===lease.runId&&!lease.signal.aborted)this.bridge.tasks.update(scope,token,action?'tool':'model',{action});};
      let status='failed';
      try{
        progress('web_search');
        const result=await this.bridge.search.search(request,lease.signal);
        const current=this.roles.get(role.id);
        lease.signal.throwIfAborted();
        if(!searchEnabled(current,this.bridge)||current.status!=='active'||current.session!==role.session||this.active.get(role.session)!==lease)throw Error('本轮角色搜索授权已结束');
        status='completed';return result;
      }finally{
        this.roles.store.db.prepare('INSERT INTO role_tool_calls(role_id,run_id,action,status,at,detail) VALUES(?,?,?,?,?,?)').run(role.id,lease.runId,'web_search',status,Date.now(),'{"provider":"doubao"}');
        if(this.bridge.tasks?.get(scope)?.action==='web_search')progress();
      }
    })();
    lease.searches.set(key,work);return work;
  }
  async call(session,args,name='pond_file'){
    const lease=this.active.get(session);if(!lease||lease.signal.aborted)throw Error('没有正在执行的授权角色任务');
    if(lease.assertAuthority)await lease.assertAuthority();
    if(lease.signal.aborted||this.active.get(session)!==lease)throw Error('角色任务授权已结束');
    const role=this.roles.get(lease.roleId);if(!role||role.session!==session||role.status!=='active')throw Error('角色绑定失效');
    if(name===workTool.name){if(!this.bridge.collaboration)throw Error('编程协作未配置');return this.bridge.collaboration.call(role,lease,args);}
    if(name==='pond_search')return this.search(role,lease,args);
    if(name===vpsTool.name)return this.checkVps(role,lease,args??{});
    if(name===adminTool.name){
      if(!vpsAdminEnabled(role,this.bridge)||!lease.requester||!this.roles.authorized(lease.requester))throw Error('此任务没有 VPS 运维方案权限');
      if(hostEnabled(role,this.bridge)&&role.permissions?.execute){
        return {...await this.bridge.vpsAdmin.runDirect(lease.requester,lease.runId,args,lease.signal),executed:true};
      }
      return this.bridge.vpsAdmin.create(lease.requester,lease.runId,args);
    }
    if(!['pond_file','pond_image'].includes(name))throw Error('未知角色工具');
    const image=name==='pond_image';
    const p=permissions(role.permissions),action=image?'image_generate':args?.action,needed=image?'write':['list','read','deliver'].includes(action)?'read':['write','edit','import_attachment','import_artifact'].includes(action)?'write':['run','process'].includes(action)?'execute':null;
    if(action==='printers'||action==='print')return this.printCall(role,lease,args);
    if(action==='tts'){
      const request=speechRequest(args),key=JSON.stringify(request);
      lease.speechJobs??=new Map();
      if(lease.speechJobs.has(key))return lease.speechJobs.get(key);
      // Limit each role turn to the same number of clips it can deliver.
      if(lease.speechJobs.size>=3)throw new SpeechError('TTS_TURN_LIMIT','本轮最多生成 3 段语音。',{status:409});
      const work=this.speak(role,lease.runId,request,{requester:lease.requester,signal:lease.signal,recipients:lease.deliveryRecipients});
      lease.speechJobs.set(key,work);
      try{return await work;}catch(error){if(error.code!=='AUDIO_DELIVERY_FAILED')lease.speechJobs.delete(key);throw error;}
    }
    if(!needed||!p[needed]||image&&!imageEnabled(role,this.bridge))throw Error('未开启此工具权限，请在网页角色管理中设置');
    const local=this.bridge.hostAdmin;
    const isHost=hostEnabled(role,this.bridge)&&Boolean(lease.requester&&this.roles.authorized(lease.requester));
    if(['run','process'].includes(action)&&role.executionMode==='host'){
      if(!isHost)throw Error('当前任务未授权使用主机模式');
      const result=action==='run'?await local.jobs.run(role,'pondbridge-owner',lease.runId,args,lease.signal,local.workspaceFor(role,true)):await local.jobs.process(role.id,'pondbridge-owner',args);
      this.roles.store.db.prepare('INSERT INTO role_tool_calls(role_id,run_id,action,status,at,detail) VALUES(?,?,?,?,?,?)').run(role.id,lease.runId,'host_'+action,result.status,Date.now(),JSON.stringify({jobId:result.jobId,asRoot:result.asRoot}));
      return result;
    }
    if(action==='process')throw Error('后台进程管理仅在主机模式可用');
    if(action==='run'&&(args.asRoot||args.background||args.cwd))throw Error('管理员命令、后台任务与本机 cwd 仅在主机模式可用，请 /mode host 后执行');
    if(args.source==='host'||typeof args.path==='string'&&path.isAbsolute(args.path)){
      if(!isHost||!['list','read','write','edit'].includes(action))throw Error('当前模式或文件路径无法直接读取本机工作目录');
      lease.signal.throwIfAborted();return this.hostFile(local.workspaceFor(role,true),args);
    }
    const request=image?imageRequest(args):null;
    const requestKey=image?JSON.stringify([role.imageProvider,request]):null;
    if(image&&lease.imageRequest){
      if(lease.imageRequest.key===requestKey&&lease.imageRequest.result)return lease.imageRequest.result;
      throw Error('本轮已发起一次生图，请在新消息中继续修改');
    }
    if(this.busy.has(role.id))throw Error('另一个文件操作正在执行，请稍后重试');this.busy.add(role.id);
    const scope='role:'+role.id,taskToken=this.bridge.tasks?.token(scope);if(this.bridge.tasks?.get(scope)?.runId===lease.runId)this.bridge.tasks.update(scope,taskToken,'tool',{action});
    let status='failed',detail='';
    try{
      const root=this.root(role);let result;
      if(args.source&&args.source!=='workspace'&&!['read','list'].includes(action))throw Error('参考模板只允许读取');
      if(args.source==='templates'&&!this.templates)throw Error('参考模板目录尚未配置');
      const source=args.source==='templates'?this.templates:args.source==='host'?local.workspaceFor(role,true):root;
      if(image){
        lease.imageRequest={key:requestKey};
        const bytes=await this.bridge.images.generate(role.imageProvider,request,lease.signal);
        const size=pngSize(bytes),current=this.roles.get(role.id);
        if(lease.signal.aborted||!imageEnabled(current,this.bridge)||current.status!=='active'||current.session!==session||current.imageProvider!==role.imageProvider)throw Error('角色生图授权已变化，未保存图片');
        const relative='pond-images/'+lease.runId+'-'+randomBytes(6).toString('hex')+'.png';
        const file=this.safe(root,relative,true),fd=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
        try{writeFileSync(fd,bytes);}catch(error){unlinkSync(file);throw error;}finally{closeSync(fd);}
        result={saved:true,path:relative,provider:role.imageProvider,model:imageModel[role.imageProvider],bytes:bytes.length,...size};
        lease.imageRequest.result=result;
      }else if(action==='list'){
        const folder=this.safe(source,args.path||'.');result={files:readdirSync(folder,{withFileTypes:true}).filter(x=>(x.isFile()||x.isDirectory())&&(args.source!=='host'||local.visible(x.name))).slice(0,200).map(x=>({name:x.name,directory:x.isDirectory()}))};
      }else if(action==='read'){
        const file=this.safe(source,args.path),fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);try{const b=Buffer.alloc(60001),n=(await import('node:fs')).readSync(fd,b,0,b.length,0);result={path:args.path,content:b.subarray(0,Math.min(n,60000)).toString('utf8'),truncated:n>60000};}finally{closeSync(fd);}
      }else if(action==='deliver'){
        if(!this.bridge.artifacts)throw Error('文件交付尚未配置');
        result=await this.bridge.artifacts.publish(role,lease.runId,args.path,{recipients:lease.deliveryRecipients,signal:lease.signal});
      }else if(action==='write'||action==='edit'){
        const file=this.safe(root,args.path,true);let content=args.content;
        if(action==='edit'){const old=readFileSync(file,'utf8');if(typeof args.oldText!=='string'||!args.oldText||typeof args.newText!=='string'||old.split(args.oldText).length!==2)throw Error('oldText 必须在原文件中恰好匹配一次');content=old.replace(args.oldText,()=>args.newText);}
        if(typeof content!=='string'||Buffer.byteLength(content)>limit)throw Error('文件内容应为文本且不超过 512 KB');
        const fd=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|constants.O_NOFOLLOW,0o600);try{writeFileSync(fd,content);}finally{closeSync(fd);}result={saved:true,path:args.path,bytes:Buffer.byteLength(content)};
      }else if(action==='import_artifact'){
        const got=await this.bridge.artifacts?.import(role,args.artifactId,lease.signal);if(!got)throw Error('MindPond 文件通道未配置');
        const current=this.roles.get(role.id);if(lease.signal.aborted||!current?.permissions?.write||current.status!=='active'||current.session!==session)throw Error('角色写入授权已变化，未导入文件');
        const file=this.safe(root,args.path,true),fd=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|constants.O_NOFOLLOW,0o600);try{writeFileSync(fd,got.data);}finally{closeSync(fd);}result={saved:true,path:args.path,artifactId:got.artifact.artifactId,sha256:got.artifact.sha256,bytes:got.data.length};
      }else if(action==='import_attachment'){
        const attachment=this.bridge.attachments?.accessible('role:'+role.id,args.attachmentId);if(!attachment||attachment.status==='failed')throw Error('角色没有这个有效附件');
        const file=this.safe(root,args.path,true),fd=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_TRUNC|constants.O_NOFOLLOW,0o600);try{writeFileSync(fd,readFileSync(attachment.path));}finally{closeSync(fd);}result={saved:true,path:args.path,sha256:attachment.sha256};
      }else{
        if(typeof args.command!=='string'||!args.command.trim()||args.command.length>20000)throw Error('命令为空或过长');
        result=await this.runner(root,args.command,lease.signal);
      }
      if(lease.signal.aborted)throw Error('角色任务已停止');status='completed';detail=JSON.stringify({path:result.path??args.path,exitCode:result.exitCode,provider:result.provider});return result;
    }catch(e){detail=e.message;throw e;}finally{this.busy.delete(role.id);if(this.bridge.tasks?.get(scope)?.runId===lease.runId&&!lease.signal.aborted)this.bridge.tasks.update(scope,taskToken,'model');this.roles.store.db.prepare('INSERT INTO role_tool_calls(role_id,run_id,action,status,at,detail) VALUES(?,?,?,?,?,?)').run(role.id,lease.runId,action,status,Date.now(),detail.slice(0,1000));}
  }
  async listen(){
    this.server=http.createServer(async(req,res)=>{
      if(req.url?.startsWith('/mcp/')){
        const roleId=[...this.mcpTokens].find(([,token])=>token===req.url.slice(5))?.[0];
        if(!roleId){res.writeHead(403).end();return;}
        if(req.method==='GET'){res.writeHead(405).end();return;}
        try{let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>700000)throw Error('工具请求过长');}const body=JSON.parse(raw);this.onProtocol?.(body.method);let result;
          if(body.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'pondbridge-role-files',version:'1.0.0'}};
          else if(body.method==='tools/list'){const role=this.roles.get(roleId);result={tools:[{name:'pond_file',description:toolDescription,inputSchema:toolSchema},...(imageEnabled(role,this.bridge)?[imageTool]:[]),...(searchEnabled(role,this.bridge)?[searchTool]:[]),...(vpsEnabled(role,this.bridge)?[vpsTool]:[]),...(vpsAdminEnabled(role,this.bridge)?[adminTool]:[]),...(this.bridge.collaboration?.enabled(role)?[workTool]:[])]};}
          else if(body.method==='tools/call'){
            try{if(!['pond_file','pond_image','pond_search',vpsTool.name,adminTool.name,workTool.name].includes(body.params?.name))throw Error('未知角色工具');const session=[...this.active].find(([,lease])=>lease.roleId===roleId&&!lease.signal.aborted)?.[0];if(!session)throw Error('没有正在执行的授权角色任务');const output=await this.call(session,body.params.arguments,body.params.name);result={content:[{type:'text',text:JSON.stringify(output)}]};}
            catch(e){const payload=e instanceof PrintError||e instanceof SpeechError?e.response():null;result={isError:true,content:[{type:'text',text:payload?JSON.stringify(payload):e.message}],...(payload?{structuredContent:payload}:{})};}
          }
          else if(body.id===undefined){res.writeHead(202).end();return;}else throw Error('不支持的工具协议');
          res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:body.id,result}));
        }catch{res.writeHead(400).end();}return;
      }
      const token=Buffer.from(req.headers.authorization?.replace(/^Bearer /,'')||'');
      if(req.method!=='POST'||req.url!=='/call'||token.length!==this.token.length||!timingSafeEqual(token,Buffer.from(this.token))){res.writeHead(403).end();return;}
      try{let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>700000)throw Error('工具请求过长');}const body=JSON.parse(raw);const result=await this.call(body.session,body.arguments,body.tool);res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result));}
      catch(e){const structured=e instanceof PrintError||e instanceof SpeechError;res.writeHead(structured?e.status:400,{'Content-Type':'application/json'}).end(JSON.stringify(structured?e.response():{error:e.message}));}
    });await new Promise(r=>this.server.listen(0,'127.0.0.1',r));return {url:'http://127.0.0.1:'+this.server.address().port+'/call',token:this.token};
  }
  close(){this.active.clear();this.server?.closeAllConnections();this.server?.close();}
}

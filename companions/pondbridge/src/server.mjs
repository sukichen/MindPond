import http from 'node:http';
import {readFileSync,createReadStream,statSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import path from 'node:path';
import {timeline} from './timeline.mjs';
import {MAX_WEB_BODY} from './attachments.mjs';
export function createServer({bridge,store,root,qq,heartbeatMs=15000}) {
  return http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const host=req.headers.host||'';
    if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)){res.writeHead(403).end();return;}
    if(req.headers.origin&&req.headers.origin!==`http://${host}`){res.writeHead(403).end();return;}
    if(req.method==='POST'&&req.headers['content-type']?.split(';')[0]!=='application/json'){res.writeHead(415).end();return;}
    if(req.url==='/mcp/work'&&bridge.collaborationMcp)return bridge.collaborationMcp.handle(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500).end();else res.end();});
    let cookie=/(?:^|;\s*)pondbridge=([a-f0-9]{48})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
    if(!cookie){cookie=randomBytes(24).toString('hex');res.setHeader('Set-Cookie',`pondbridge=${cookie}; HttpOnly; SameSite=Strict; Path=/`);}
    const conversation='web:'+cookie;
    const json=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(value));};
    const url=new URL(req.url,`http://${host}`);
    try{
      if(req.method==='GET'&&url.pathname==='/api/timeline')return json(await timeline(bridge,conversation,(url.searchParams.get('cursor')||'').slice(0,64),{delta:url.searchParams.get('delta')==='1'}));
      if(req.method==='GET'&&url.pathname==='/api/state'){
        const role=bridge.roles?.selected(conversation),current=role?'role:'+role.id:conversation;
        const includeHistory=url.searchParams.get('history')!=='0',state=bridge.state(current,{includeLatest:includeHistory});
        if(!includeHistory)delete state.latest;
        return json({...state,dependencies:bridge.dependencies?.snapshot(),butlerExecution:bridge.roles?.authorized(conversation)?bridge.hostAdmin?.butlerProfile():undefined,role:role?bridge.roles.public(role):null,roles:bridge.roles?.authorized(conversation)?bridge.roles.list(conversation):[],qq:qq?.state||'off',...(includeHistory?{outputs:role&&bridge.artifacts?bridge.artifacts.recent(role.id):[],history:store.history(current).map(run=>({...run,memory:bridge.memories?.summary(run.id),files:bridge.artifacts?.forRun(run.id)||[],...(bridge.attachments?{attachments:bridge.attachments.history(current,run.id)}:{})}))}:{})});
      }
      const artifact=/^\/api\/artifacts\/(A[a-f0-9]{32})\/download$/.exec(url.pathname);
      if(req.method==='GET'&&artifact){
        if(!bridge.artifacts)return json({error:'文件交付未配置'},503);
        const file=bridge.artifacts.accessible(conversation,artifact[1]),data=await bridge.artifacts.bytes(file.id);
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':data.length,'Content-Disposition':`attachment; filename="file"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))}`});res.end(data);return;
      }
      const audio=/^\/api\/artifacts\/(A[a-f0-9]{32})\/audio$/.exec(url.pathname);
      if(['GET','HEAD'].includes(req.method)&&audio){
        if(!bridge.artifacts)return json({error:'文件交付未配置'},503);
        const file=bridge.artifacts.accessible(conversation,audio[1]);
        if(file.mime!=='audio/mpeg')return json({error:'音频文件不存在'},404);
        const headers={'Content-Type':'audio/mpeg','Accept-Ranges':'bytes','Content-Length':file.size};
        if(!req.headers.range){
          const data=req.method==='HEAD'?undefined:await bridge.artifacts.bytes(file.id);
          res.writeHead(200,headers);res.end(data);return;
        }
        const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range),suffix=range&&!range[1];
        const left=range?(suffix?Math.max(0,file.size-Number(range[2])):Number(range[1])):NaN;
        const right=range&&!suffix&&range[2]?Math.min(Number(range[2]),file.size-1):file.size-1;
        if(!Number.isSafeInteger(left)||!Number.isSafeInteger(right)||left>right||left>=file.size){res.writeHead(416,{'Content-Range':`bytes */${file.size}`});res.end();return;}
        const data=req.method==='HEAD'?undefined:(await bridge.artifacts.bytes(file.id)).subarray(left,right+1);
        res.writeHead(206,{...headers,'Content-Length':right-left+1,'Content-Range':`bytes ${left}-${right}/${file.size}`});res.end(data);return;
      }
      if(req.method==='GET'&&url.pathname==='/api/attachments'){
        if(!bridge.attachments)return json({error:'附件服务未配置'},503);
        return json(bridge.attachments.list(conversation,Number(url.searchParams.get('page')||1)));
      }
      const preview=/^\/api\/attachments\/(F[a-f0-9]{24})\/preview$/.exec(url.pathname);
      if(req.method==='GET'&&preview){
        if(!bridge.attachments)return json({error:'附件服务未配置'},503);
        const file=bridge.attachments.accessible(conversation,preview[1]),image=file.kind==='image'&&file.status==='ready'?file.images?.[0]:null;
        if(!image)return json({error:'没有可显示的图片预览'},404);
        const size=statSync(image.path).size;res.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':size,'Content-Disposition':'inline'});
        const stream=createReadStream(image.path);stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);return;
      }
      const download=/^\/api\/attachments\/(F[a-f0-9]{24})\/download$/.exec(url.pathname);
      if(req.method==='GET'&&download){
        if(!bridge.attachments)return json({error:'附件服务未配置'},503);
        const file=bridge.attachments.accessible(conversation,download[1]);
        if(file.status==='failed')return json({error:'附件未接收成功'},404);
        let size;try{size=statSync(file.path).size;}catch{return json({error:'原件不存在，不能确认可下载'},404);}
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':size,'Content-Disposition':`attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))}`});
        const stream=createReadStream(file.path);stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);return;
      }
      if(url.pathname==='/api/settings/collaboration-connections'){
        if(!bridge.collaborationMcp)return json({error:'Office 派工连接未配置'},503);
        bridge.roles.require(conversation);
        if(req.method==='GET')return json({roles:await bridge.collaborationMcp.choices(conversation),connections:bridge.collaborationMcp.list(conversation)});
        if(req.method==='POST'){
          let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>4096)return json({error:'请求过长'},413);}
          const {action,...input}=JSON.parse(raw);
          if(action==='issue')return json(await bridge.collaborationMcp.issue(conversation,input));
          if(action==='revoke')return json(bridge.collaborationMcp.revoke(conversation,input));
          return json({error:'action 必须为 issue/revoke'},400);
        }
        return json({error:'not_found'},404);
      }
      if(url.pathname==='/api/settings/office-runner'){
        const runner=bridge.officeTaskRunner;
        if(!runner)return json({error:'Office 接单服务未配置'},503);
        bridge.roles.require(conversation);
        if(req.method==='GET')return json(runner.view(conversation));
        if(req.method==='POST'){
          let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>8192)return json({error:'请求过长'},413);}
          const input=JSON.parse(raw);
          return json(input.action?await runner.action(conversation,input):runner.configure(conversation,input));
        }
        return json({error:'not_found'},404);
      }
      if(url.pathname==='/api/settings/collaboration'){
        if(!bridge.collaboration)return json({error:'编程协作试验未配置'},503);
        bridge.roles.require(conversation);
        if(req.method==='GET')return json({...bridge.collaboration.settings(),jobs:bridge.collaboration.recent(conversation)});
        if(req.method==='POST'){
          let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>4096)return json({error:'请求过长'},413);}
          return json(bridge.collaboration.configure(conversation,JSON.parse(raw)));
        }
        return json({error:'not_found'},404);
      }
      if(url.pathname==='/api/settings/butler-execution'){
        if(!bridge.hostAdmin)return json({error:'主机执行服务未配置'},503);
        bridge.roles.require(conversation);
        if(req.method==='GET')return json(bridge.hostAdmin.butlerProfile());
        if(req.method==='POST'){
          let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>4096)return json({error:'请求过长'},413);}
          return json(bridge.hostAdmin.configureButler(conversation,JSON.parse(raw)));
        }
        return json({error:'not_found'},404);
      }
      if(url.pathname==='/api/health'){
        bridge.roles?.require(conversation);
        return json({pondbridge:'online',qq:qq?.state||'off',mindpond:await bridge.dependencies?.check()});
      }
      if(url.pathname==='/api/settings/default-provider'){
        if(!bridge.settings)return json({error:'默认模型服务设置暂不可用'},503);
        bridge.settings.require(conversation);
        if(req.method==='GET')return json(bridge.settings.get());
        if(req.method==='POST'){
          let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>12000)return json({error:'请求过长'},413);chunks.push(chunk);}
          return json(bridge.settings.save(conversation,JSON.parse(Buffer.concat(chunks).toString('utf8'))));
        }
        return json({error:'not_found'},404);
      }
      if(url.pathname.startsWith('/api/memory/')){
        const manager=bridge.memories;if(!manager)return json({error:'记忆管理暂不可用'},503);
        if(req.method==='GET'){
          const roleId=url.searchParams.get('roleId')||undefined;
          if(url.pathname==='/api/memory/list')return json(await manager.list(conversation,{roleId,query:url.searchParams.get('q')||'',offset:Number(url.searchParams.get('offset')||0)}));
          if(url.pathname==='/api/memory/get')return json(await manager.get(conversation,{roleId,id:url.searchParams.get('id')}));
          if(url.pathname==='/api/memory/suggestions')return json({suggestions:manager.suggestions(conversation,roleId)});
          if(url.pathname==='/api/memory/receipt')return json(await manager.explain(conversation,url.searchParams.get('runId')));
        }
        if(req.method==='POST'){
          let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>450000)return json({error:'请求过长'},413);chunks.push(chunk);}
          const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(bridge.settings?.restarting)throw Error('服务正在重新连接，请稍后保存');
          bridge.configuring=(bridge.configuring||0)+1;try{
            if(url.pathname==='/api/memory/change')return json(await manager.change(conversation,body));
            if(url.pathname==='/api/memory/inherit')return json(await manager.inherit(conversation,body));
            if(url.pathname==='/api/memory/review')return json(await manager.review(conversation,body));
          }finally{bridge.configuring--;}
        }
        return json({error:'not_found'},404);
      }
      if(url.pathname.startsWith('/api/roles')){
        if(!bridge.roles)return json({error:'角色服务未配置'},503);
        bridge.roles.require(conversation);
        if(req.method==='GET'&&url.pathname==='/api/roles')return json({roles:bridge.roles.list(conversation)});
        if(req.method==='GET'&&url.pathname==='/api/roles/models'){const name=url.searchParams.get('engine'),id=url.searchParams.get('id'),engine=bridge.engines[name];if(!engine)throw new Error('引擎不存在');const role=id?bridge.roles.resolve(id):null;const bound=role&&store.binding('role:'+role.id,name);return json({models:await bridge.roles.models(name,id),defaultModel:(role?bridge.roles.adapter({...role,engine:name}):engine).model||'',previousModel:bound?.model||'',previousSession:Boolean(bound?.session)});}
        if(req.method==='GET'&&url.pathname==='/api/roles/memories')return json(await bridge.roles.search(conversation,url.searchParams.get('q')));
        if(req.method==='GET'&&url.pathname==='/api/roles/files')return json(bridge.roleTools.list(bridge.roles.resolve(url.searchParams.get('id')),url.searchParams.get('path')||'.'));
        if(req.method==='GET'&&url.pathname==='/api/roles/file'){
          const file=bridge.roleTools.openDownload(bridge.roles.resolve(url.searchParams.get('id')),url.searchParams.get('path'));
          res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':file.size,'Content-Disposition':`attachment; filename="role-file"; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))}`});
          const stream=createReadStream(null,{fd:file.fd,autoClose:true});stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);return;
        }
        if(req.method==='POST'){
          let raw='',size=0;for await(const part of req){size+=part.length;if(size>100000)return json({error:'请求过长'},413);raw+=part;}
          const body=JSON.parse(raw);
          if(bridge.settings?.restarting)throw Error('正在重新连接默认模型服务，请稍后保存');
          bridge.configuring=(bridge.configuring||0)+1;try{
          if(url.pathname==='/api/roles')return json({role:await bridge.roles.create(conversation,body,body.inputId)});
          if(url.pathname==='/api/roles/select')return json({role:bridge.roles.select(conversation,body.id)});
          if(url.pathname==='/api/roles/action')return json({role:await bridge.roles.action(conversation,body.id,body.action)});
          if(url.pathname==='/api/roles/permissions')return json({role:bridge.roles.configurePermissions(conversation,body.id,body.permissions,body.expectedRevision,body.imageProvider,body.searchEnabled,body.executionMode,body.printEnabled)});
          if(url.pathname==='/api/roles/provider')return json({role:await bridge.roles.configureProvider(conversation,body.id,body.settings,body.expectedRevision)});
          if(url.pathname==='/api/roles/engine')return json(await bridge.roles.configureEngine(conversation,body.id,body.engine,body.model,body.expectedRevision));
          if(url.pathname==='/api/roles/engine/recover')return json(await bridge.roles.recoverEngine(conversation,body.id));
          if(url.pathname==='/api/roles/model')return json({role:await bridge.roles.configureModel(conversation,body.id,body.model,body.expectedRevision)});
          }finally{bridge.configuring--;}
        }
        return json({error:'not_found'},404);
      }
      if(req.method==='POST'&&url.pathname==='/api/chat'){
        const limit=bridge.attachments?.authorized(conversation)?MAX_WEB_BODY:100000;
        if(Number(req.headers['content-length'])>limit)return json({error:'附件消息过大，请分批发送'},413);
        let bytes=0;const chunks=[];
        for await(const chunk of req){bytes+=chunk.length;if(bytes>limit)return json({error:'附件消息过大，请分批发送'},413);chunks.push(chunk);}
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),receivedAt=Date.now();
        if(typeof body.text!=='string'||body.text.length>20000||typeof body.inputId!=='string'||!body.inputId||body.inputId.length>100)return json({error:'请输入不超过 20000 字符的文字和有效的消息编号'},400);
        if(body.images!==undefined&&body.files!==undefined)return json({error:'图片和附件不能重复提交'},400);
        for(const key of ['images','files'])if(body[key]!==undefined&&(!Array.isArray(body[key])||body[key].length>4))return json({error:'一次最多发送 4 个附件'},400);
        const uploads=body.files||body.images||[];
        if(uploads.length&&body.text.trim().startsWith('/'))return json({error:'附件请配普通文字问题发送；命令请单独发送'},400);
        res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','X-Accel-Buffering':'no'});
        // Browser disconnect does not cancel an accepted turn. /stop is explicit.
        const emit=e=>{if(!res.destroyed)res.write(JSON.stringify(e)+'\n');};
        // Long file/script tasks may produce no text for minutes. Keep the
        // authenticated proxy's idle timer alive without creating model text.
        const heartbeat=setInterval(()=>emit({type:'heartbeat'}),heartbeatMs);heartbeat.unref();
        res.once('close',()=>clearInterval(heartbeat));
        try{
          let files=[];
          if(uploads.length){
            if(!bridge.attachments)throw Error('附件接收尚未配置');
            emit({type:'upload',text:'正在保存和读取附件…'});
            const received=await bridge.attachments.collectWeb({conversation,id:body.inputId,...(body.files?{files:body.files}:{images:body.images}),target:body.target,onProgress:progress=>emit({type:'upload',text:`正在读取附件 ${progress.index}/${progress.total}：${progress.name}…`})});files=received.files;
            emit({type:'attachments',files:files.map(file=>bridge.attachments.public(file)),receipt:received.receipt});
            if(received.cancelled)throw Error(`已停止${body.files?'附件':'图片'}处理；已保存的原件保留，未启动模型`);
            if(bridge.attachments.target(conversation).fingerprint!==received.target.fingerprint)throw Error('接收期间角色、引擎或会话发生变化；附件保留在原角色，请切回后从附件列表继续询问');
            if(!bridge.attachments.usable(files).length)throw Error('原件接收情况见记录；本次没有可读取的附件，未启动模型');
          }
          await bridge.handle({conversation,text:body.text.trim()||(files.length?`请查看这次实际收到的${body.files?'附件':'图片'}，简要概括内容，并说明未读取的范围。`:''),inputId:body.inputId,emit,attachments:files,receivedAt});
        }catch(e){emit({type:'error',text:e.message});}
        finally{clearInterval(heartbeat);}
        res.end();return;
      }
      const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css','/markdown.js':'markdown.js','/chat-stream.js':'chat-stream.js','/settings.js':'settings.js','/timeline.js':'timeline.js','/memory.js':'memory.js','/vendor/marked.js':'vendor/marked.js'};
      if(req.method==='GET'&&files[url.pathname]){
        const type=url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.css')?'text/css':'text/html';
        res.writeHead(200,{'Content-Type':`${type}; charset=utf-8`}).end(readFileSync(path.join(root,'public',files[url.pathname])));return;
      }
      json({error:'not_found'},404);
    }catch(e){if(!res.headersSent)json({...(e.code==='MINDPOND_UNAVAILABLE'?{code:e.code,retryable:true}:{}),error:e instanceof SyntaxError?'无效 JSON':(url.pathname.startsWith('/api/roles')||url.pathname.startsWith('/api/attachments')||url.pathname.startsWith('/api/artifacts')||url.pathname.startsWith('/api/settings')||url.pathname.startsWith('/api/memory'))?e.message:'请求失败'},e.code==='MINDPOND_UNAVAILABLE'?503:400);else res.end();}
  });
}

import http from 'node:http';
import https from 'node:https';
import {readFileSync} from 'node:fs';
import {createHash,timingSafeEqual} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const hop=new Set(['connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade']);
const equal=(a,b)=>typeof a==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const transport=u=>u.protocol==='https:'?https:http;
const cookieValue=(header,name)=>(header||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1);
const cleanHeaders=headers=>Object.fromEntries(Object.entries(headers).filter(([k])=>!hop.has(k.toLowerCase())&&!String(headers.connection||'').toLowerCase().split(',').map(x=>x.trim()).includes(k.toLowerCase())));
const destination=value=>typeof value==='string'&&/^\/(?:pondbridge(?:\/[^\r\n]*)?)?$/.test(value)?value:'/';
const htmlEscape=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');

// Reuse the existing owner's access contract; never print passwords or cookies.
export function loadAccess(env=process.env){
  if(!env.RPBOT_GATE_CONFIG)throw Error('Set RPBOT_GATE_CONFIG to the private access configuration file.');
  const config=JSON.parse(readFileSync(env.RPBOT_GATE_CONFIG,'utf8'));
  const expected=createHash('sha256').update(config.salt+':'+config.password).digest('hex');
  let key='';if(env.RPBOT_SECRET_DIR)key=readFileSync(path.join(env.RPBOT_SECRET_DIR,'api-key'),'utf8').trim();
  const cookieName=config.cookie_name||'rp_auth';
  return {cookieName,cookie:expected,verify:req=>equal(cookieValue(req.headers.cookie,cookieName),expected)||Boolean(key&&equal(req.headers['x-api-key'],key)),login:pw=>equal(pw,config.password)};
}

export function createEntrance({access,publicOrigin='http://127.0.0.1:8878',rpbot='http://127.0.0.1:3000',pondbridge='http://127.0.0.1:3217'}){
  const publicURL=new URL(publicOrigin),attempts=new Map();
  const hostAllowed=req=>req.headers.host===publicURL.host||/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(req.headers.host||'');
  const originAllowed=req=>{
    // A link opened from QQ/ChatGPT is a normal top-level navigation. Keep
    // blocking cross-site forms/fetches while allowing people to open the site.
    if(req.headers['sec-fetch-site']==='cross-site'&&!(req.headers['sec-fetch-mode']==='navigate'&&['GET','HEAD'].includes(req.method)))return false;
    if(!req.headers.origin)return true;
    return req.headers.origin===publicURL.origin||req.headers.origin===`http://${req.headers.host}`;
  };
  const fail=(res,status,text)=>{if(res.headersSent){res.destroy();return;}res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(text);};
  const sendLogin=(req,res,next,error=false)=>{
    const body=Buffer.from(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>rpbot 工作台 · 访问验证</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#eef4f8;color:#233b36;font:16px/1.6 system-ui}main{width:min(320px,80vw);background:white;padding:32px;border-radius:16px;box-shadow:0 8px 30px #233b3618}h1{font-size:23px;margin:0}p{color:#678;font-size:14px}input,button{box-sizing:border-box;width:100%;padding:12px;font:inherit;border-radius:10px}input{border:1px solid #cddbe4}button{margin-top:14px;border:0;background:#3c725c;color:white;cursor:pointer}.error{color:#a24532}</style></head><body><main><h1>${next.startsWith('/pondbridge')?'Pondbridge':'rpbot 工作台'}</h1><p>使用现有工作台访问密码登录。</p><form method="POST" action="/__auth"><input type="hidden" name="next" value="${htmlEscape(destination(next))}"><input type="password" name="pw" placeholder="访问密码" autocomplete="current-password" required autofocus><button>进入${next.startsWith('/pondbridge')?' Pondbridge':'工作台'}</button>${error?'<p class="error">密码不正确，请重试。</p>':''}</form></main></body></html>`);
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':body.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});res.end(req.method==='HEAD'?undefined:body);
  };
  const route=req=>{
    const url=new URL(req.url,'http://local'),isPond=url.pathname==='/pondbridge'||url.pathname.startsWith('/pondbridge/');
    const target=new URL(isPond?pondbridge:rpbot);
    return {isPond,target,requestPath:(isPond?url.pathname.slice('/pondbridge'.length)||'/':url.pathname)+url.search};
  };
  const headersFor=(req,target,isPond)=>{
    const headers=cleanHeaders(req.headers);
    if(isPond){
      headers.host=target.host;
      if(headers.origin)headers.origin=target.origin;
      delete headers['x-api-key'];
      const browser=cookieValue(headers.cookie,'pondbridge');headers.cookie=browser?'pondbridge='+browser:'';
    }
    return headers;
  };
  const server=http.createServer(async(req,res)=>{
    if(!hostAllowed(req))return fail(res,403,'访问域名不匹配');
    let url;try{url=new URL(req.url,'http://local');}catch{return fail(res,400,'无效路径');}
    if(!originAllowed(req))return fail(res,403,'请求来源不匹配');
    if(url.pathname==='/__auth'&&req.method==='POST'){
      const ip=req.headers['cf-connecting-ip']||req.socket.remoteAddress;
      const previous=attempts.get(ip),now=Date.now();
      if(previous&&now-previous.at<900000&&previous.count>=10)return fail(res,429,'尝试过多，请稍后重试');
      let raw='',bytes=0;
      try{for await(const chunk of req){bytes+=chunk.length;if(bytes>4096)return fail(res,413,'请求过长');raw+=chunk;}}catch{return fail(res,400,'请求中断');}
      const form=new URLSearchParams(raw),next=destination(form.get('next'));
      if(!access.login(form.get('pw')||'')){
        attempts.set(ip,{at:previous&&now-previous.at<900000?previous.at:now,count:previous&&now-previous.at<900000?previous.count+1:1});
        if(attempts.size>1000)attempts.delete(attempts.keys().next().value);
        return sendLogin(req,res,next,true);
      }
      attempts.delete(ip);
      const secure=req.headers.host===publicURL.host;
      res.writeHead(303,{'Location':next,'Cache-Control':'no-store','Set-Cookie':`${access.cookieName}=${access.cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure?'; Secure':''}`});return res.end();
    }
    // The MCP endpoint has its own per-role, revocable credential. Do not give
    // that credential access to the website or any other Pondbridge API.
    const workMcp=url.pathname==='/pondbridge/mcp/work'&&!url.search&&['POST','GET','DELETE'].includes(req.method)&&/^Bearer [a-f0-9]{64}$/.test(req.headers.authorization||'');
    if(!access.verify(req)&&!workMcp){
      if(['GET','HEAD'].includes(req.method)&&['/','/pondbridge','/pondbridge/'].includes(url.pathname))return sendLogin(req,res,url.pathname==='/'?destination(url.searchParams.get('next')):'/pondbridge/');
      return fail(res,401,'请先登录 rpbot 工作台');
    }
    if(url.pathname==='/pondbridge'){
      res.writeHead(308,{'Location':'/pondbridge/'+url.search,'Cache-Control':'no-store'});return res.end();
    }
    const {target,isPond,requestPath}=route(req);
    const upstream=transport(target).request(target,{method:req.method,path:requestPath,headers:headersFor(req,target,isPond)},reply=>{
      const headers=cleanHeaders(reply.headers);headers['cache-control']='no-store';
      if(isPond&&headers['set-cookie'])headers['set-cookie']=headers['set-cookie'].map(cookie=>cookie.replace(/Path=\//i,'Path=/pondbridge/')+(req.headers.host===publicURL.host&&!/;\s*Secure(?:;|$)/i.test(cookie)?'; Secure':''));
      res.writeHead(reply.statusCode||502,headers);reply.pipe(res);
      reply.on('error',()=>res.destroy());
    });
    upstream.setTimeout(120000,()=>upstream.destroy());
    upstream.on('error',()=>fail(res,502,'上游服务暂时不可用'));
    res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});
    req.pipe(upstream);
  });
  server.on('upgrade',(req,socket,head)=>{
    if(!hostAllowed(req)||!originAllowed(req)||!access.verify(req)||!req.url.startsWith('/socket.io/'))return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    const target=new URL(rpbot),headers=headersFor(req,target,false);headers.connection='Upgrade';headers.upgrade=req.headers.upgrade;
    const upstream=transport(target).request(target,{method:req.method,path:req.url,headers});
    upstream.on('upgrade',(reply,remote,remoteHead)=>{
      let response=`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}\r\n`;
      for(let i=0;i<reply.rawHeaders.length;i+=2)response+=`${reply.rawHeaders[i]}: ${reply.rawHeaders[i+1]}\r\n`;
      socket.write(response+'\r\n');if(remoteHead.length)socket.write(remoteHead);if(head.length)remote.write(head);
      socket.pipe(remote).pipe(socket);socket.on('error',()=>remote.destroy());remote.on('error',()=>socket.destroy());socket.on('close',()=>remote.destroy());remote.on('close',()=>socket.destroy());
    });
    upstream.on('response',reply=>{reply.resume();socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');});
    upstream.on('error',()=>socket.destroy());upstream.end();
  });
  return server;
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const access=loadAccess();
  const server=createEntrance({access,publicOrigin:process.env.PONDBRIDGE_PUBLIC_ORIGIN,rpbot:process.env.RPBOT_UI_UPSTREAM,pondbridge:process.env.PONDBRIDGE_UPSTREAM});
  server.listen(Number(process.env.RPBOT_GATE_PORT||8878),'127.0.0.1',()=>console.log('Authenticated rpbot + Pondbridge entrance ready.'));
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),3000).unref();});
}

import https from 'node:https';
import {lookup} from 'node:dns';
import {isIP} from 'node:net';
export function qqURL(value){
  if(typeof value!=='string'||value.length>8192)throw new Error('附件下载地址无效');
  let url;try{url=new URL(value.startsWith('//')?'https:'+value:value);}catch{throw new Error('附件下载地址无效');}
  const host=url.hostname.toLowerCase();
  if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||isIP(host)||!['qq.com','qq.com.cn','qpic.cn','gtimg.com','gtimg.cn'].some(d=>host===d||host.endsWith('.'+d)))throw new Error('附件地址不是受支持的 QQ HTTPS 文件域名');
  return url;
}
export function publicAddress(address){
  if(isIP(address)===4){const a=address.split('.').map(Number);return !(a[0]===0||a[0]===10||a[0]===127||a[0]>=224||a[0]===169&&a[1]===254||a[0]===172&&a[1]>=16&&a[1]<=31||a[0]===192&&(a[1]===168||a[1]===0)||a[0]===100&&a[1]>=64&&a[1]<=127||a[0]===198&&(a[1]===18||a[1]===19));}
  if(isIP(address)===6){const a=address.toLowerCase();return /^2[0-9a-f]{3}:/.test(a)&&!a.startsWith('2001:db8:');}
  return false;
}
function safeLookup(host,options,done){lookup(host,{...options,all:true},(error,addresses)=>{if(error)return done(new Error('QQ 文件域名解析失败'));if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))return done(new Error('QQ 文件域名解析到非公网地址'));if(options.all)done(null,addresses);else done(null,addresses[0].address,addresses[0].family);});}
export async function downloadQQ(value,{maxBytes,signal,onChunk},redirects=0){
  const url=qqURL(value);
  return new Promise((resolve,reject)=>{
    let response;
    const req=https.get(url,{lookup:safeLookup,signal,headers:{'User-Agent':'Pondbridge/0.2','Accept':'*/*'}},res=>{
      response=res;
      if([301,302,303,307,308].includes(res.statusCode)){
        const location=res.headers.location;res.resume();if(redirects>=3||!location)return reject(new Error('附件重定向过多或无效'));
        let next;try{next=qqURL(new URL(location,url).href);}catch(e){reject(e);return;}
        resolve(downloadQQ(next.href,{maxBytes,signal,onChunk},redirects+1));return;
      }
      if(res.statusCode!==200){res.resume();reject(new Error(`QQ 附件下载 HTTP ${res.statusCode}（链接可能已过期）`));return;}
      if(Number(res.headers['content-length'])>maxBytes){res.destroy();reject(new Error('附件超过单文件大小上限'));return;}
      (async()=>{let size=0;for await(const chunk of res){size+=chunk.length;if(size>maxBytes)throw new Error('附件超过单文件大小上限');await onChunk(chunk);}resolve({size,contentType:(res.headers['content-type']||'').split(';')[0]});})().catch(e=>{res.destroy();reject(e);});
    });
    req.on('error',e=>{response?.destroy();reject(e.name==='AbortError'?new Error('QQ 附件下载超时或已停止'):new Error(e.message.startsWith('QQ ')?e.message:'QQ 附件下载连接失败'));});
  });
}

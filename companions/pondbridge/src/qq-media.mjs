import {createHash} from 'node:crypto';
const digest=(data,algorithm)=>createHash(algorithm).update(data).digest('hex');
export class QQRequestError extends Error{
  constructor(status,code){super(`QQ HTTP ${status}${code?' · 错误码 '+code:''}`);this.status=status;this.code=Number(code)||0;}
}
export async function qqPost(base,route,body,token,fetcher=fetch){
  const r=await fetcher(base+'/'+route,{method:'POST',headers:{Authorization:`QQBot ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  let result;try{result=await r.json();}catch{if(r.ok)throw Error('QQ 未返回可确认的接收回执');}
  if(!r.ok)throw new QQRequestError(r.status,result?.code);return result;
}
export async function uploadQQFile({base,token,file,data,fetcher=fetch}){
  const type=['image/png','image/jpeg','image/webp'].includes(file.mime)?1:4;
  const common={file_type:type,file_name:file.name,srv_send_msg:false};
  if(data.length<=5*1024*1024){const r=await qqPost(base,'files',{...common,file_data:data.toString('base64')},token,fetcher);if(!r.file_info)throw Error('QQ 没有返回文件上传回执');return r.file_info;}
  const prepared=await qqPost(base,'upload_prepare',{file_type:type,file_name:file.name,file_size:String(data.length),md5:digest(data,'md5'),sha1:digest(data,'sha1'),md5_10m:digest(data.subarray(0,10002432),'md5')},token,fetcher);
  const parts=prepared.parts?.slice().sort((a,b)=>a.index-b.index),size=Number(prepared.block_size);
  if(!prepared.upload_id||!Number.isSafeInteger(size)||size<1||!parts?.length||parts.length!==Math.ceil(data.length/size))throw Error('QQ 分片上传配置无效');
  for(let n=0;n<parts.length;n++){
    const part=parts[n],url=new URL(part.presigned_url);
    if(part.index!==n||url.protocol!=='https:'||url.username||url.password||!/(^|\.)(qq\.com|myqcloud\.com|qcloud\.com|tencentcos\.cn)$/.test(url.hostname))throw Error('QQ 分片地址无效');
    const block=data.subarray(n*size,Math.min((n+1)*size,data.length));
    const r=await fetcher(url.href,{method:'PUT',body:block,redirect:'error',signal:AbortSignal.timeout(60000)});if(!r.ok)throw new QQRequestError(r.status);
    await qqPost(base,'upload_part_finish',{upload_id:prepared.upload_id,part_index:n,block_size:String(block.length),md5:digest(block,'md5')},token,fetcher);
  }
  const r=await qqPost(base,'files',{...common,upload_id:prepared.upload_id},token,fetcher);if(!r.file_info)throw Error('QQ 没有返回文件上传回执');return r.file_info;
}
export function plainMarkdown(text){return text.replace(/^\s*```[^\n]*\n?/gm,'').replace(/^\s{0,3}#{1,6}\s+/gm,'').replace(/!\[([^\]]*)\]\(([^)]+)\)/g,'图片：$1').replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,'$1（$2）').replace(/\*\*([^*]+)\*\*|__([^_]+)__/g,(_,a,b)=>a||b).replace(/`([^`]+)`/g,'$1');}

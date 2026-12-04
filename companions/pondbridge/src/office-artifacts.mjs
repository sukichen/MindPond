import {createHash,createHmac} from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
const canonical=v=>JSON.stringify(v===null||typeof v!=='object'?v:Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,JSON.parse(canonical(v[k]))])));
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
// Pondbridge host adapter. All generic storage and ACL decisions belong to MindPond.
export class OfficeArtifacts{
  constructor(office,{fetcher=fetch,maxBytes=25*1024*1024}={}){Object.assign(this,{office,fetcher,maxBytes});}
  metadata(result,expected={}){
    const f=result?.artifact;
    if(!f||!uuid.test(f.artifactId)||!Number.isSafeInteger(f.size)||f.size<0||f.size>this.maxBytes||!/^([a-f0-9]{64})$/.test(f.sha256)||typeof f.filename!=='string'||typeof f.mime!=='string')throw Error('MindPond 文件元数据无效或超过 Pondbridge 的大小限制');
    for(const [key,value] of Object.entries(expected))if(value!==undefined&&f[key]!==value)throw Error('MindPond 文件回执与本地引用不一致：'+key);
    if(!['pending','ready'].includes(f.state))throw Object.assign(Error('MindPond artifact_unavailable：文件已到期或删除，不能继续下载或发送'),{code:'artifact_unavailable'});
    if(result.transfer?.path!=='/artifacts/'+f.artifactId+'/content')throw Error('MindPond 文件传输路径无效');
    return f;
  }
  async transfer(role,method,result,data,signal){
    signal?.throwIfAborted();const f=this.metadata(result),token=await this.office.connector(role.engine),base=new URL(this.office.mcpURL);
    if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw Error('MindPond 文件服务地址无效');
    base.pathname=base.pathname.replace(/\/$/,'')+result.transfer.path;
    const headers={Authorization:'Bearer '+token};
    if(role.engine==='opencode'){
      const args={method,artifactId:f.artifactId},proof=Buffer.from(JSON.stringify({v:1,sessionId:role.session,tool:'office_artifact_transfer',digest:sha(canonical(args)),at:Date.now()})).toString('base64url');
      headers['X-MindPond-Host-Context']=proof+'.'+createHmac('sha256',token).update(proof).digest('base64url');
    }else if(role.engine==='codex')headers['X-MindPond-Meta']=JSON.stringify({threadId:role.session});
    else throw Error('文件传输宿主身份未配置');
    if(method==='PUT'){headers['Content-Type']='application/octet-stream';headers['Content-Length']=String(data.length);}
    const timeout=AbortSignal.timeout(180000),response=await this.fetcher(base,{method,headers,...(method==='PUT'?{body:data}:{}),redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if(!response.ok){const body=await response.json().catch(()=>({}));throw Object.assign(new Error('MindPond 文件'+(method==='PUT'?'上传':'读取')+'失败：'+(body.code||response.status)),{status:response.status,code:body.code});}
    return response;
  }
  async upload(role,{name,mime,size,sha256,data,key,recipients=[]},signal){
    if(!Buffer.isBuffer(data)||data.length!==size||sha(data)!==sha256)throw Error('上传前文件完整性校验失败');
    const expected={filename:name,mime,size,sha256};
    const prepared=await this.office.call(role,'office_artifact',{action:'prepare',...expected,key,scope:recipients.length?'recipients':'role',...(recipients.length?{recipients:[...new Set(recipients)].sort()}:{} )});
    const f=this.metadata(prepared,expected);
    if(f.state==='ready')return f;
    const response=await this.transfer(role,'PUT',prepared,data,signal),result=await response.json();
    const ready=this.metadata({...result,transfer:prepared.transfer},{...expected,artifactId:f.artifactId});
    if(ready.state!=='ready')throw Error('MindPond 未确认文件上传完成');return ready;
  }
  async read(role,artifactId,expected={},signal){
    if(!uuid.test(artifactId))throw Error('MindPond 文件编号无效');
    const result=await this.office.call(role,'office_artifact',{action:'get',artifactId}),f=this.metadata(result,{...expected,artifactId});
    if(f.state!=='ready')throw Error('MindPond 文件尚未完成上传');
    const response=await this.transfer(role,'GET',result,undefined,signal);
    if(!response.body)throw Error('MindPond 文件响应缺少内容');
    const chunks=[];let size=0;const digest=createHash('sha256');
    for await(const part of response.body){size+=part.length;if(size>f.size||size>this.maxBytes)throw Error('MindPond 文件响应超过声明大小');chunks.push(part);digest.update(part);}
    if(size!==f.size||digest.digest('hex')!==f.sha256)throw Error('MindPond 下载文件大小或 SHA-256 校验失败');
    return {artifact:f,data:Buffer.concat(chunks,size)};
  }
}

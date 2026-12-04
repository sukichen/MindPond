import {randomUUID} from 'node:crypto';

const voices={'zh-CN':'zh_female_vv_uranus_bigtts','en-US':'en_male_tim_uranus_bigtts'};
const endpoint='https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional';
const resource='seed-tts-2.0';
const maxText=5000;
const maxAudio=25*1024*1024;
export const speechHelp='豆包语音合成使用系统默认的 Ark Agent Plan Key。用 pond_file action=tts，传入 text（1–5000 字）、可选 voice（zh-CN 或 en-US）、speed（0.65–1.6）、filename（.mp3 文件名）、deliver（true 时交付）。QQ 或网页也可直接发 /tts 正文。';
export class SpeechError extends Error{
  constructor(code,message,{field,path,status=400,providerCode,requestId}={}){super(message);Object.assign(this,{code,field,path,status,providerCode,requestId});}
  response(){return {ok:false,error:{code:this.code,message:this.message,field:this.field,path:this.path,providerCode:this.providerCode,requestId:this.requestId},usage:speechHelp};}
}

export function speechRequest(args){
  if(!args||typeof args!=='object'||Array.isArray(args))throw new SpeechError('INVALID_ARGUMENTS','语音合成需要对象参数。');
  const extra=Object.keys(args).find(key=>!['action','text','voice','speed','filename','deliver'].includes(key));
  if(extra)throw new SpeechError('UNEXPECTED_FIELD',`语音合成不接受 ${extra} 参数。`,{field:extra});
  const {voice,speed=1,filename='豆包朗读.mp3',deliver=false}=args;
  const text=typeof args.text==='string'?args.text.trim().replace(/\r\n?/g,'\n'):'';
  if(!text||[...text].length>maxText||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw new SpeechError('INVALID_TEXT','请提供 1–5000 字的朗读正文。',{field:'text'});
  if(voice!==undefined&&(typeof voice!=='string'||!Object.hasOwn(voices,voice)))throw new SpeechError('INVALID_VOICE','voice 请选择 zh-CN 或 en-US。',{field:'voice'});
  if(!Number.isFinite(speed)||speed<0.65||speed>1.6)throw new SpeechError('INVALID_SPEED','speed 请选择 0.65–1.6。',{field:'speed'});
  if(typeof filename!=='string'||!/^([^/\\<>:"|?*\x00-\x1f\x7f]{1,100})\.mp3$/i.test(filename)||filename.startsWith('.')||Buffer.byteLength(filename)>160)throw new SpeechError('INVALID_FILENAME','请输入简短的 .mp3 文件名，例如 长城朗读.mp3。',{field:'filename'});
  if(typeof deliver!=='boolean')throw new SpeechError('INVALID_DELIVER','deliver 须为布尔值。',{field:'deliver'});
  return {text,voice:voice??(/\p{Script=Han}/u.test(text)?'zh-CN':'en-US'),speed,filename,deliver};
}

function upstreamError(status,providerCode,requestId,message){
  const reason=typeof message==='string'?message:'';
  const arkRequestId=reason.match(/\brequest id:\s*([a-f0-9]{16,100})\b/i)?.[1];
  const details={providerCode,requestId:arkRequestId||requestId,status:502};
  if(reason.includes('Forbidden.AgentPlanDeductNotEnabled'))return new SpeechError('ARK_PLAN_DEDUCTION_DISABLED','方舟拒绝了当前 Agent Plan 的语音合成抵扣（AgentPlanDeductNotEnabled）。请让方舟技术支持按请求编号核对账号或席位的 TTS 权益。',details);
  if(reason.includes('InvalidSubscription'))return new SpeechError('ARK_PLAN_SUBSCRIPTION_INVALID','当前 Key 对应的 Agent Plan 订阅无效或已过期。',details);
  if([401,403].includes(status))return new SpeechError('DOUBAO_AUTH_FAILED','豆包语音拒绝了请求。请核对 Agent Plan 专属 Key 和套餐权限。',details);
  if(providerCode===45000030)return new SpeechError('DOUBAO_RESOURCE_DENIED','豆包语音拒绝了套餐资源，请检查 Agent Plan 的语音合成权限。',details);
  if(providerCode===45000000)return new SpeechError('DOUBAO_VOICE_DENIED','豆包语音拒绝了所选音色，请检查套餐的语音合成 2.0 资源权限。',{...details,field:'voice'});
  if(status===429)return new SpeechError('DOUBAO_RATE_LIMIT','豆包语音当前限流，请稍后重试。',{...details,status:429});
  if(providerCode===40402003)return new SpeechError('DOUBAO_TEXT_LIMIT','文本超过豆包语音单次合成限制，请分段提交。',{...details,field:'text',status:400});
  const marker=providerCode??(status>=400?status:null);
  return new SpeechError('DOUBAO_REQUEST_FAILED',marker?`豆包语音合成失败（${marker}）。`:'豆包语音合成连接失败。',details);
}

async function readAudio(body,requestId){
  if(!body)throw new SpeechError('INVALID_AUDIO','豆包语音没有返回音频。',{status:502,requestId});
  const decoder=new TextDecoder('utf-8',{fatal:true}),chunks=[];
  let buffer='',size=0,received=0,completed=false;
  const accept=line=>{
    if(!line.trim())return;
    const row=JSON.parse(line),code=row?.code;
    if(code===20000000){completed=true;return;}
    if(code!==0)throw upstreamError(200,Number.isSafeInteger(code)?code:undefined,requestId,row?.message);
    if(row.data==null||row.data==='')return;
    if(typeof row.data!=='string'||!(/^[A-Za-z0-9+/]+={0,2}$/).test(row.data))throw new SpeechError('INVALID_AUDIO','豆包语音返回了无效音频数据。',{status:502,requestId});
    const audio=Buffer.from(row.data,'base64');size+=audio.length;
    if(size>maxAudio)throw new SpeechError('INVALID_AUDIO','豆包音频超过 25 MB，请分段合成。',{status:502,requestId});
    chunks.push(audio);
  };
  for await(const chunk of body){
    received+=chunk.length;
    if(received>2*maxAudio)throw new SpeechError('INVALID_AUDIO','豆包语音响应超过处理上限，请分段合成。',{status:502,requestId});
    buffer+=decoder.decode(chunk,{stream:true});
    let newline;
    while(!completed&&(newline=buffer.indexOf('\n'))>=0){accept(buffer.slice(0,newline));buffer=buffer.slice(newline+1);}
    if(completed)break;
  }
  if(!completed)accept(buffer+decoder.decode());
  if(!completed)throw new SpeechError('DOUBAO_STREAM_INCOMPLETE','豆包语音连接提前结束，本次音频未保存。',{status:502,requestId});
  const audio=Buffer.concat(chunks,size);
  if(audio.length<4||(audio.toString('ascii',0,3)!=='ID3'&&!(audio[0]===0xff&&(audio[1]&0xe0)===0xe0)))throw new SpeechError('INVALID_AUDIO','豆包语音没有返回有效的 MP3。',{status:502,requestId});
  return audio;
}

export class SpeechSynthesis{
  constructor({apiKey,fetcher=fetch}){Object.assign(this,{apiKey,fetcher});}
  async generate({text,voice,speed},signal){
    const deadline=AbortSignal.any([signal,AbortSignal.timeout(55000)]),requestId=randomUUID();
    try{
      const response=await this.fetcher(endpoint,{method:'POST',redirect:'error',signal:deadline,headers:{'Content-Type':'application/json','X-Api-Key':this.apiKey,'X-Api-Resource-Id':resource,'X-Api-Request-Id':requestId},body:JSON.stringify({req_params:{text,speaker:voices[voice],audio_params:{format:'mp3',sample_rate:24000,speech_rate:Math.round((speed-1)*100)}}})});
      if(!response.ok){
        await response.body?.cancel().catch(()=>{});
        throw upstreamError(response.status,undefined,requestId);
      }
      return await readAudio(response.body,requestId);
    }catch(error){
      if(signal.aborted)throw new SpeechError('SYNTHESIS_STOPPED','语音任务已停止。',{status:409,requestId});
      if(deadline.aborted)throw new SpeechError('SYNTHESIS_TIMEOUT','豆包语音合成超时，请分段后重试。',{status:504,requestId});
      if(error instanceof SpeechError)throw error;
      if(error instanceof SyntaxError)throw new SpeechError('DOUBAO_INVALID_RESPONSE','豆包语音返回了无法解析的响应。',{status:502,requestId});
      throw upstreamError(502,undefined,requestId);
    }
  }
}

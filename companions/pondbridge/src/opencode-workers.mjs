import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {randomBytes} from 'node:crypto';
import path from 'node:path';
import {OpenCodeEngine} from './engines/opencode.mjs';
// A private OpenCode process per custom role keeps providers out of other roles'
// instance caches while continuing to read the original native session database.
export class OpenCodeWorker{
  constructor({runtime,baseConfig,nativeConfig,toolEndpoint,binary='opencode'}){Object.assign(this,{runtime,baseConfig,nativeConfig,toolEndpoint,binary});this.password=randomBytes(24).toString('hex');this.closed=false;}
  ready(){if(this.closed)return Promise.reject(Error('角色 OpenCode 已关闭，请重新保存 Provider'));return this.starting??=this.start();}
  async start(){
    const reservation=createServer();await new Promise((resolve,reject)=>{reservation.once('error',reject);reservation.listen(0,'127.0.0.1',resolve);});const port=reservation.address().port;await new Promise(r=>reservation.close(r));
    if(this.closed)throw Error('角色 OpenCode 已关闭');
    const configuration={...this.baseConfig,...this.nativeConfig};
    const env={PATH:process.env.PATH,HOME:this.runtime,LANG:process.env.LANG||'C.UTF-8',XDG_CONFIG_HOME:path.join(this.runtime,'config-root'),XDG_DATA_HOME:path.join(this.runtime,'data'),XDG_CACHE_HOME:path.join(this.runtime,'cache'),XDG_STATE_HOME:path.join(this.runtime,'state'),OPENCODE_CONFIG_CONTENT:JSON.stringify(configuration),OPENCODE_SERVER_PASSWORD:this.password,OPENCODE_DISABLE_AUTOUPDATE:'true',OPENCODE_DISABLE_MODELS_FETCH:'true',OPENCODE_DISABLE_PROJECT_CONFIG:'true',PONDBRIDGE_TOOL_URL:this.toolEndpoint.url,PONDBRIDGE_TOOL_TOKEN:this.toolEndpoint.token};
    this.child=spawn(this.binary,['serve','--hostname','127.0.0.1','--port',String(port),'--pure'],{cwd:path.join(this.runtime,'work'),env,stdio:'ignore',detached:true});
    let failed=false;this.child.once('error',()=>{failed=true;});this.child.once('exit',()=>{failed=true;});
    const engine=new OpenCodeEngine({url:'http://127.0.0.1:'+port,directory:path.join(this.runtime,'work'),password:this.password});
    const deadline=Date.now()+20000;
    try{while(Date.now()<deadline&&!failed&&!this.closed){try{if((await engine.request('/global/health','GET',undefined,AbortSignal.timeout(1000))).healthy){this.engine=engine;return engine;}}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('角色 OpenCode 启动失败，请检查本机 OpenCode');}
    catch(e){await this.close();throw e;}
  }
  async close(){
    this.closed=true;const child=this.child;if(!child||child.exitCode!==null||child.signalCode!==null)return;
    const ended=new Promise(r=>child.once('exit',r));try{process.kill(-child.pid,'SIGTERM');}catch{child.kill('SIGTERM');}
    let timer;await Promise.race([ended,new Promise(r=>{timer=setTimeout(r,2000);timer.unref();})]);clearTimeout(timer);
    if(child.exitCode===null&&child.signalCode===null){try{process.kill(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}await ended;}
  }
}

export class MockEngine {
  async create() {return crypto.randomUUID();}
  async models() {return ['mock/fixture'];}
  async run({text,signal,onDelta}) {
    const answer = `[模拟模式，不调用模型] 收到：${text}`;
    for (const part of answer.match(/.{1,5}/gs)) {
      await new Promise((resolve,reject)=>{
        const abort=()=>{clearTimeout(t); const e=new Error('已停止');e.confirmed=true;reject(e);};
        const t=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},12);
        if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
      });
      onDelta(part);
    }
    return answer;
  }
  close() {}
}
